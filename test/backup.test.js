'use strict';
// Sauvegarde / restauration : import des presets par le moteur, données filtrées (aucune commande arbitraire).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createEngine } = require('../lib/engine');
const { sanitizeData } = require('../lib/presets-core');
const { newState } = require('../lib/protocol');

function engineWith(list = []) {
  const avr = Object.assign(new EventEmitter(), { state: newState(), status: 'connected', send() {} });
  let presets = list, config = {};
  const store = { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => presets, savePresets: (l) => { presets = l; } };
  return { engine: createEngine({ avr, store, discoverFn: async () => [], identifyFn: async () => null }), presets: () => presets };
}

test('sanitizeData : garde un preset capturé, refuse les champs piégés', () => {
  const good = { input: '19', mode: '0101', spk: 1, params: { ATH: 2 }, levels: [50, 50], tone: true, bass: 0, volume: 121, z2: { power: true, input: '04', volume: 40 }, tunerPreset: 'A05' };
  assert.deepEqual(sanitizeData(good), good);
  assert.equal(sanitizeData({ input: '19\r999VL' }), null);
  assert.equal(sanitizeData({ mode: '01PF' }), null);
  assert.equal(sanitizeData({ params: { XYZ: 1 } }), null);
  assert.equal(sanitizeData({ inconnu: 1 }), null);
});

test('import : remplace les presets de même nom, ajoute les autres', async () => {
  const { engine, presets } = engineWith([{ id: 'a1', name: 'Film', data: { input: '01' } }]);
  const r = await engine.handle('POST', '/api/presets/import', { presets: [{ name: 'Film', data: { input: '19' } }, { name: 'Nuit', data: { volume: 80 } }] });
  assert.equal(r.status, 200);
  assert.equal(presets().length, 2);
  assert.deepEqual(presets()[0], { id: 'a1', name: 'Film', data: { input: '19' } });
  assert.equal(presets()[1].name, 'Nuit');
});

test('import : une sauvegarde mal formée est refusée en entier', async () => {
  const { engine, presets } = engineWith([]);
  const r = await engine.handle('POST', '/api/presets/import', { presets: [{ name: 'Ok', data: {} }, { name: 'Piège', data: { input: '19\rPF' } }] });
  assert.equal(r.status, 400);
  assert.equal(presets().length, 0);
});

test('preset créé depuis des données (ambiance copiée, courbe) : filtré comme un import', async () => {
  const { engine, presets } = engineWith();
  const ok = await engine.handle('POST', '/api/presets', { name: 'Film de nuit', data: { params: { ATL: 3, ATM: 2 } } });
  assert.equal(ok.status, 200);
  assert.deepEqual(presets()[0].data, { params: { ATL: 3, ATM: 2 } });
  for (const data of [{ params: { XYZ: 1 } }, { input: '19\r999VL' }, { inconnu: 1 }, {}]) {
    const bad = await engine.handle('POST', '/api/presets', { name: 'Piège', data });
    assert.equal(bad.status, 400, JSON.stringify(data));
  }
  assert.equal(presets().length, 1);
});

// Un preset vient parfois d'un fichier (sauvegarde restaurée, preset partagé) : il ne doit pouvoir régler que le son.
const { buildCommands } = require('../lib/presets-core');
function engineSending() {
  const sent = [];
  const avr = Object.assign(new EventEmitter(), { state: newState(), status: 'connected', send(c) { sent.push(c); } });
  let presets = [], config = {};
  const store = { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => presets, savePresets: (l) => { presets = l; } };
  return { engine: createEngine({ avr, store, discoverFn: async () => [], identifyFn: async () => null }), sent, avr, presets: () => presets };
}

test('preset importé : verrous, réglages d\'installation et réglages en lecture seule sont écartés, le reste est gardé', () => {
  const d = sanitizeData({ input: '19', params: { PKL: 2, RML: 1, SSF: 3, SSU: 1, STX: 1, ATH: 2 } });
  assert.deepEqual(d, { input: '19', params: { ATH: 2 } });
  assert.equal(sanitizeData({ params: { ATH: 999 } }), null, 'valeur plus large que le format du réglage : mal formé');
});

test('preset appliqué : un réglage hors son déjà enregistré n\'est pas envoyé', () => {
  const cmds = buildCommands({ params: { PKL: 2, RML: 1, SSF: 3, ATH: 2 } });
  assert.deepEqual(cmds, ['2ATH']);
});

test('preset appliqué : niveaux bornés à ±12 dB et toujours sur deux chiffres (un « 100 » décalait tous les canaux suivants)', () => {
  const [ilv] = buildCommands({ levels: [50, 100, 50, 10, 50, 50, 50] });
  assert.equal(ilv, '50745026505050ILV');
  // Une valeur hors plage que l'ampli a lui-même donnée (canal absent) repart telle quelle
  const [same] = buildCommands({ levels: [50, 0, 50, 50, 50, 50, 50] }, { currentLevels: [50, 0, 50, 50, 50, 50, 50] });
  assert.equal(same, '50005050505050ILV');
});

test('preset appliqué : égaliseur borné à ±6 dB, la première valeur (mode) gardée', () => {
  const [atb] = buildCommands({ eq: [0, 99, 50, 10, 50, 50, 50, 50, 50, 50, 50] });
  assert.equal(atb, '0062503850505050505050ATB');
});

test('niveaux et égaliseur envoyés par l\'appli : mêmes bornes, deux chiffres par valeur', async () => {
  const { engine, sent, avr } = engineSending();
  avr.state.levels = Array(17).fill(50); avr.state.levelsMode = 'ILV'; avr.state.eq = Array(11).fill(50);   // valeurs déjà lues
  const lv = Array(17).fill(50); lv[1] = 100; lv[3] = 5;
  assert.equal((await engine.handle('POST', '/api/levels', { values: lv })).status, 200);
  assert.equal(sent.pop(), '5074502650505050505050505050505050ILV');
  const eq = Array(11).fill(50); eq[0] = 0; eq[1] = 100; eq[2] = 0;
  assert.equal((await engine.handle('POST', '/api/eq', { values: eq })).status, 200);
  assert.equal(sent.pop(), '0062385050505050505050ATB');
});

// Écoute isolée (bouton maintenu) : les autres enceintes sont à -12 dB tant qu'il est tenu. Si l'appli s'arrête à ce
// moment-là, les niveaux d'origine doivent revenir à la connexion suivante au même ampli.
function soloRig(shared, host = '10.0.0.5') {
  const sent = [];
  const avr = Object.assign(new EventEmitter(), {
    state: { ...newState(), power: true, levelsMode: 'ILV' }, status: 'connected', host,
    live: { mac: host === '10.0.0.5' ? '020000000001' : '020000000002', model: 'VSX-921', block: ORIGINAL.length, settled: true }, send(c) { sent.push(c); },
  });
  const store = { getConfig: () => shared.config, saveConfig: (c) => { shared.config = c; }, loadPresets: () => [], savePresets() {} };
  return { engine: createEngine({ avr, store, discoverFn: async () => [], identifyFn: async () => null }), sent, avr };
}
const ORIGINAL = [54, 50, 52, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50];
const ilv = (v) => v.map((x) => String(x).padStart(2, '0')).join('') + 'ILV';
// La sauvegarde gardée n'est effacée qu'une fois les niveaux d'origine relus sur l'ampli (une écriture partie peut être
// refusée « B00 » après coup) : ici l'ampli les redit, puis le moteur le constate
const reread = (r) => new Promise((done) => {
  r.avr.state.levels = [...ORIGINAL]; r.avr.live.levelsAt = Date.now() + 1;
  setTimeout(done, 150);
});

test('écoute isolée : appli arrêtée pendant l\'isolement, les niveaux d\'origine reviennent à la connexion suivante, une seule fois', async () => {
  const shared = { config: {} };
  const a = soloRig(shared);
  a.avr.state.levels = [...ORIGINAL];
  assert.equal((await a.engine.handle('POST', '/api/solo', { index: 2 })).status, 200);
  const isolated = ORIGINAL.map((v, i) => (i === 2 ? 52 : 26));
  assert.equal(a.sent.at(-1), ilv(isolated));
  // Nouveau lancement, même stockage : l'ampli annonce ses niveaux, encore isolés
  const b = soloRig(shared);
  b.avr.state.levels = [...isolated];
  b.avr.emit('state', b.avr.state);
  assert.equal(b.sent.at(-1), ilv(ORIGINAL));
  const n = b.sent.length;
  b.avr.emit('state', b.avr.state);
  assert.equal(b.sent.length, n, 'une seule fois');
  assert.ok(shared.config.soloBackup, 'gardée tant que les niveaux ne sont pas relus');
  await reread(b);
  b.avr.emit('state', b.avr.state);
  assert.equal(b.sent.length, n, 'toujours une seule fois, une fois la sauvegarde effacée');
  // Et plus rien à remettre au lancement d'après
  const c = soloRig(shared);
  c.avr.state.levels = [...ORIGINAL];
  c.avr.emit('state', c.avr.state);
  assert.equal(c.sent.length, 0);
});

test('écoute isolée : relâchement normal, rien n\'est gardé pour plus tard', async () => {
  const shared = { config: { maxVolume: 121 } };
  const a = soloRig(shared);
  a.avr.state.levels = [...ORIGINAL];
  await a.engine.handle('POST', '/api/solo', { index: 0 });
  await a.engine.handle('POST', '/api/solo', { restore: true });
  assert.equal(a.sent.at(-1), ilv(ORIGINAL));
  await reread(a);
  const b = soloRig(shared);
  b.avr.state.levels = [...ORIGINAL];
  b.avr.emit('state', b.avr.state);
  assert.equal(b.sent.length, 0);
  assert.equal(shared.config.maxVolume, 121, 'les autres réglages ne sont pas touchés');
});

test('écoute isolée : les niveaux gardés ne sont jamais envoyés à un autre ampli', async () => {
  const shared = { config: {} };
  const a = soloRig(shared, '10.0.0.5');
  a.avr.state.levels = [...ORIGINAL];
  await a.engine.handle('POST', '/api/solo', { index: 2 });
  const other = soloRig(shared, '10.0.0.9');
  other.avr.state.levels = Array(17).fill(50);
  other.avr.emit('state', other.avr.state);
  assert.equal(other.sent.length, 0);
  const back = soloRig(shared, '10.0.0.5');
  back.avr.state.levels = ORIGINAL.map((v, i) => (i === 2 ? 52 : 26));
  back.avr.emit('state', back.avr.state);
  assert.equal(back.sent.at(-1), ilv(ORIGINAL), 'le bon ampli retrouve ses niveaux');
});
