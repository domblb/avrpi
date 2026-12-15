'use strict';
// Tenir face aux coupures, aux réveils lents et aux réseaux capricieux (rapports du 10 décembre 2026 : VSX-828 dont le
// réseau redémarre à l'allumage, SC-LX58 muet 18 s en veille, SC-LX87 lent au démarrage).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createProbes, discoverWith } = require('../lib/discovery-core');
const { createDevice } = require('../lib/fake-device');
const Diag = require('../public/journal');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// Liaison vers un récepteur simulé. kill() : il se tait (liaison morte, la prise reste ouverte) ; drop() : la prise se
// ferme ; down : les connexions suivantes échouent.
function link(t, { ignore = () => false } = {}) {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  const written = [], net = { dead: false, down: false, sock: null };
  class Sock extends EventEmitter {
    constructor() {
      super();
      setTimeout(() => {
        if (net.down) { this.emit('error', new Error('connect EHOSTUNREACH')); this.emit('close'); return; }
        net.sock = this; net.dead = false; this.emit('connect');
      }, 5);
    }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      if (net.dead || ignore(cmd)) return;
      const lines = dev.handle(cmd);
      setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 2);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.helloMs = 30; avr.followMs = 60; avr.lostMs = 40; avr.probeMs = 150; avr.silentMs = 120; avr.retryMs = 20;
  t.after(() => avr.disconnect());
  return { avr, dev, written, net, kill: () => { net.dead = true; }, drop: () => net.sock?.destroy() };
}
const idle = (avr) => until(() => avr.status === 'connected' && avr.state.power != null && !avr.lowQueue.length && !avr.timer && !avr.refreshing);

/* --- 1. Retour du Wi-Fi : nouvelle tentative tout de suite, sans attendre la suivante (jusqu'à 30 s) --- */
test('retour du réseau : la tentative de reconnexion part aussitôt', async (t) => {
  const { avr, net } = link(t);
  avr.connect('x', 23); await idle(avr);
  assert.equal(avr.retryNow(), false, 'connecté : rien à faire');
  net.down = true; avr.retryMs = 60000;
  net.sock.destroy();
  await until(() => avr.status === 'disconnected' && avr.retry);
  net.down = false;
  assert.equal(avr.retryNow(), true);
  await until(() => avr.status === 'connected', 2000);
  avr.disconnect();
  assert.equal(avr.retryNow(), false, 'déconnexion voulue : pas de reconnexion');
});

test('APK : Android signale le retour du Wi-Fi, l\'appli retente aussitôt', () => {
  assert.match(src('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java'), /onAvailable\(Network n\) \{[^}]*notifyListeners\("wifiAvailable"/);
  assert.match(src('mobile/native/entry.js'), /addListener\?\.\('wifiAvailable', \(\) => avr\.retryNow\(\)\)/);
});

/* --- 3. Lecture qui part dans le vide : 235 questions envoyées à un VSX-828 qui ne répondait plus --- */
test('liaison morte pendant la lecture des réglages : « ?P » posé dès le silence, la lecture s\'arrête vite', async (t) => {
  const { avr, written, kill } = link(t);
  avr.connect('x', 23); await idle(avr);
  kill(); written.length = 0;
  avr.refresh();
  await until(() => avr.status !== 'connected', 3000);
  assert.equal(avr.lastError, "l'ampli ne répond plus");
  assert.ok(written.includes('?P'));
  assert.ok(written.length < 80, `${written.length} questions parties dans le vide`);
});

test('ampli vivant qui laisse des questions sans réponse : la liaison reste', async (t) => {
  const { avr } = link(t, { ignore: (c) => c.startsWith('?') && c !== '?P' && c !== '?V' });
  avr.connect('x', 23); await until(() => avr.status === 'connected');
  await wait(800);
  assert.equal(avr.status, 'connected');
});

/* --- 2. Allumage d'un ampli dont le réseau redémarre (VSX-828 : 1 à 2,5 min sans réponse) --- */
test('coupure juste après « allumer » : annoncée comme un redémarrage réseau, tentatives rapprochées', async (t) => {
  const { avr, net } = link(t);
  const seen = [];
  avr.on('status', (s) => seen.push({ ...s, at: Date.now() }));
  avr.connect('x', 23); await idle(avr);
  avr.send('PO');
  await until(() => avr.poweredAt > 0);
  net.down = true; net.sock.destroy();
  await until(() => seen.filter((s) => s.status === 'connecting').length >= 7, 4000);
  const lost = seen.filter((s) => s.status === 'disconnected' && s.error);
  assert.ok(lost.every((s) => s.rebooting), 'chaque échec dit « redémarrage »');
  const starts = seen.filter((s) => s.status === 'connecting').slice(-4).map((s) => s.at);
  const gaps = starts.slice(1).map((x, i) => x - starts[i]);
  assert.ok(Math.max(...gaps) < 200, `écarts ${gaps} : pas d'espacement progressif`);
  net.down = false;
  await until(() => avr.status === 'connected', 2000);
  assert.ok(!avr.rebootUntil, 'fenêtre refermée une fois reconnecté');
});

test('coupure sans allumage récent : espacement progressif habituel, pas de message de redémarrage', async (t) => {
  const { avr, net } = link(t);
  const seen = [];
  avr.on('status', (s) => seen.push(s));
  avr.connect('x', 23); await idle(avr);
  net.down = true; net.sock.destroy();
  await until(() => seen.filter((s) => s.status === 'disconnected').length >= 2, 2000);
  assert.ok(seen.every((s) => !s.rebooting));
});

test('écran : un redémarrage réseau annoncé n\'est ni une alerte ni un diagnostic', () => {
  const boot = src('public/boot.js');
  assert.match(boot, /if \(d\.rebooting\) \{ setConnState\(\{ title: 'Le récepteur redémarre son réseau'/);
});

/* --- 4. Préréglage appliqué pendant une coupure --- */
function engineOn(avr, extra = {}) {
  let config = {}, presets = [];
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [], ...extra,
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => presets, savePresets: (l) => { presets = l; } } });
  avr.gapMs = 5;   // le moteur impose son délai par défaut (80 ms) : les tests gardent le rythme rapide
  return { engine, config: () => config, setConfig: (c) => { config = c; } };
}
test('préréglage : l\'appli sait s\'il a été appliqué en entier ou interrompu par une coupure', async (t) => {
  const { avr, drop } = link(t);
  const { engine } = engineOn(avr);
  // Le moteur attend la fin d'un préréglage avec des minuteries qui ne retiennent pas le processus : le test le garde en
  // vie. Sous Linux, tout écrit, la boucle d'événements se vidait une fois sur deux avant la réponse (test abandonné).
  const alive = setInterval(() => {}, 20);
  t.after(() => clearInterval(alive));
  avr.connect('x', 23); await idle(avr);
  const saved = await engine.handle('POST', '/api/presets', { name: 'Film' });
  const id = saved.body.presets[0].id;
  let r = await engine.handle('POST', `/api/presets/${id}/apply`);
  assert.deepEqual([r.status, r.body.complete], [200, true]);
  avr.gapMs = 40;
  // Coupure dès la première commande du préréglage partie (pas après un délai fixe : sous Linux, les minuteries sont
  // assez précises pour que tout soit déjà appliqué)
  avr.once('sent', () => drop());
  const pending = engine.handle('POST', `/api/presets/${id}/apply`);
  r = await pending;
  assert.equal(r.body.complete, false);
  assert.match(src('public/view-more.js'), /r\.complete === false/);
});

/* --- 6, 7. Balayage plus tolérant --- */
// Réseau simulé : hosts[adresse][port] = 'pioneer' | 'silent' | { slow: ms } (connexion acceptée après ce délai)
function fakeHosts(hosts) {
  return (host, port) => {
    const s = new EventEmitter(), kind = hosts[host]?.[port];
    let connected = false, timer = null;
    s.setEncoding = () => {}; s.destroy = () => clearTimeout(timer);
    s.setTimeout = (ms) => { timer = setTimeout(() => { if (!connected) s.emit('timeout'); }, ms); };
    s.write = (d) => { if ((kind === 'pioneer' || kind?.slow) && /\?P/.test(d)) setImmediate(() => s.emit('data', 'PWR0\r\n')); };
    const open = () => { connected = true; s.emit('connect'); };
    if (!kind) setTimeout(() => s.emit('error', new Error('EHOSTUNREACH')), 1);
    else if (kind.slow) setTimeout(open, kind.slow);
    else setImmediate(open);
    return s;
  };
}
test('balayage : un récepteur endormi (port ouvert, muet) est proposé, marqué comme tel', async () => {
  const probes = createProbes(fakeHosts({ '10.0.0.5': { 23: 'silent' }, '10.0.0.9': { 8102: 'pioneer' } }));
  const found = await probes.scan({ prefixes: ['10.0.0'], timeout: 60, askTimeout: 60 });
  assert.deepEqual(found.map((d) => [d.host, d.port, d.source]).sort(), [['10.0.0.5', 23, 'silent'], ['10.0.0.9', 8102, 'verified']]);
  assert.equal(await probes.identify('10.0.0.5', [23, 8102], 60), null, 'la connexion par adresse garde son propre chemin (attente du réveil)');
  assert.match(Diag.foundBy('silent'), /sort peut-être de veille/);
});

test('balayage : rien au premier passage, un second plus patient rattrape un appareil lent à accepter la connexion', async () => {
  const probes = createProbes(fakeHosts({ '10.0.0.7': { 23: { slow: 150 } } }));
  const msgs = [];
  const found = await probes.scan({ prefixes: ['10.0.0'], timeout: 60, askTimeout: 300, retryTimeout: 400, onProgress: (p) => msgs.push(p.message) });
  assert.deepEqual(found.map((d) => d.host), ['10.0.0.7']);
  assert.ok(msgs.some((m) => /second passage/.test(m)));
  assert.deepEqual(await probes.scan({ prefixes: ['10.0.0'], timeout: 60, askTimeout: 300 }), [], 'sans second passage demandé : comme avant');
});

/* --- 8, 10. Recherche complète : UPnP puis balayage, Wi-Fi perdu en route --- */
test('recherche : UPnP trouve un récepteur, le balayage continue et complète la liste (sans doublon)', async () => {
  const shown = [];
  const r = await discoverWith({
    ssdp: async () => [{ host: '10.0.0.9', port: null, source: 'ssdp', name: 'VSX-921' }],
    networks: async () => ['10.0.0'],
    scan: async (o) => { assert.deepEqual(o.skip, ['10.0.0.9']); o.onProgress({ phase: 'found', device: { host: '10.0.0.12', port: 23, source: 'verified' } }); return [{ host: '10.0.0.12', port: 23, source: 'verified' }]; },
    onProgress: (p) => { if (p.phase === 'found') shown.push(p.device.host); },
  });
  assert.deepEqual(r.found.map((d) => d.host), ['10.0.0.9', '10.0.0.12']);
  assert.deepEqual(shown, ['10.0.0.9', '10.0.0.12'], 'chaque récepteur annoncé dès qu\'il est trouvé, une fois');
});

test('recherche : le Wi-Fi décroche pendant le balayage, la recherche le dit au lieu de « rien trouvé »', async () => {
  let nets = ['192.168.1'];
  const r = await discoverWith({ ssdp: async () => [], networks: async () => nets, scan: async () => { nets = []; return []; } });
  assert.deepEqual(r, { found: [], wifiLost: true });
  const ok = await discoverWith({ ssdp: async () => [], networks: async () => ['192.168.1'], scan: async () => [] });
  assert.deepEqual(ok, { found: [] });
  assert.match(src('public/boot.js'), /wifiLost \? 'Le Wi-Fi a décroché pendant la recherche/);
});

test('moteur : la recherche transmet « Wi-Fi perdu » à l\'écran', async () => {
  const avr = new Avr({ createSocket: fakeHosts({}) });
  const { engine } = engineOn(avr, { discoverFn: async () => ({ found: [], wifiLost: true }) });
  const r = await engine.handle('POST', '/api/discover', {});
  assert.deepEqual(r.body, { found: [], wifiLost: true });
});

/* --- 9. Ampli qui a changé d'adresse IP : retrouvé par son adresse MAC --- */
test('adresse MAC : lue sur la réponse « SVB », comparée sans ponctuation', async () => {
  const probes = createProbes((host, port) => {
    const s = new EventEmitter();
    s.setEncoding = () => {}; s.destroy = () => {}; s.setTimeout = () => {};
    s.write = (d) => { if (/\?SVB/.test(d)) setImmediate(() => s.emit('data', 'SVB00E036EF3788\r\n')); };
    setImmediate(() => (host === '10.0.0.20' ? s.emit('connect') : s.emit('error', new Error('EHOSTUNREACH'))));
    return s;
  });
  assert.equal(await probes.askMac('10.0.0.20', 23, 500), '00E036EF3788');
  assert.equal(await probes.askMac('10.0.0.21', 23, 500), null);
});

test('ampli injoignable à son adresse : retrouvé ailleurs par sa MAC, l\'appli s\'y reconnecte seule', async (t) => {
  const { avr, net } = link(t);
  const asked = [];
  const { engine, config, setConfig } = engineOn(avr, {
    discoverFn: async () => ({ found: [{ host: 'old', port: 23 }, { host: 'other', port: 8102 }, { host: 'new', port: 23 }] }),
    idFn: async (h) => { asked.push(h); return { mac: h === 'new' ? '00:E0:36:EF:37:88' : '00E036000001', model: 'VSX-1021' }; },
  });
  const events = [];
  engine.subscribe((ev, d) => { if (ev === 'relocated') events.push(d); });
  setConfig({ host: 'old', port: 23 });
  avr.connect('old', 23); await idle(avr);
  await until(() => config().mac === '00E036EF3788');
  net.down = true; net.sock.destroy();
  await until(() => events.length, 3000);
  assert.deepEqual(asked, ['other', 'new']);
  assert.deepEqual(events, [{ from: 'old', to: 'new' }]);
  assert.deepEqual([avr.host, config().host], ['new', 'new']);
  assert.match(src('public/core.js'), /es\.addEventListener\('relocated'/);
});

test('ampli injoignable, aucun appareil avec sa MAC : l\'appli reste sur son adresse, une seule recherche par coupure', async (t) => {
  const { avr, net } = link(t);
  let searches = 0;
  const { engine, config, setConfig } = engineOn(avr, {
    discoverFn: async () => { searches++; return { found: [{ host: 'other', port: 23 }] }; },
    idFn: async () => ({ mac: '00E036000001', model: null }),
  });
  setConfig({ host: 'old', port: 23 });
  avr.connect('old', 23); await idle(avr);
  await until(() => config().mac);
  net.down = true; net.sock.destroy();
  await wait(600);
  assert.equal(searches, 1);
  assert.deepEqual([avr.host, config().host], ['old', 'old']);
  void engine;
});

/* --- Relecture du dépôt : appli quittée par « retour » (Android 7 à 11), le processus survit à l'écran --- */

test('APK : écran détruit, la liaison avec l\'ampli est fermée et le Wi-Fi n\'est plus surveillé', () => {
  // Sans cela la prise restait ouverte sans plus personne pour la lire (beaucoup d'amplis n'acceptent qu'une liaison à
  // la fois), et chaque relance ajoutait une surveillance du Wi-Fi qui ne servait plus à rien.
  const java = src('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java');
  const at = java.indexOf('protected void handleOnDestroy()');
  assert.ok(at > 0, 'le greffon réagit à la destruction de l\'écran');
  const body = java.slice(at, java.indexOf('\n    }\n', at));
  // Les prises sont oubliées avant d'être fermées : la boucle de lecture ne signale alors rien à un écran disparu
  assert.match(body, /sockets\.clear\(\);[\s\S]*\.close\(\)/);
  assert.match(body, /cm\.unregisterNetworkCallback\(wifiWatch\)/);
  assert.match(body, /pool\.shutdownNow\(\)/);
  assert.match(body, /writer\.shutdownNow\(\)/);
  assert.match(java, /wifiWatch = new ConnectivityManager\.NetworkCallback\(\)/);
});
