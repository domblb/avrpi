'use strict';
// L'appli se débrouille seule : ampli qui change d'adresse (DHCP), vérification de compatibilité pilotée par le site,
// site qui ne répond pas (rien d'affiché comme erreur, envoi différé).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createProbes } = require('../lib/discovery-core');
const { createDevice } = require('../lib/fake-device');
const Diag = require('../public/journal');
const Apk = require('../public/update-apk');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function link(t, profile = 'fy11') {
  const dev = createDevice({ demo: true, profile });
  const net = { down: false, sock: null };
  class Sock extends EventEmitter {
    constructor() {
      super();
      setTimeout(() => {
        if (net.down) { this.emit('error', new Error('connect EHOSTUNREACH')); this.emit('close'); return; }
        net.sock = this; this.emit('connect');
      }, 5);
    }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) { const lines = dev.handle(d.trim()); setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 2); }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.helloMs = 30; avr.followMs = 60; avr.lostMs = 40; avr.probeMs = 150; avr.silentMs = 120; avr.retryMs = 20;
  t.after(() => avr.disconnect());
  return { avr, dev, net };
}
function engineOn(avr, extra = {}) {
  let config = {};
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [], ...extra,
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  avr.gapMs = 5;
  return { engine, config: () => config, setConfig: (c) => { config = c; } };
}
const idle = (avr) => until(() => avr.status === 'connected' && avr.state.power != null && !avr.lowQueue.length && !avr.timer && !avr.refreshing);

/* --- Ampli qui change d'adresse IP --- */
test('identité : MAC et modèle lus d\'une seule connexion (« ?SVB », « ?RGD »)', async () => {
  const probes = createProbes((host) => {
    const s = new EventEmitter();
    s.setEncoding = () => {}; s.destroy = () => {}; s.setTimeout = () => {};
    s.write = (d) => {
      if (/\?SVB/.test(d) && host === 'a') setImmediate(() => s.emit('data', 'SVB00E036AA0001\r\n'));
      if (/\?RGD/.test(d)) setImmediate(() => s.emit('data', 'RGD<001><VSX-924/SYXE8>\r\n'));
    };
    setImmediate(() => (host === 'none' ? s.emit('error', new Error('EHOSTUNREACH')) : s.emit('connect')));
    return s;
  });
  assert.deepEqual(await probes.askIdentity('a', 23, 600), { mac: '00E036AA0001', model: 'VSX-924' });
  assert.deepEqual(await probes.askIdentity('b', 23, 600), { mac: null, model: 'VSX-924' }, 'pas de MAC (VSX-924) : le modèle suffit');
  assert.deepEqual(await probes.askIdentity('none', 23, 300), { mac: null, model: null });
});

function relocation(t, { saved, found, ids }) {
  const { avr, net } = link(t);
  const searches = [];
  const e = engineOn(avr, {
    discoverFn: async () => { searches.push(Date.now()); return { found }; },
    idFn: async (h) => ids[h] || { mac: null, model: null },
  });
  const events = [];
  e.engine.subscribe((ev, d) => { if (ev === 'relocated') events.push(d); });
  e.setConfig({ host: 'old', port: 23, ...saved });
  return { avr, net, ...e, searches, events };
}
test('adresse enregistrée injoignable : recherche dès le premier échec, ampli retrouvé par sa MAC', async (t) => {
  const r = relocation(t, { saved: { mac: '00E036AA0001', model: 'VSX-1021' }, found: [{ host: 'x', port: 23 }, { host: 'new', port: 23 }],
    ids: { x: { mac: '00E036000001', model: 'VSX-1021' }, new: { mac: '00E036AA0001', model: 'VSX-1021' } } });
  r.net.down = true;
  r.avr.connect('old', 23);   // démarrage de l'appli : l'adresse enregistrée ne répond plus
  await until(() => r.events.length, 3000);
  assert.equal(r.searches.length, 1);
  assert.deepEqual(r.events, [{ from: 'old', to: 'new' }]);
  assert.equal(r.config().host, 'new');
});

test('ampli sans MAC : le seul ampli du même modèle sur le réseau est le bon', async (t) => {
  const r = relocation(t, { saved: { model: 'VSX-924' }, found: [{ host: 'tv', port: 23 }, { host: 'new', port: 8102 }],
    ids: { tv: { mac: null, model: 'VSX-1021' }, new: { mac: null, model: 'VSX-924' } } });
  r.net.down = true; r.avr.connect('old', 23);
  await until(() => r.events.length, 3000);
  assert.deepEqual([r.config().host, r.config().port], ['new', 8102]);
});

test('deux amplis du même modèle : l\'appli ne choisit pas', async (t) => {
  const r = relocation(t, { saved: { model: 'VSX-924' }, found: [{ host: 'a', port: 23 }, { host: 'b', port: 23 }],
    ids: { a: { mac: null, model: 'VSX-924' }, b: { mac: null, model: 'VSX-924' } } });
  r.net.down = true; r.avr.connect('old', 23);
  await until(() => r.searches.length, 3000); await wait(200);
  assert.deepEqual([r.events.length, r.config().host], [0, 'old']);
});

test('MAC connue et différente : même modèle, mais ce n\'est pas le même ampli', async (t) => {
  const r = relocation(t, { saved: { mac: '00E036AA0001', model: 'VSX-924' }, found: [{ host: 'b', port: 23 }],
    ids: { b: { mac: '00E036000001', model: 'VSX-924' } } });
  r.net.down = true; r.avr.connect('old', 23);
  await until(() => r.searches.length, 3000); await wait(200);
  assert.equal(r.events.length, 0);
});

test('rien de connu sur l\'ampli (mise à jour depuis 1.5.2) : seulement s\'il n\'y a qu\'un récepteur sur le réseau', async (t) => {
  let r = relocation(t, { saved: {}, found: [{ host: 'new', port: 23 }], ids: { new: { mac: null, model: 'VSX-921' } } });
  r.net.down = true; r.avr.connect('old', 23);
  await until(() => r.events.length, 3000);
  r.avr.disconnect();
  r = relocation(t, { saved: {}, found: [{ host: 'a', port: 23 }, { host: 'b', port: 23 }], ids: { a: { mac: null, model: 'VSX-921' }, b: { mac: null, model: 'VSX-1021' } } });
  r.net.down = true; r.avr.connect('old', 23);
  await until(() => r.searches.length, 3000); await wait(200);
  assert.equal(r.events.length, 0);
});

test('identité gardée : MAC et modèle mémorisés une fois connecté ; une autre adresse saisie les oublie', async (t) => {
  const { avr } = link(t);
  const e = engineOn(avr, { identifyFn: async (h) => ({ host: h, port: 23 }) });
  e.setConfig({ host: 'x', port: 23 });
  avr.connect('x', 23); await idle(avr);
  await until(() => e.config().mac && e.config().model);
  assert.deepEqual([e.config().mac, e.config().model], ['00E036AA0001', avr.state.model]);
  avr.connect = () => {};
  await e.engine.handle('POST', '/api/connect', { host: '10.0.0.50', port: 23 });
  assert.deepEqual([e.config().host, e.config().mac, e.config().model], ['10.0.0.50', undefined, undefined]);
});

/* --- Vérification de compatibilité --- */
test('consigne du site : validée, seulement des questions (jamais une commande qui agit)', () => {
  assert.equal(Diag.checkInstruction(null), null);
  assert.equal(Diag.checkInstruction({ version: 0, ask: true }), null);
  assert.equal(Diag.checkInstruction({ version: 'x', ask: true }), null);
  assert.deepEqual(Diag.checkInstruction({ version: 3, ask: true, queries: ['?ABC', 'PF', '?SSC0301', '?x', 7, '?AB\rPF'] }), { version: 3, ask: true, queries: ['?ABC', '?SSC0301'] });
  assert.deepEqual(Diag.checkInstruction({ version: 2 }), { version: 2, ask: false, queries: [] });
});

test('plan : complet la première fois, puis seulement la différence (nouvelles questions et celles en erreur)', () => {
  const instr = { version: 2, ask: true, queries: ['?NEW'] }, app = '1.5.3', appQueries = ['?P', '?V', '?ZZ'];
  assert.deepEqual(Diag.checkPlan(null, null, { app, appQueries }), { mode: 'none', queries: [] });
  assert.deepEqual(Diag.checkPlan({ ...instr, ask: false }, null, { app, appQueries }), { mode: 'none', queries: [] });
  assert.deepEqual(Diag.checkPlan(instr, null, { app, appQueries }), { mode: 'full', queries: [] });
  const local = { version: 1, app: '1.5.2', asked: ['?P', '?V', '?OLD'], failed: ['?OLD'] };
  assert.deepEqual(Diag.checkPlan(instr, local, { app, appQueries }), { mode: 'delta', queries: ['?NEW', '?OLD', '?ZZ'] });
  assert.deepEqual(Diag.checkPlan(instr, { version: 2, app, asked: ['?P', '?V', '?ZZ', '?NEW'], failed: [] }, { app, appQueries }), { mode: 'none', queries: [] }, 'déjà à jour');
  assert.deepEqual(Diag.checkPlan(instr, { version: 1, app: '1.5.2', asked: ['?P', '?V', '?ZZ', '?NEW'], failed: [] }, { app, appQueries }), { mode: 'none', queries: [] }, 'rien de nouveau à poser');
});

test('résultat : questions en erreur ou sans réponse ; le relevé local se met à jour', () => {
  const trace = [{ t: 0, dir: 'tx', text: '?A' }, { t: 5, dir: 'rx', text: 'A1' }, { t: 100, dir: 'tx', text: '?B' }, { t: 105, dir: 'rx', text: 'E04' },
    { t: 4000, dir: 'tx', text: '?C' }, { t: 9000, dir: 'tx', text: '?D' }, { t: 9005, dir: 'rx', text: 'D2' }];
  const sum = Diag.summarize(trace);
  assert.deepEqual(Diag.checkFailed(sum, ['?A', '?B', '?C', '?D']).sort(), ['?B', '?C']);
  const prev = { version: 1, app: '1.5.2', at: 1, asked: ['?B', '?X'], failed: ['?B', '?X'] };
  assert.deepEqual(Diag.checkRecord(prev, { instr: { version: 2 }, app: '1.5.3', asked: ['?B', '?C'], failed: ['?C'], now: 5 }),
    { version: 2, app: '1.5.3', at: 5, asked: ['?B', '?X', '?C'], failed: ['?X', '?C'] });
});

test('qui décide : accord donné = automatique ; déjà demandé pour cette version = rien ; sinon on demande', () => {
  assert.equal(Diag.checkPrompt({ asked: false, consent: true }), 'auto');
  assert.equal(Diag.checkPrompt({ asked: true, consent: true }), 'auto');
  assert.equal(Diag.checkPrompt({ asked: true, consent: null }), null);
  assert.equal(Diag.checkPrompt({ asked: false, consent: null }), 'ask');
  assert.equal(Diag.checkPrompt({ asked: false, consent: false }), null, 'refus explicite : plus proposé');
});

test('moteur : liste de questions posée à la demande (vérification partielle), rien d\'autre accepté', async (t) => {
  const { avr } = link(t);
  const { engine } = engineOn(avr);
  assert.equal((await engine.handle('POST', '/api/probe', { queries: ['?P'] })).status, 409);
  avr.connect('x', 23); await idle(avr);
  for (const bad of [[], ['PF'], ['?P\rPF'], 'x', Array(401).fill('?P')]) assert.equal((await engine.handle('POST', '/api/probe', { queries: bad })).status, 400, JSON.stringify(bad).slice(0, 40));
  const sent = [];
  avr.on('sent', (c) => sent.push(c));
  const r = await engine.handle('POST', '/api/probe', { queries: ['?SVB', '?RGD'] });
  assert.deepEqual([r.status, r.body.sent, r.body.complete], [200, 2, true]);
  assert.ok(sent.includes('?SVB') && sent.includes('?RGD'));
  assert.ok(engine.snapshot().queries.includes('?P'), 'liste des questions de l\'appli connue de l\'écran');
});

test('rapport : le résultat de la vérification est joint, et le site l\'affiche dans sa liste', () => {
  const r = Diag.buildReport({ state: { model: 'VSX-921' }, check: { version: 2, mode: 'delta', asked: 12, failed: ['?B', 'PF', '?C'] } });
  assert.deepEqual(r.check, { version: 2, mode: 'delta', asked: 12, failed: ['?B', '?C'] });
  const site = src('site/api/report.js');
  assert.match(site, /check v\$\{r\.check\.version\} \$\{r\.check\.mode\} \$\{r\.check\.failed\}\/\$\{r\.check\.asked\}/);
  const links = JSON.parse(src('site/api/_links.json'));
  assert.ok(Diag.checkInstruction(links.check), 'consigne publiée par le site');
});

test('écran : proposition après la lecture initiale, accord révocable dans les réglages', () => {
  const diag = src('public/diag.js');
  assert.match(diag, /App\.on\('sync', \(s\) => \{ if \(s\.remaining === 0\) setTimeout\(maybeCheck, 3000\); \}\);/);
  assert.match(diag, /store\.set\('checkConsent'/);
  assert.match(diag, /'Envoyer automatiquement les vérifications de compatibilité'/);
});

/* --- Site qui ne répond pas --- */
test('envoi différé : un rapport refusé faute de réseau est gardé, renvoyé plus tard, puis oublié', async () => {
  const mem = {};
  const store = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } };
  let t = 0, up = false;
  const sent = [];
  const box = Diag.createOutbox({ store, now: () => t, send: async (r) => { if (!up) throw new Error('HTTP 503'); return `ID-${r.n}`; }, onSent: (id) => sent.push(id) });
  assert.deepEqual(await box.submit({ n: 1 }), { queued: true });
  assert.equal(box.list().length, 1);
  up = true;
  assert.equal(await box.flush(), 0, 'pas avant son heure');
  t = 3600e3 + 1;
  assert.equal(await box.flush(), 1);
  assert.deepEqual([sent, box.list().length], [['ID-1'], 0]);
  assert.deepEqual(await box.submit({ n: 2 }), { id: 'ID-2' }, 'site joignable : envoyé tout de suite');
  // Espacement croissant, abandon après 14 jours, 5 en attente au plus
  up = false;
  for (let n = 0; n < 7; n++) await box.submit({ n });
  assert.equal(box.list().length, 5);
  t += 15 * 86400e3; up = true;
  assert.equal(await box.flush(), 0);
  assert.equal(box.list().length, 0);
});

test('écran : envoi impossible = « sera envoyé automatiquement », sans message d\'erreur', () => {
  for (const f of ['public/diag.js', 'public/guided-ui.js']) {
    const s = src(f);
    assert.doesNotMatch(s, /Envoi direct impossible/, f);
    assert.match(s, /outbox\.submit\(/, f);
  }
  assert.match(src('public/diag.js'), /setInterval\(\(\) => outbox\.flush\(\)/);
});

test('site injoignable au démarrage : la dernière version est demandée à GitHub, nouvel essai quelques heures après', () => {
  assert.deepEqual(Apk.latestFromRelease({ tag_name: 'v1.6.0' }), { version: '1.6.0' });
  assert.equal(Apk.latestFromRelease({ tag_name: 'nightly' }), null);
  assert.equal(Apk.latestFromRelease(null), null);
  const diag = src('public/diag.js');
  assert.match(diag, /\.catch\(\(\) => \{ latestFromGithub\(\); setTimeout\(contactSite, SITE_RETRY_MS\); \}\)/);
  assert.doesNotMatch(diag, /Recherche impossible : \$\{e\.message\}/);
});

test('recherche : un appareil qui ne répond pas comme un récepteur Pioneer n\'est jamais pris pour l\'ampli', async (t) => {
  // Rien de connu sur l'ampli, un seul « récepteur » trouvé : une box qui a le port 23 ouvert mais ne dit rien
  let r = relocation(t, { saved: {}, found: [{ host: 'box', port: 23, source: 'silent' }], ids: {} });
  r.net.down = true; r.avr.connect('old', 23);
  await until(() => r.searches.length, 3000); await wait(200);
  assert.deepEqual([r.events.length, r.config().host], [0, 'old']);
  r.avr.disconnect();
  // Trouvé par balayage mais muet à « ?RGD » : pas un récepteur
  r = relocation(t, { saved: {}, found: [{ host: 'box', port: 23 }], ids: { box: { mac: null, model: null } } });
  r.net.down = true; r.avr.connect('old', 23);
  await until(() => r.searches.length, 3000); await wait(200);
  assert.equal(r.events.length, 0);
});

test('MAC lue sur la page de description réseau de l\'ampli quand il ne la donne pas par « ?SVB »', async () => {
  const { createProbes } = require('../lib/discovery-core');
  const page = (body) => (host, port) => {
    const s = new EventEmitter();
    s.setEncoding = () => {}; s.destroy = () => setImmediate(() => s.emit('close')); s.setTimeout = () => {};
    s.write = () => setImmediate(() => { s.emit('data', `HTTP/1.1 200 OK\r\nContent-Type: text/xml\r\n\r\n${port === 8080 ? body : ''}`); s.emit('close'); });
    setImmediate(() => s.emit('connect'));
    return s;
  };
  const ok = createProbes(page('<root><device><friendlyName>VSX-921</friendlyName><UDN>uuid:5F9EC1B3-ED59-79BB-4530-00e036a1b2c3</UDN></device></root>'));
  assert.equal(await ok.upnpMac('h'), '00E036A1B2C3');
  const other = createProbes(page('<root><UDN>uuid:12345678-1234-1234-1234-00e036a1b2c3</UDN></root>'));
  assert.equal(await other.upnpMac('h'), null, 'UDN d\'un autre fabricant : pas forcément une MAC');
  const tag = createProbes(page('<root><macAddress>00:E0:36:A1:B2:C4</macAddress></root>'));
  assert.equal(await tag.upnpMac('h'), '00E036A1B2C4');
});

test('moteur : MAC complétée par la page de description, une seule tentative par adresse', async (t) => {
  const { avr } = link(t);
  let asked = 0;
  const e = engineOn(avr, { upnpMacFn: async () => { asked++; return '00E036A1B2C3'; } });
  e.setConfig({ host: 'x', port: 23 });
  avr.connect('x', 23); await idle(avr);
  avr.state.mac = null; avr.emit('state', avr.state);
  await until(() => avr.state.mac === '00E036A1B2C3');
  avr.state.mac = null; avr.emit('state', avr.state); await wait(50);
  assert.equal(asked, 1);
});

test('reconnexion au même ampli : seulement l\'état courant ; un autre ampli : tout est relu', async (t) => {
  const { avr, net } = link(t);
  avr.gapMs = 5;
  const sent = [];
  avr.on('sent', (c) => { if (c.startsWith('?')) sent.push(c); });
  avr.connect('x', 23); await idle(avr);
  const full = sent.length; sent.length = 0;
  net.sock.destroy(); await wait(30); await idle(avr);
  assert.ok(full > 150, String(full));
  assert.ok(sent.length > 0 && sent.length <= 12, String(sent.length) + ' ' + sent.join(' '));
  assert.ok(sent.includes('?P') && sent.includes('?V') && !sent.includes('?RGB01'));
  sent.length = 0;
  avr.connect('y', 23); await idle(avr);
  assert.ok(sent.length > 150, String(sent.length));
});

test('reconnexion : zone 2 éteinte avant la coupure, allumée et réglée entre-temps, son volume est relu', async (t) => {
  // « ?ZV » n'était posé que pour une zone connue allumée : la zone rallumée pendant la coupure gardait à l'écran son
  // volume d'avant, et un preset qui la montait de 50 dB passait pour une hausse de 5 dB, sans question.
  const { avr, dev, net } = link(t);
  avr.gapMs = 5;
  avr.connect('x', 23); await idle(avr);
  const old = avr.state.z2.volume;
  assert.equal(avr.state.z2.power, false);
  assert.equal(old, 30, 'volume de zone lu à la première connexion');
  let stale = false;
  avr.on('state', (st) => { if (st.z2.power === true && st.z2.volume === old) stale = true; });
  dev.state.z2.power = true; dev.state.z2.volume = 5;
  net.sock.destroy(); await wait(30); await idle(avr);
  await until(() => avr.state.z2.volume === 5, 3000);
  assert.equal(avr.state.z2.power, true);
  assert.equal(stale, false, 'jamais « zone allumée » avec le volume d\'avant la coupure');
});

test('zone 2 allumée depuis l\'appli : son volume, sa sourdine et sa source sont relus', async (t) => {
  const { avr, dev } = link(t);
  avr.gapMs = 5;
  avr.connect('x', 23); await idle(avr);
  dev.state.z2.volume = 12;   // réglé entre-temps sur l'ampli, zone éteinte : rien ne l'a annoncé
  const asked = [];
  avr.on('sent', (c) => { if (c.startsWith('?')) asked.push(c); });
  avr.send('APO');
  await until(() => avr.state.z2.volume === 12 && asked.length >= 3, 3000);
  assert.deepEqual(asked, ['?ZV', '?Z2M', '?ZS']);
});

test('lancement : même ampli lu il y a moins d\'un jour → état repris, seulement l\'état courant et le modèle', async (t) => {
  const { avr } = link(t);
  const e = engineOn(avr);
  e.setConfig({ host: 'x', port: 23 });
  const sent = [];
  avr.on('sent', (c) => { if (c.startsWith('?')) sent.push(c); });
  avr.connect('x', 23); await idle(avr);
  await until(() => e.config().cache?.state?.model);
  const names = JSON.stringify(avr.state.names);
  // Nouveau lancement de l'appli : rien en mémoire, seulement ce qui est gardé
  avr.disconnect(); sent.length = 0;
  avr.connect('x', 23);
  assert.equal(JSON.stringify(avr.state.names), names, 'noms d\'entrées affichés tout de suite');
  await idle(avr);
  assert.ok(sent.length <= 13 && sent.includes('?RGD') && sent.includes('?P'), sent.join(' '));
  // Lecture gardée trop ancienne : tout est relu
  e.setConfig({ ...e.config(), cache: { ...e.config().cache, at: Date.now() - 25 * 3600e3 } });
  avr.disconnect(); sent.length = 0;
  avr.connect('x', 23); await idle(avr);
  assert.ok(sent.length > 150, String(sent.length));
});

test('lecture gardée mais un autre modèle répond à cette adresse : tout est relu', async (t) => {
  const { avr } = link(t);
  const e = engineOn(avr);
  e.setConfig({ host: 'x', port: 23, cache: { v: 4, host: 'x', model: 'SC-LX87', at: Date.now(), state: { model: 'SC-LX87', power: true, names: { '01': 'Ancien' } } } });
  const sent = [];
  avr.on('sent', (c) => { if (c.startsWith('?')) sent.push(c); });
  avr.connect('x', 23);
  assert.equal(avr.state.model, 'SC-LX87');
  await until(() => avr.state.model && avr.state.model !== 'SC-LX87');
  await idle(avr);
  assert.ok(sent.length > 150, String(sent.length));
  assert.notEqual(avr.state.names['01'], 'Ancien');
});

test('coupure pendant la première lecture : elle reprend où elle en était, rien de lu n\'est perdu', async (t) => {
  const { avr, net } = link(t);
  avr.gapMs = 5;
  const sent = [];
  avr.on('sent', (c) => { if (c.startsWith('?')) sent.push(c); });
  avr.connect('x', 23);
  await until(() => sent.length > 90);
  const input = avr.state.input, before = sent.length;
  net.sock.destroy(); await wait(30); await idle(avr);
  const after = sent.length - before;
  assert.ok(after < 180, `reprise : ${after} questions`);
  assert.ok(input && avr.state.input === input, 'ce qui était lu est resté');
  assert.equal(avr.readDone, true);
  assert.ok(avr.state.names && Object.keys(avr.state.names).length, 'la lecture est allée au bout');
});

test('arrière-plan : l\'ampli est libéré sans rien oublier ; au retour la lecture continue', async (t) => {
  const { avr } = link(t);
  avr.gapMs = 5;
  const sent = [];
  avr.on('sent', (c) => { if (c.startsWith('?')) sent.push(c); });
  avr.connect('x', 23);
  await until(() => sent.length > 90);
  avr.release();
  assert.equal(avr.status, 'disconnected');
  assert.ok(avr.state.input, 'état gardé');
  const before = sent.length;
  avr.reopen(); await idle(avr);
  assert.ok(sent.length - before < 180, String(sent.length - before));
  assert.equal(avr.readDone, true);
});

test('appli fermée par Android pendant la lecture : la partie lue et le reste à lire sont gardés', async (t) => {
  const { avr } = link(t);
  const e = engineOn(avr);
  e.setConfig({ host: 'x', port: 23 });
  const sent = [];
  avr.on('sent', (c) => { if (c.startsWith('?')) sent.push(c); });
  avr.connect('x', 23);
  await until(() => e.config().cache?.remaining?.length && e.config().cache.state.input, 8000);
  avr.disconnect();   // appli tuée : plus rien en mémoire
  const rest = e.config().cache.remaining.length;
  sent.length = 0;
  avr.connect('x', 23);
  assert.ok(avr.state.input, 'partie lue affichée tout de suite');
  await idle(avr);
  assert.ok(sent.length <= rest + 15, `${sent.length} questions pour ${rest} restantes`);
  assert.equal(avr.readDone, true);
});

test('écran : retour au premier plan sans connexion neuve ; arrière-plan par release/reopen ; lecture visible dans la fiche', () => {
  const boot = src('public/boot.js');
  assert.match(boot, /fetch\('\/api\/reconnect'/);
  assert.doesNotMatch(boot.split('function reconnectNow')[1].split('\n}')[0], /\/api\/connect/);
  const bg = src('mobile/native/background.js');
  assert.match(bg, /avr\.release\(\)/); assert.match(bg, /avr\.reopen\(\)/);
  assert.match(src('public/diag.js'), /'Lecture des réglages de l\\'ampli'/);
});
