'use strict';
// Découverte ECN de l'APK et port eISCP non standard (60129…) : ports testés par l'identification et le diagnostic,
// diagnostic affiché (port eISCP confirmé ou muet), identifiant local hors des rapports, relocalisation par la MAC.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createProbes, eiscpPortsFor } = require('../lib/discovery-core');
const { frame } = require('../lib/eiscp');
const Diag = require('../public/journal');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// Faux réseau : table[hôte][port] = 'pioneer', 'eiscp' (trame eISCP à « PWRQSTN »), 'mute' (ouvert, silencieux), 'refused'
function fakeNet(table) {
  return (host, port) => {
    const kind = (table[host] || {})[port];
    const s = new EventEmitter();
    let timer = null;
    s.setEncoding = () => {}; s.destroy = () => clearTimeout(timer);
    s.setTimeout = (ms) => { if (!kind) timer = setTimeout(() => s.emit('timeout'), Math.min(ms, 20)); };
    s.write = (d) => {
      if (kind === 'pioneer' && /\?P/.test(d)) setImmediate(() => s.emit('data', 'PWR0\r\n'));
      if (kind === 'eiscp' && /PWRQSTN/.test(d)) setImmediate(() => s.emit('data', frame('!1PWR01\x1a\r\n')));
    };
    setImmediate(() => {
      if (kind === 'refused') s.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
      else if (kind) s.emit('connect');
    });
    return s;
  };
}
const closed = { 23: 'refused', 8102: 'refused', 60128: 'refused' };

test('eiscpPortsFor : port annoncé par ECN et port eISCP mémorisé pour ce même hôte, jamais 60128', () => {
  const announced = new Map([['192.0.2.9', 60129], ['192.0.2.10', 60128]]);
  assert.deepEqual(eiscpPortsFor('192.0.2.9', { announced }), [60129]);
  assert.deepEqual(eiscpPortsFor('192.0.2.10', { announced }), []);
  assert.deepEqual(eiscpPortsFor('192.0.2.11', { announced, saved: { host: '192.0.2.11', port: 60130, proto: 'eiscp' } }), [60130]);
  assert.deepEqual(eiscpPortsFor('192.0.2.11', { saved: { host: '192.0.2.11', port: 8102 } }), [], 'port classique : pas eISCP');
  assert.deepEqual(eiscpPortsFor('192.0.2.12', { saved: { host: '192.0.2.11', port: 60130, proto: 'eiscp' } }), [], 'autre hôte');
  assert.deepEqual(eiscpPortsFor('192.0.2.9', { announced, saved: { host: '192.0.2.9', port: 60129, proto: 'eiscp' } }), [60129]);
});

test('identification : port eISCP annoncé 60129 vérifié par une trame réelle, ignoré sans annonce', async () => {
  const p = createProbes(fakeNet({ h: { ...closed, 60129: 'eiscp' } }));
  assert.equal(await p.identify('h', [23, 8102], 60), null);
  assert.deepEqual(await p.identify('h', [23, 8102], 60, { eiscpPorts: [60129] }), { host: 'h', port: 60129, eiscp: true, source: 'verified', name: 'h' });
  const mute = createProbes(fakeNet({ h: { ...closed, 60129: 'mute' } }));
  assert.equal(await mute.identify('h', [23, 8102], 60, { eiscpPorts: [60129] }), null, 'muet : pas de connexion directe');
  assert.equal((await mute.inspect('h', [23, 8102], 60, { eiscpPorts: [60129] })).source, 'silent');
});

test('diagnostic : port eISCP annoncé confirmé ou muet, marqué eiscp, port de contrôle prioritaire', async () => {
  const diag = (table) => createProbes(fakeNet({ h: table })).diagnose('h', [23, 8102], 60, { eiscpPorts: [60129] });
  const ok = await diag({ ...closed, 60129: 'eiscp' });
  assert.equal(ok.verdict, 'eiscp');
  assert.equal(ok.port, 60129);
  assert.equal(ok.eiscpVerified, true);
  assert.deepEqual(ok.ports.at(-1), { port: 60129, state: 'open', answers: true, silent: false, eiscp: true });
  const mute = await diag({ ...closed, 60129: 'mute' });
  assert.equal(mute.verdict, 'eiscp');
  assert.equal(mute.port, 60129);
  assert.equal(mute.eiscpVerified, false);
  const classic = await diag({ ...closed, 8102: 'pioneer', 60129: 'eiscp' });
  assert.equal(classic.verdict, 'ok');
  assert.equal(classic.port, 8102);
});

// DIAG_HELP et diagKey de boot.js, exécutés seuls
function diagHelp() {
  const src = read('public/boot.js');
  const code = src.slice(src.indexOf('const DIAG_HELP = {'), src.indexOf('const PORT_STATE'));
  return vm.runInNewContext(`${code}\n;({ DIAG_HELP, diagKey })`, {});
}

test('écran de connexion : port eISCP confirmé et port eISCP muet ont chacun leur conclusion', () => {
  const { DIAG_HELP, diagKey } = diagHelp();
  const ok = DIAG_HELP[diagKey({ verdict: 'eiscp', eiscpVerified: true })];
  const mute = DIAG_HELP[diagKey({ verdict: 'eiscp', eiscpVerified: false })];
  assert.ok(ok && mute, 'le verdict eiscp a une aide');
  assert.notEqual(ok[0], mute[0]);
  assert.match(mute[0], /tarde à répondre/);
  assert.equal(DIAG_HELP[diagKey({ verdict: 'mute' })], DIAG_HELP.mute, 'les autres verdicts ne changent pas');
});

// rememberAvr de boot.js, exécuté avec un faux App et un faux stockage
function remember({ list, lostHost, moveNotice, mac }) {
  const src = read('public/boot.js');
  const code = src.slice(src.indexOf("var recentKey = '';"), src.indexOf("App.on('status', (d) => { if (d.status !== 'connected') showRecent(); });"));
  const saved = { recentAvrs: list }, toasts = [];
  const ctx = {
    App: { status: 'connected', demo: false, host: '192.0.2.20', port: 60129, state: { model: 'TX-NR656', friendlyName: '', mac, protocol: 'eiscp' }, toast: (t) => toasts.push(t) },
    store: { get: (k, d) => saved[k] ?? d, set: (k, v) => { saved[k] = v; } },
    Diag: { ampPing: () => {} }, fetch: () => {}, APP_INFO: {}, PLATFORM: () => 'android', lostHost, moveNotice,
  };
  vm.runInNewContext(`${code}\nrememberAvr();`, ctx);
  return { list: [...saved.recentAvrs], toasts, lostHost: ctx.lostHost, moveNotice: ctx.moveNotice };
}
const old = (mac) => ({ host: '192.0.2.9', port: 60129, model: 'TX-NR656', name: '', mac, proto: 'eiscp' });

test('récepteurs déjà utilisés : même MAC à une nouvelle adresse = même ampli, même modèle seul ne suffit pas', () => {
  const same = remember({ list: [old('0009B0123456')], lostHost: '192.0.2.9', moveNotice: true, mac: '00:09:B0:12:34:56' });
  assert.deepEqual(same.list.map((x) => x.host), ['192.0.2.20'], 'ancienne adresse remplacée');
  assert.equal(same.list[0].mac, '0009B0123456');
  assert.equal(same.toasts.length, 1);
  assert.equal([same.lostHost, same.moveNotice].join(), ',false');

  const twin = remember({ list: [old('0009B0FFFFFF')], lostHost: '192.0.2.9', moveNotice: true, mac: '0009B0123456' });
  assert.deepEqual(twin.list.map((x) => x.host), ['192.0.2.20', '192.0.2.9'], 'autre ampli du même modèle gardé');
  assert.equal(twin.toasts.length, 0, 'pas de « retrouvé » pour un autre ampli');

  const wait = remember({ list: [old('0009B0123456')], lostHost: '192.0.2.9', moveNotice: true, mac: undefined });
  assert.equal(wait.list.length, 2, 'une seule des deux MAC connue : rien n\'est fusionné');
  assert.equal(wait.toasts.length, 0);
  assert.equal(wait.lostHost, '192.0.2.9', 'la comparaison attend la MAC');

  // Même MAC, sans échec noté sur l'ancienne adresse (appli relancée, essai raté à la nouvelle) : le même ampli figurait
  // deux fois dans la liste (VSX-921, 27 décembre)
  const later = remember({ list: [old('0009B0123456')], lostHost: null, moveNotice: false, mac: '0009B0123456' });
  assert.deepEqual(later.list.map((x) => x.host), ['192.0.2.20']);
});

test('récepteurs déjà utilisés, sans MAC : remplacé seulement si l\'ancienne adresse ne répond plus et que la nouvelle est inconnue', () => {
  const hosts = (o) => remember({ moveNotice: true, mac: undefined, ...o }).list.map((x) => x.host);
  assert.deepEqual(hosts({ list: [old(undefined)], lostHost: '192.0.2.9' }), ['192.0.2.20'], 'mis à jour');
  assert.deepEqual(hosts({ list: [old(undefined)], lostHost: null }), ['192.0.2.20', '192.0.2.9'], 'l\'ancienne adresse n\'a pas échoué');
  assert.deepEqual(hosts({ list: [{ ...old(undefined), model: 'TX-NR636' }], lostHost: '192.0.2.9' }), ['192.0.2.20', '192.0.2.9'], 'autre modèle');
  assert.deepEqual(hosts({ list: [{ ...old(undefined), name: 'Salon' }], lostHost: '192.0.2.9' }), ['192.0.2.20', '192.0.2.9'], 'autre nom');
  assert.deepEqual(hosts({ list: [{ ...old(undefined), host: '192.0.2.20' }, old(undefined)], lostHost: '192.0.2.9' }), ['192.0.2.20', '192.0.2.9'], 'deux amplis identiques déjà connus');
});

test('rapport : identifiant ECN (MAC sans séparateur) masqué, source ECN nommée', () => {
  const r = Diag.buildReport({ journal: [{ t: 0, sev: 'info', title: 'Annonce ECN', raw: '!1ECNTX-NR656/60129/DX/0009B0123456' }] });
  const json = JSON.stringify(r);
  assert.ok(!json.includes('123456'), 'MAC complète absente du rapport');
  assert.ok(json.includes('00:09:B0:xx:xx:xx'), 'préfixe constructeur gardé');
  assert.equal(Diag.foundBy('ecn'), Diag.foundBy('ssdp'));
});

test('APK : ports ECN seuls en mémoire, réveil eISCP sur un port annoncé, délai natif borné', () => {
  const entry = read('mobile/native/entry.js');
  assert.match(entry, /ecnPorts = new Map\(list\.map\(\(d\) => \[d\.host, d\.port\]\)\)/, 'seulement hôte → port');
  assert.match(entry, /identifyFn: .*eiscpPorts: eiscpPorts\(h\)/);
  assert.match(entry, /diagnoseFn: .*eiscpPorts: eiscpPorts\(h\)/);
  assert.match(entry, /wakeFn = .*probes\.askEiscp\(h, p/);
  const java = read('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java');
  assert.match(java, /Math\.max\(500, Math\.min\(call\.getInt\("timeout", 3000\), 10000\)\)/);
});
