'use strict';
// Règles du moteur (voir le plan de fiabilisation) : actions d'une liaison sans effet sur une autre, relances, plafond de volume,
// échelle eISCP, Solo confirmé par relecture, provenance des presets.
const test = require('node:test');
const assert = require('node:assert/strict');
const { rig, stop, wait, until, createDevice, createEiscpDevice } = require('./_rig');
const { load } = require('./_dom');
const { frame, toLatin1 } = require('../lib/eiscp');
const { nriXml } = require('../lib/fake-eiscp');
const { parseEcn } = require('../lib/discovery-core');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { EventEmitter } = require('node:events');
const packet = body => frame(`!1${body}\x1a\r\n`);

async function open(t, dev) {
  const store = { cfg: { commandDelay: 80, maxVolume: 121 }, presets: [
    { id: 'saved', name: 'Film', data: { volume: 121 }, verifiedVolumes: { main: true } },
  ] };
  const r = rig({ eiscpDev: dev, store });
  t.after(() => stop(r));
  r.avr.gapMs = 8;
  r.avr.connect('sim', 60128);
  await r.synced();
  r.avr.gapMs = 80;
  r.frames.length = 0;
  return r;
}

test('Sans fiche : une ancienne consigne ne doit pas annuler six baisses confirmées', async t => {
  const dev = createEiscpDevice({ nri: false, zones: { 1: { volstep: 1 } } });
  const r = await open(t, dev);
  await r.post('/api/presets/saved/apply', {});
  await until(() => dev.state.MVL === 62, 1000);
  for (let i = 1; i <= 6; i++) {
    await r.post('/api/cmd', { name: 'volumeDown' });
    await until(() => dev.state.MVL === 62 - i, 500);
    await wait(90);
  }
  await wait(2100);
  assert.equal(dev.state.MVL, 56, r.frames.join(' '));
});

test('Sans fiche : un appui avant le retour du preset ne dépasse jamais le plafond de -20 dB', async t => {
  const dev = createEiscpDevice({ nri: false, zones: { 1: { volstep: 1 } } });
  const r = await open(t, dev);
  const raw = r.raws.at(-1), emit = raw.emit.bind(raw);
  raw.emit = (ev, ...args) => ev === 'data' && String(args[0]).includes('!1MVL')
    ? setTimeout(() => emit(ev, ...args), 450) : emit(ev, ...args);
  await r.post('/api/presets/saved/apply', {});
  assert.equal(dev.state.MVL, 62);
  await r.post('/api/cmd', { name: 'volumeUp' });
  await wait(650);
  assert.ok(dev.state.MVL <= 62, `${dev.state.MVL - 82} dB : ${r.frames.join(' ')}`);
});

test('Fiche rectifiée dans le même paquet que MVL : pas de capture à l’ancienne échelle', async t => {
  // Le pas physique reste 0,5 dB. La première fiche annonce à tort 1 dB.
  const dev = createEiscpDevice();
  dev.state.MVL = 40;
  const stream = dev.stream;
  dev.stream = () => {
    const io = stream();
    return s => s.includes('NRIQSTN') ? packet('NRI' + toLatin1(nriXml({ 1: { volstep: 1 } }))) : io(s);
  };
  const r = await open(t, dev);
  const raw = r.raws.at(-1), io = raw.io;
  raw.io = s => s.includes('MVLQSTN') ? '' : io(s);
  raw.emit('data', packet('MVL28') + packet('NRI' + toLatin1(nriXml())));
  await wait(150);
  const save = await r.post('/api/presets', { name: 'Test', fields: ['volume'] });
  if (save.status === 200) {
    const p = r.store.presets.find(x => x.name === 'Test');
    if (p) await r.post(`/api/presets/${p.id}/apply`, {});
  }
  await wait(150);
  assert.equal(dev.state.MVL, 40, `écart ${(dev.state.MVL - 40) / 2} dB : ${r.frames.join(' ')}`);
});

test('Sauvegarde puis import : une capture sans mesure ne doit pas rétablir le son', async t => {
  const dev = createEiscpDevice({ zones: { 1: { volstep: null } } });
  const r = await open(t, dev);
  await r.post('/api/presets', { name: 'Nuit', fields: ['volume', 'mute'] });
  const apply = () => r.post(`/api/presets/${r.store.presets.find(p => p.name === 'Nuit').id}/apply`, {});
  await r.post('/api/cmd', { name: 'muteOn' });
  await until(() => r.avr.state.mute === true, 1000);
  await apply();
  assert.equal(dev.state.AMT, '01');
  const ui = load(['core.js', 'diag.js', 'view-more.js']);
  ui.run('App').meta = r.engine.snapshot();
  const backup = JSON.parse(ui.run('backupText()'));
  assert.equal((await r.post('/api/presets/import', backup)).status, 200);
  await apply();
  await wait(180);
  assert.equal(dev.state.AMT, '01', r.frames.join(' '));
});

function classic(t) {
  const r = rig({ reply: () => [] });
  t.after(() => stop(r));
  r.avr.refresh = () => {};
  r.avr.connect('sim', 23);
  return r;
}

test('Sans écho : une sélection de source ne repart pas après la mise en veille', async t => {
  const r = classic(t);
  await until(() => r.avr.status === 'connected');
  r.sock().emit('data', 'PWR0\r');
  r.avr.send('01FN');
  await wait(100);
  r.sock().emit('data', 'PWR1\r');
  await wait(2550);
  assert.deepEqual(r.written.filter(c => c === '01FN'), ['01FN']);
});

test('E02 puis extinction de la zone 2 : la zone principale allumée ne justifie pas la relance', async t => {
  const r = classic(t);
  await until(() => r.avr.status === 'connected');
  r.sock().emit('data', 'PWR0\rAPR0\r');
  r.avr.send('04ZS');
  await wait(40);
  r.sock().emit('data', 'E02\rAPR1\r');
  await wait(650);
  assert.deepEqual(r.written.filter(c => c === '04ZS'), ['04ZS']);
});

test('Après échec sur A, le choix explicite de B doit permettre de rechercher sa nouvelle adresse', async t => {
  const ecn = host => parseEcn(host, '!1ECNVSX-LX303/60128/XX/0009B0123456\r');
  let found = [];
  const r = rig({ eiscpDev: { stream: () => () => '' }, extra: { discoverFn: async () => found } });
  t.after(() => stop(r));
  const choose = host => r.post('/api/connect', { host, port: 60128, proto: 'eiscp' });
  const fail = async () => {
    await wait(20);
    const raw = r.raws.at(-1);
    raw.emit('error', new Error('offline'));
    raw.emit('close');
    await wait(50);
  };
  await choose('sim-a');
  await fail();
  found = [ecn('sim-b')];
  await r.post('/api/discover');
  await choose('sim-b');
  assert.ok(r.store.cfg.mac);
  found = [ecn('sim-b-new')];
  await fail();
  assert.equal(r.store.cfg.host, 'sim-b-new');
});

const original = [54, 50, 52, ...Array(14).fill(50)];
async function soloRig(t) {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  dev.state.levels = [...original];
  const store = { cfg: { commandDelay: 30, host: 'x', port: 8102 } };
  let current;
  t.after(() => { if (current) stop(current); });
  async function start(device = dev, reply) {
    if (current) stop(current);
    current = rig({ dev: device, store, reply });
    current.avr.gapMs = 10;
    current.avr.connect('x', 8102);
    await current.synced();
    return current;
  }
  async function isolate() {
    assert.equal((await current.post('/api/solo', { index: 2 })).status, 200);
    await until(() => dev.state.levels[0] === 26, 2000);
    await wait(150);
    assert.ok(store.cfg.soloBackup);
  }
  const first = await start();
  await until(() => store.cfg.cache && !store.cfg.cache.remaining, 3000);
  return { first, dev, store, start, isolate };
}

test('Solo commencé après reprise du cache : même ampli, restauration automatique', async t => {
  const { start, isolate, dev, store } = await soloRig(t);
  await start();
  await isolate();
  const mac = store.cfg.soloBackup.mac;
  const r = await start();
  await until(() => r.avr.state.soloKey || !store.cfg.soloBackup, 4000);
  assert.deepEqual(dev.state.levels, original, `MAC sauvegardée : ${mac}, en attente : ${r.avr.state.soloPending}`);
});

test('Solo commencé après retour au premier plan : pas de restauration manuelle sur un autre ampli', async t => {
  const { first, start, isolate, store } = await soloRig(t);
  first.avr.release();
  first.avr.reopen();
  await first.synced();
  await isolate();
  const other = createDevice({ demo: true, profile: 'basic' });
  const before = [...other.state.levels];
  const r = await start(other, (cmd, lines) => cmd === '?SVB' ? ['SVBAABBCCDDEEFF'] : lines);
  await until(() => r.avr.state.soloKey || !store.cfg.soloBackup, 4000);
  assert.equal(r.avr.live.mac, 'AABBCCDDEEFF');
  assert.equal(r.avr.live.model, 'VSX-1020');
  assert.deepEqual(other.state.levels, before, 'avant confirmation');
  const result = await r.post('/api/solo', { recover: true, key: r.avr.state.soloKey });
  await wait(400);
  assert.deepEqual(other.state.levels, before, `récupération manuelle : HTTP ${result.status}`);
});

test('Solo : refus B00 puis fermeture avant la relance, les niveaux doivent rester récupérables', async t => {
  const { first, start, isolate, dev, store } = await soloRig(t);
  await isolate();
  const handle = dev.handle;
  let refused = false;
  dev.handle = cmd => {
    if (!refused && /^\d+ILV$/.test(cmd)) { refused = true; return ['B00']; }
    return handle(cmd);
  };
  await first.post('/api/solo', { restore: true });
  await wait(100);
  assert.ok(refused);
  const kept = !!store.cfg.soloBackup;
  await start();
  await wait(1200);
  assert.deepEqual(dev.state.levels, original, `sauvegarde présente à la fermeture : ${kept}`);
});

test('Changement d’ampli : un « + » sans écho sur A ne provoque aucune commande sur B', async t => {
  let cfg = { maxVolume: 121, commandDelay: 30 };
  const writes = [];
  class Socket extends EventEmitter {
    constructor(host) { super(); this.host = host; setImmediate(() => this.emit('connect')); }
    setEncoding() {} setTimeout() {} destroy() {}
    write(d) {
      const cmd = d.trim();
      writes.push([this.host, cmd]);
      const answer = cmd === '?P' ? 'PWR0' : this.host === 'sim-b' && cmd === '?V' ? 'VOL141' : null;
      if (answer) setTimeout(() => this.emit('data', answer + '\r'), 4);
    }
  }
  const avr = new Avr({ createSocket: host => new Socket(host) });
  const engine = createEngine({ avr, store: { getConfig: () => cfg, saveConfig: c => { cfg = c; }, loadPresets: () => [] } });
  t.after(() => avr.disconnect());
  const post = (name, body) => engine.handle('POST', '/api/' + name, body);
  await post('connect', { host: 'sim-a', port: 23 });
  await wait(130);
  await post('cmd', { name: 'volumeUp' });
  await wait(460);
  await post('connect', { host: 'sim-b', port: 23 });
  await wait(550);
  assert.deepEqual(writes.filter(([host, cmd]) => host === 'sim-b' && !cmd.startsWith('?')), []);
});

test('Retour au premier plan : un autre modèle à la même adresse est détecté', async t => {
  const a = createDevice({ demo: true, profile: 'fy11' }), b = createDevice({ demo: true, profile: 'basic' });
  const r = rig({ dev: a });
  t.after(() => stop(r));
  r.avr.gapMs = 10;
  r.avr.connect('x', 8102);
  await r.synced();
  r.avr.release();
  a.handle = cmd => cmd === '?SVB' ? ['SVBAABBCCDDEEFF'] : b.handle(cmd);
  r.avr.reopen();
  await r.synced();
  await wait(250);
  assert.equal(r.avr.state.model, 'VSX-1020', `questions : ${r.written.filter(q => /RGD|SVB/.test(q)).join(' ') || 'aucune'}`);
});

test('Reconnexion eISCP sans fiche immédiate : protocole conservé et lecture rapide', async t => {
  const store = { cfg: { commandDelay: 30 } };
  let r = rig({ store, eiscpDev: createEiscpDevice() });
  r.avr.gapMs = 8;
  await r.post('/api/connect', { host: 'sim', port: 60128, proto: 'eiscp' });
  await r.synced();
  await until(() => store.cfg.cache?.model && !store.cfg.cache.remaining, 3000);
  stop(r);
  r = rig({ store, eiscpDev: createEiscpDevice({ nri: false }) });
  t.after(() => stop(r));
  r.avr.gapMs = 8;
  let largest = 0;
  r.avr.on('sync', () => { largest = Math.max(largest, r.avr.lowQueue.length); });
  r.avr.connect('sim', 60128, 'eiscp');
  await r.synced();
  await wait(150);
  assert.equal(r.avr.state.protocol, 'eiscp');
  assert.notEqual(r.avr.state.model, 'eISCP');
  assert.ok(largest < 60, `file de lecture : ${largest} questions`);
});

// Trouvés par la simulation de pannes (test/fuzz-engine.test.js, graines 3198 et 2061)
test('Preset à la limite, écho en retard, puis consigne plus basse : « + » ne part pas de la seconde', async t => {
  let cfg = { maxVolume: 121, commandDelay: 30 }, volume = 101;
  class Socket extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit('connect')); }
    setEncoding() {} setTimeout() {} destroy() {}
    write(d) {
      const cmd = d.trim(), say = (s, ms) => setTimeout(() => this.emit('data', s + '\r'), ms);
      if (cmd === '?P') say('PWR0', 2);
      else if (cmd === '?V') say(`VOL${volume}`, 2);
      else if (cmd === '121VL') { volume = 121; say('VOL121', 800); }   // appliquée, écho en retard
      else if (cmd === 'VU') { volume += 2; say(`VOL${volume}`, 2); }
      // 052VL : perdue, ni appliquée ni répondue
    }
  }
  const avr = new Avr({ createSocket: () => new Socket() });
  const engine = createEngine({ avr, store: { getConfig: () => cfg, saveConfig: (c) => { cfg = c; }, loadPresets: () => [] } });
  t.after(() => avr.disconnect());
  const cmd = (name, arg) => engine.handle('POST', '/api/cmd', { name, arg });
  await engine.handle('POST', '/api/connect', { host: 'sim', port: 23 });
  await until(() => avr.state.volume === 101, 3000);
  await cmd('volumeSet', 121);
  await wait(40);
  await cmd('volumeSet', 52);
  await wait(60);
  const up = await cmd('volumeUp');
  await wait(1200);
  assert.ok(volume <= 121, `volume ${volume}, réponse ${JSON.stringify(up.body)}`);
});

test('eISCP, aucun compte reçu sur la liaison : une consigne restée sans réponse ne laisse pas passer « + »', async t => {
  const dev = createEiscpDevice();
  dev.state.MVL = 0x9A;   // −5 dB, au-dessus du plafond de −20 dB (bouton de l'ampli)
  const stream = dev.stream;
  dev.stream = () => { const io = stream(); return (s) => (/MVL/.test(s) ? '' : io(s)); };   // le volume ne répond jamais
  const r = rig({ eiscpDev: dev, store: { cfg: { maxVolume: 121, commandDelay: 30 } } });
  t.after(() => stop(r));
  r.avr.gapMs = 5;
  r.avr.connect('sim', 60128);
  await until(() => r.avr.status === 'connected' && r.avr.state.power != null, 8000);
  await r.post('/api/cmd', { name: 'volumeSet', arg: 89 });
  await wait(100);
  await r.post('/api/cmd', { name: 'volumeUp' });
  await wait(300);
  assert.ok(!r.frames.includes('MVLUP'), r.frames.join(' '));
});

// Relevé par la relecture de Neon
test('Solo pressé pendant l\'identification, autre ampli choisi : rien ne démarre ni n\'est gardé', async t => {
  const store = { cfg: { commandDelay: 30, host: 'x', port: 8102 } };
  const r = rig({ store, reply: (c, l) => (c === '?RGD' || c === '?SVB' ? [] : l) });
  t.after(() => stop(r));
  r.avr.connect('x', 8102); await r.synced();
  const pressed = r.post('/api/solo', { index: 2 });
  await wait(100);
  await r.post('/api/connect', { host: 'y', port: 8102 });
  assert.deepEqual((await pressed).body, { cancelled: true });
  await wait(300);
  assert.deepEqual(r.written.filter((c) => /^\d{14,}ILV$/.test(c)), []);
  assert.equal(store.cfg.soloBackup, undefined);
});

// Relevés par la contre-expertise d'Astra : horloge simulée, réponses rendues dans l'ordre par le faux ampli
async function ordered(t, { profile = 'fy11', eiscpDev = null, echoMs = 15, cfg = {}, volume = 91, handle = null, before = null } = {}) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_700_000_000_000 });
  const tick = async (ms) => { for (let i = 0; i < ms; i += 5) { t.mock.timers.tick(5); await 0; await 0; } };
  const r = rig({ profile, eiscpDev, echoMs, store: { cfg: { maxVolume: 121, commandDelay: 30, ...cfg }, presets: [{ id: 'p', data: { volume: 79, mute: false } }] } });
  t.after(() => stop(r));
  const s = r.dev.state, h = r.dev.handle;
  if (!eiscpDev) { s.volume = volume; s.mute = true; }
  before?.(s);
  r.dev.handle = (c) => (c === '?SVB' ? ['SVB0200000000AA'] : handle ? handle(c, h) : h(c));
  r.avr.connect('a', eiscpDev ? 60128 : 23);
  await tick(80000);
  r.written.length = r.frames.length = 0;
  return { r, s, tick, cmd: (name, arg) => r.post('/api/cmd', { name, arg }) };
}

test('Preset qui rend le son, consigne plus haute pas encore confirmée : la sourdine reste', async t => {
  const { r, s, tick, cmd } = await ordered(t, { echoMs: 80, cfg: { maxVolume: 161 }, volume: 61, handle: (c, h) => (c === '079VL' ? [] : h(c)) });
  await cmd('volumeSet', 151); await tick(10);
  let res = null;
  void r.post('/api/presets/p/apply', {}).then((x) => { res = x.body; });
  await tick(15000);
  assert.equal(s.mute, true, `${s.volume} ${r.written.join(' ')}`);
  assert.equal(res?.muteKept, true, JSON.stringify(res));
});

test('Remise d\'un Solo refusée, réponse de niveaux d\'avant en retard : la sauvegarde reste', async t => {
  const { r, s, tick } = await ordered(t, { echoMs: 300, handle: (c, h) => (c === '50'.repeat(17) + 'ILV' ? ['E04'] : h(c)) });
  void r.post('/api/probe', { queries: ['?ILV'] }); await tick(100);
  await r.post('/api/solo', { index: 0 }); await tick(100);
  await r.post('/api/solo', { restore: true });
  await tick(15000);
  assert.deepEqual(s.levels.slice(0, 3), [50, 26, 26]);
  assert.ok(r.store.cfg.soloBackup, r.written.join(' '));
});

test('Commandes réduites : « + » puis consigne à la limite, le pas automatique ne la franchit pas', async t => {
  const { r, s, tick, cmd } = await ordered(t, { profile: 'limited', echoMs: 50, cfg: { commandDelay: 80 }, volume: 119 });
  await cmd('volumeUp'); await tick(30); await cmd('volumeSet', 121);
  await tick(15000);
  assert.ok(s.volume <= 121, `${s.volume} : ${r.written.join(' ')}`);
});

test('eISCP zone 2 sans fiche : l\'écho d\'une consigne ne libère pas le pas encore en route', async t => {
  const e = createEiscpDevice({ nri: false, zones: { 2: { volstep: 1 } } });
  e.state.ZPW = '01';
  const { r, tick, cmd } = await ordered(t, { eiscpDev: e, echoMs: 0 });
  const k = r.raws.at(-1), io = k.io;
  k.io = (x) => { const y = io(x); if (y) setTimeout(() => k.emit('data', y), 100); return ''; };
  await cmd('z2VolSet', 60); await tick(40); await cmd('z2VolUp'); await tick(70); await cmd('z2VolUp');
  await tick(15000);
  assert.ok(e.state.ZVL <= 62, `${e.state.ZVL} : ${r.frames.join(' ')}`);
});

test('Volume absolu refusé, « − » pressé pendant sa confirmation : rien ne repart vers l\'ancienne consigne', async t => {
  const { r, s, tick, cmd } = await ordered(t, { handle: (c, h) => (c === '121VL' ? ['E04'] : h(c)) });
  await cmd('volumeSet', 121); await tick(100); await cmd('volumeDown');
  await tick(15000);
  assert.equal(s.volume, 89, r.written.join(' '));
});

test('HDZone : l\'écho XV répond à la consigne, le volume changé sur l\'ampli n\'est pas écrasé', async t => {
  const { r, s, tick, cmd } = await ordered(t, { profile: 'modern', before: (st) => { st.hdz.power = true; } });
  await cmd('hdzVolSet', 60); await tick(300);
  s.hdz.volume = 20; r.sock().emit('data', 'XV20\r\n');
  await tick(15000);
  assert.equal(s.hdz.volume, 20, r.written.join(' '));
});

// Relevés par la contre-expertise de Neon
test('Recapture eISCP, volume inconnu : un volume à mesurer le reste, un volume mesuré reste valable', async t => {
  const r = rig({ eiscpDev: createEiscpDevice({ nri: false }) });
  t.after(() => stop(r));
  r.avr.gapMs = 5;
  r.avr.connect('sim', 60128); await r.synced();
  assert.equal(r.avr.state.volume, null);
  // Capturé sans volume mesurable, puis recapturé sans la case volume (indisponible à l'écran tant qu'il est inconnu)
  await r.post('/api/presets', { name: 'Nuit', fields: ['input', 'mute', 'volume'] });
  const nuit = r.store.presets.find((p) => p.name === 'Nuit');
  assert.equal(nuit.pendingVolume, true);
  await r.post('/api/presets', { id: nuit.id, name: 'Nuit', fields: ['input', 'mute'] });
  assert.equal(r.store.presets.find((p) => p.id === nuit.id).pendingVolume, true, 'sa sortie de sourdine attend toujours un volume');
  // Volume mesuré lors d'une capture précédente, gardé par la recapture
  r.store.presets.push({ id: 'film', name: 'Film', data: { input: '25', volume: 117, mute: false }, verifiedVolumes: { main: true, z2: false } });
  await r.post('/api/presets', { id: 'film', name: 'Film', fields: ['input', 'mute', 'volume'] });
  const film = r.store.presets.find((p) => p.id === 'film');
  assert.equal(film.pendingVolume, undefined);
  assert.equal(film.verifiedVolumes.main, true);
  const res = await r.post('/api/presets/film/apply', {});
  assert.ok(!res.body.volumeSkipped, JSON.stringify(res.body));
});

function bareEngine(t, cfg, extra) {
  const store = { cfg };
  class S extends EventEmitter { setEncoding() {} setTimeout() {} write() {} destroy() {} }
  const avr = new Avr({ createSocket: () => new S() });
  const engine = createEngine({ avr, store: { getConfig: () => store.cfg, saveConfig: (c) => { store.cfg = c; }, loadPresets: () => [] }, discoverFn: async () => [], identifyFn: async () => null, ...extra });
  t.after(() => { avr.wanted = false; avr.disconnect(); });
  return { avr, engine, store };
}

test('Recherche d\'une nouvelle adresse abandonnée en arrière-plan : reprise au retour au premier plan', async t => {
  let scans = 0;
  const { avr } = bareEngine(t, { host: '192.0.2.20', port: 23, mac: '020000000001', model: 'VSX-921' }, { discoverFn: async () => { scans++; return []; }, idFn: async () => ({}) });
  avr.connect('192.0.2.20', 23);
  avr.setStatus('disconnected', { error: 'ETIMEDOUT' }); await wait(20);
  assert.equal(scans, 1);
  avr.release(); avr.reopen();
  avr.setStatus('disconnected', { error: 'ETIMEDOUT' }); await wait(20);
  assert.equal(scans, 2);
});

test('Connexion par adresse, port eISCP 60129 vérifié par le diagnostic : protocole eISCP', async t => {
  const { avr, engine, store } = bareEngine(t, {}, {
    diagnoseFn: async (host) => ({ host, verdict: 'eiscp', port: 60129, eiscpVerified: true, ports: [{ port: 60129, state: 'open', answers: true, eiscp: true }] }),
  });
  assert.equal((await engine.handle('POST', '/api/connect', { host: '192.0.2.50' })).status, 200);
  assert.equal(avr.port, 60129);
  assert.equal(avr.proto, 'eiscp');
  assert.equal(store.cfg.proto, 'eiscp');
});

// ---------- Troisième contre-expertise (GPT 6.3 Astra) ----------

test('eISCP : une échelle de zone réglée pour un ampli classique n\'y vaut pas, la limite affichée est celle envoyée', async () => {
  const configs = [];
  for (const zero of [81, 91]) {
    const dev = createEiscpDevice(); dev.state.ZPW = '01';
    const a = rig({ eiscpDev: dev });
    a.engine.subscribe((e, p) => { if (e === 'config') configs.push(p); });
    await a.post('/api/config', { zoneScale: { max: 99, zero, step: 1 }, volumeScale: { max: 185, zero: 171, step: 0.5 }, maxVolume: 121 });
    await a.post('/api/connect', { host: 'sim', port: 60128 });
    await until(() => a.avr.state.z2?.volume != null, 4000);
    const m = a.engine.snapshot(), n = m.zoneMaxVolume;
    assert.deepEqual([m.zoneScale, m.volumeScale], [{ max: 81, zero: 81, step: 1 }, { max: 185, zero: 161, step: 0.5 }], `zéro ${zero}`);
    assert.equal(n, 61, '-20 dB');
    assert.equal((await a.post('/api/cmd', { name: 'z2VolSet', arg: n })).status, 200);
    await until(() => a.frames.some((f) => f.startsWith('ZVL') && f !== 'ZVLQSTN'), 2000);
    assert.equal(dev.state.ZVL / 2 - 82, -20, 'l\'ampli reçoit la limite affichée');
    assert.deepEqual(configs.at(-1).zoneScale, { max: 81, zero: 81, step: 1 }, 'l\'écran est prévenu');
    stop(a);
  }
});

test('Annonce ECN choisie avant la fin de la recherche : identité gardée, l\'ampli est retrouvé à une autre adresse', async () => {
  const ad = (h) => parseEcn(h, frame('!1ECNVSX-LX303/60128/DX/0009B0123456\x1a\r\n'));
  const first = ad('A');
  let end, scans = 0, dev = null;
  const b = rig({ eiscpDev: createEiscpDevice(), extra: { discoverFn: async ({ onProgress }) => {
    if (scans++) return { found: [ad('B')] };
    onProgress({ phase: 'found', device: first });
    await new Promise((r) => { end = r; });
    return { found: [first] };
  } } });
  b.engine.subscribe((e, p) => { if (e === 'progress' && p.device) dev = JSON.parse(JSON.stringify(p.device)); });
  const scan = b.post('/api/discover'); await wait(0);
  await b.post('/api/connect', { host: dev.host, port: dev.port, proto: 'eiscp' });
  await until(() => b.avr.state.power === true, 3000);
  end(); await scan;
  assert.equal(b.store.cfg.mac, '0009B0123456', 'identité mémorisée');
  b.raws[0].emit('error', new Error('ETIMEDOUT')); b.raws[0].emit('close');
  await until(() => b.store.cfg.host === 'B', 8000);
  stop(b);
});

test('Démo demandée puis ampli choisi pendant son démarrage : le choix le plus récent l\'emporte', async () => {
  let finish, closed = 0;
  const c = rig({ extra: { startDemo: () => new Promise((r) => { finish = () => r({ host: 'demo.local', port: 0, close() { closed++; } }); }) } });
  const old = c.post('/api/demo', { on: true });
  const last = await c.post('/api/connect', { host: 'x', port: 8102 });
  finish();
  assert.deepEqual((await old).body, { superseded: true });
  assert.equal(last.status, 200);
  assert.deepEqual([c.avr.host, c.engine.isDemo(), c.store.cfg.host, closed], ['x', false, 'x', 1]);
  stop(c);
});

test('Ambiance appliquée pendant une coupure : pas annoncée appliquée, seuls les réglages acceptés sont comptés', async () => {
  const d = rig(), codes = [];
  const L = load(['core.js', 'view-more.js'], { extra: { AboutCard() {}, Scenes: require('../public/scenes'),
    fetch: async (p, o) => { const r = await d.post(p, JSON.parse(o.body)); codes.push(r.status); return { ok: r.status === 200, status: r.status, json: async () => r.body }; } } });
  L.ctx.meta = d.engine.snapshot();
  await L.run(`App.state = { params: { ATH: 2, ATL: 2 }, model: 'VSX' }; App.meta = meta; var notices = []; App.toast = (t) => notices.push(t);
    applyScene(Scenes.SCENES[2])`);
  assert.deepEqual(codes, [409], 'arrêt à la première coupure');
  assert.deepEqual(JSON.parse(L.run('JSON.stringify(notices)')), ['Non connecté', '« Musique » appliqué en partie : connexion perdue. Applique-le de nouveau une fois reconnecté.']);
  stop(d);
});