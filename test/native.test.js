'use strict';
// Moteur de l'APK sans réseau : Avr + moteur partagé sur le récepteur simulé en mémoire (mobile/native/socket.js).
const test = require('node:test');
const assert = require('node:assert');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createSocketFactory, startDemo, DEMO_HOST } = require('../mobile/native/socket');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(50); } };

function make() {
  const mem = { cfg: {}, presets: [] };
  const avr = new Avr({ createSocket: createSocketFactory(null) });
  const engine = createEngine({
    avr, startDemo,
    discoverFn: async () => [], identifyFn: async () => null,
    store: { getConfig: () => mem.cfg, saveConfig: (c) => { mem.cfg = c; }, loadPresets: () => mem.presets, savePresets: (l) => { mem.presets = l; } },
  });
  avr.gapMs = 5;
  return { avr, engine, mem };
}

test('démo en mémoire : connexion, synchronisation, commande et préréglage', async () => {
  const { avr, engine, mem } = make();
  const r = await engine.handle('POST', '/api/demo', { on: true, profile: 'modern' });
  assert.equal(r.status, 200);
  await until(() => avr.state.model && avr.state.levelsMode === 'CLV' && Object.keys(avr.state.names).length > 5);
  assert.equal(avr.host, DEMO_HOST);
  assert.equal(avr.state.z3.power, false);   // zone 3 présente sur le profil récent

  assert.equal((await engine.handle('POST', '/api/set', { code: 'ATH', value: '3' })).status, 200);
  await until(() => avr.state.params.ATH === 3);

  const saved = await engine.handle('POST', '/api/presets', { name: 'Soirée' });
  assert.equal(saved.body.presets.length, 1);
  assert.equal(mem.presets.length, 1);
  assert.equal((await engine.handle('POST', `/api/presets/${mem.presets[0].id}/apply`)).status, 200);

  // la sécurité est identique à la version serveur
  assert.equal((await engine.handle('POST', '/api/send', { cmd: '185VL' })).status, 400);
  assert.equal((await engine.handle('POST', '/api/set', { code: 'SSQ', value: '1' })).status, 409);

  await engine.handle('POST', '/api/demo', { on: false });
  assert.equal(avr.status, 'disconnected');
});

test('profil ancien : niveaux ILV et égaliseur', async () => {
  const { avr, engine } = make();
  await engine.handle('POST', '/api/demo', { on: true, profile: 'fy11' });
  await until(() => avr.state.levels && avr.state.eq);
  assert.equal(avr.state.levelsMode, 'ILV');
  await engine.handle('POST', '/api/demo', { on: false });
});

test('profils de démo : chaque génération expose ses propres fonctions, changement de modèle à chaud', async () => {
  const { avr, engine } = make();
  const done = () => avr.state.model && avr.status === 'connected' && avr.lowQueue.length === 0 && !avr.timer;
  const run = async (profile) => {
    assert.equal((await engine.handle('POST', '/api/demo', { on: true, profile })).status, 200);
    await until(() => avr.state.model && done());
    await wait(100);
    return avr.state;
  };
  let s = await run('basic');
  assert.equal(s.model, 'VSX-1020');
  assert.equal(s.z2.power, null); assert.equal(s.eq, null); assert.equal(s.video.B, undefined);
  assert.equal(s.levelsMode, 'ILV'); assert.equal(s.params.ATW, undefined);
  assert.equal(engine.snapshot().demoProfile, 'basic');

  s = await run('mid');   // pas d'arrêt explicite : le moteur remplace le récepteur simulé
  assert.equal(s.model, 'VSX-930');
  assert.equal(s.levelsMode, 'CLV'); assert.equal(s.z2.power, false); assert.equal(s.z3.power, null);
  assert.ok(s.params.ATW !== undefined); assert.equal(s.video.B, undefined);   // signal HDMI lisible, sans convertisseur vidéo
  assert.equal(engine.snapshot().demoProfile, 'mid');
  assert.deepEqual(Object.keys(engine.snapshot().demoProfiles), ['basic', 'limited', 'limited12', 'fy11', 'mid', 'lx', 'modern']);

  s = await run('limited');   // jeu de commandes réduit (type VSX-828) : reconnu, seules les commandes de base sont lues
  assert.equal(s.model, 'VSX-828');
  assert.equal(s.limited, true); assert.equal(s.z2.power, false); assert.equal(s.mode, null); assert.equal(s.levels, null);
  assert.deepEqual(Object.keys(s.names), [], 'pas de noms d\'entrées');
  assert.ok(s.inputsPresent.length > 10 && !s.inputsPresent.includes('19'), 'seules les entrées annoncées par l\'ampli sont proposées');
  s = await run('limited12');   // même famille, année 2012 (type VSX-827) : pas de zone 2
  assert.equal(s.model, 'VSX-827');
  assert.equal(s.limited, true); assert.equal(s.z2.power, null);
  await engine.handle('POST', '/api/demo', { on: false });
});

test('diagnostic complet : /api/refresh relit tout l\'état en lecture seule', async () => {
  const { avr, engine } = make();
  assert.equal((await engine.handle('POST', '/api/refresh')).status, 409);   // pas d'ampli : refusé
  await engine.handle('POST', '/api/demo', { on: true, profile: 'mid' });
  await until(() => avr.state.model && avr.status === 'connected' && avr.lowQueue.length === 0);
  const sent = [];
  avr.on('sent', (l) => sent.push(l));
  const syncs = [];
  avr.on('sync', (p) => syncs.push(p));
  assert.equal((await engine.handle('POST', '/api/refresh')).status, 200);
  assert.ok(Math.max(...syncs.map((p) => p.total)) > 50);
  await until(() => avr.lowQueue.length === 0 && !avr.timer);
  assert.ok(sent.length > 50);
  assert.deepEqual(sent.filter((c) => !c.startsWith('?')), []);   // aucune commande d'écriture
  await engine.handle('POST', '/api/demo', { on: false });
});

// --- Prise native : délai de connexion ---
test('prise native : le délai de connexion est celui demandé par l\'appelant (balayage du réseau), 5 s au plus', async () => {
  const calls = [];
  const plugin = { addListener() {}, connect: (o) => { calls.push(o); return new Promise(() => {}); }, close: async () => {}, write: async () => {} };
  const create = createSocketFactory(plugin);
  const a = create('10.0.0.1', 23); a.setTimeout(600);       // balayage : inutile de garder 5 s une tentative que plus personne n'attend
  const b = create('10.0.0.2', 23); b.setTimeout(15000);     // liaison avec l'ampli
  const c = create('10.0.0.3', 23);
  const d = create('10.0.0.4', 23); d.destroy();             // abandonnée aussitôt : aucune tentative
  await wait(10);
  assert.deepEqual(calls.map((o) => [o.host, o.timeout]), [['10.0.0.1', 600], ['10.0.0.2', 5000], ['10.0.0.3', 5000]]);
  [a, b, c].forEach((s) => s.destroy());
});

// --- Arrière-plan : l'ampli n'accepte qu'un client à la fois ---
const { createBackground } = require('../mobile/native/background');
function fakeLink(over = {}) {
  const calls = [];
  const avr = { host: '10.0.0.5', port: 8102, proto: null, wanted: true, status: 'connected',
    disconnect() { calls.push('disconnect'); this.wanted = false; this.status = 'disconnected'; },
    connect(h, p, proto) { calls.push(`connect ${h}:${p}`); this.wanted = true; }, ...over };
  return { avr, calls };
}

test('arrière-plan : la liaison est libérée après le délai, et reprise au retour', async () => {
  const { avr, calls } = fakeLink();
  const bg = createBackground({ avr, isDemo: () => false, delay: 20 });
  bg.hidden(); await wait(50);
  assert.deepEqual(calls, ['disconnect']);
  bg.visible();
  assert.deepEqual(calls, ['disconnect', 'connect 10.0.0.5:8102']);
});

test('arrière-plan : une liaison perdue qui se retente encore est libérée aussi (elle ne reprend pas l\'ampli, appli cachée)', async () => {
  const { avr, calls } = fakeLink({ status: 'disconnected' });   // coupure en cours, nouvelles tentatives programmées
  const bg = createBackground({ avr, isDemo: () => false, delay: 20 });
  bg.hidden(); await wait(50);
  assert.deepEqual(calls, ['disconnect']);
  bg.visible();
  assert.deepEqual(calls, ['disconnect', 'connect 10.0.0.5:8102']);
});

test('arrière-plan : rien si l\'appli revient avant le délai, en démo, ou si l\'utilisateur s\'était déconnecté', async () => {
  const quick = fakeLink(), bq = createBackground({ avr: quick.avr, isDemo: () => false, delay: 40 });
  bq.hidden(); await wait(10); bq.visible(); await wait(60);
  const demo = fakeLink(), bd = createBackground({ avr: demo.avr, isDemo: () => true, delay: 20 });
  bd.hidden(); await wait(50); bd.visible();
  const off = fakeLink({ wanted: false, status: 'disconnected' }), bo = createBackground({ avr: off.avr, isDemo: () => false, delay: 20 });
  bo.hidden(); await wait(50); bo.visible();
  assert.deepEqual([quick.calls, demo.calls, off.calls], [[], [], []]);
});

// Prise native Android : une fermeture demandée avec une erreur (délai dépassé, port eISCP muet) la dit avant de se
// fermer, comme une prise Node ; sans elle, la coupure passait pour volontaire (ni recherche d'adresse, ni diagnostic)
test('prise native : une fermeture sur erreur dit l\'erreur avant de se fermer', async () => {
  const plugin = { addListener() {}, connect: async () => ({ id: 7 }), write: async () => {}, close: async () => {} };
  const s = createSocketFactory(plugin)('192.0.2.1', 23);
  const seen = [];
  s.on('error', (e) => seen.push('error ' + e.message)); s.on('close', () => seen.push('close'));
  await new Promise((r) => s.on('connect', r));
  s.destroy(new Error('timeout'));
  await wait(5);
  assert.deepStrictEqual(seen, ['error timeout', 'close']);
});
