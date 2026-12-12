'use strict';
// Rapports du 11 décembre 2026 : balance dirigée sans effet (VSX-923) et graves/aigus de zone 2 refusés (SC-LX87).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { parseLine, applyEvent, newState, CMD } = require('../lib/protocol');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function offline() {
  const avr = new Avr({ createSocket: () => { throw new Error('pas de réseau'); } });
  const sent = [];
  avr.send = (q) => { sent.push(q); };
  avr.status = 'connected'; avr.host = 'x';
  let config = { host: 'x', port: 23 };
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  return { avr, engine, sent };
}

test('niveaux pas encore lus : rien n\'est écrit (un bloc par défaut écraserait les vrais niveaux), réponse claire', async () => {
  const { avr, engine, sent } = offline();
  avr.state.levels = null;
  for (const n of [17, 18]) {
    const r = await engine.handle('POST', '/api/levels', { values: Array(n).fill(50) });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /encore en cours de lecture/);
  }
  assert.deepEqual(sent, []);
  avr.state.eq = null;
  assert.equal((await engine.handle('POST', '/api/eq', { values: Array(11).fill(50) })).status, 409);
});

test('niveaux pas encore lus : la lecture est demandée tout de suite, une seule fois, la file de fond reste telle quelle', async () => {
  const { avr, engine, sent } = offline();
  avr.state.levels = null; avr.lowQueue = ['?L__CLV', '?RGD'];   // la file de fond n'est pas retouchée
  const r = await engine.handle('POST', '/api/levels/read', {});
  assert.deepEqual([r.status, r.body.known], [200, false]);
  assert.ok(sent.includes('?ILV') && sent.includes('?L__CLV') && sent.includes('?SW_CLV'));
  assert.deepEqual(avr.lowQueue, ['?L__CLV', '?RGD']);
  // Appuis répétés : rien n'est reposé avant 5 s
  sent.length = 0;
  await engine.handle('POST', '/api/levels/read', {});
  assert.deepEqual(sent, []);
  avr.state.levels = Array(18).fill(50); sent.length = 0;
  await engine.handle('POST', '/api/levels/read', {});
  assert.deepEqual(sent, []);
});

test('niveaux CLV connus (18 canaux) : la balance dirigée passe', async () => {
  const { avr, engine, sent } = offline();
  avr.state.levels = Array(18).fill(50); avr.state.levelsMode = 'CLV';
  const v = Array(18).fill(50); v[0] = 56;
  const r = await engine.handle('POST', '/api/levels', { values: v });
  assert.equal(r.status, 200);
  assert.ok(sent.includes('L__56CLV'), sent.join(' '));
});

test('zone 2 : échelle FY13 (40..60, 50 = 0 dB) reconnue à la réponse, et l\'ancienne (00..12 inversée) gardée', () => {
  const s = newState();
  applyEvent(s, parseLine('ZGB60')); applyEvent(s, parseLine('ZGC52'));
  assert.deepEqual([s.z2.bass, s.z2.treble, s.z2.toneScale], [10, 2, 'fy13']);
  const o = newState();
  applyEvent(o, parseLine('ZGB00')); applyEvent(o, parseLine('ZGC08'));
  assert.deepEqual([o.z2.bass, o.z2.treble, o.z2.toneScale], [6, -2, 'old']);
  // Échelle inconnue (rien de lu encore) : celle que Pioneer documente, pas l'ancienne
  assert.deepEqual([CMD.z2BassSet(3, 'fy13'), CMD.z2TrebleSet(-10, 'fy13'), CMD.z2BassSet(3, 'old'), CMD.z2BassSet(-6)], ['53ZGB', '40ZGC', '03ZGB', '44ZGB']);
});

test('zone 2 : la commande suit l\'échelle de l\'ampli et ses limites', async () => {
  const { avr, engine, sent } = offline();
  avr.state.z2.toneScale = 'fy13';
  assert.equal((await engine.handle('POST', '/api/cmd', { name: 'z2BassSet', arg: 10 })).status, 200);
  assert.equal((await engine.handle('POST', '/api/cmd', { name: 'z2BassSet', arg: 11 })).status, 400);
  avr.state.z2.toneScale = 'old';
  assert.equal((await engine.handle('POST', '/api/cmd', { name: 'z2TrebleSet', arg: -6 })).status, 200);
  assert.equal((await engine.handle('POST', '/api/cmd', { name: 'z2TrebleSet', arg: 7 })).status, 400);
  assert.deepEqual(sent, ['60ZGB', '?ZGB', '12ZGC', '?ZGC']);
});

test('écran : pas de niveaux par défaut envoyés ; message et lecture quand ils manquent ; curseurs de zone 2 à ±10 en FY13', () => {
  assert.doesNotMatch(src('public/emphasis.js'), /Array\(17\)/);
  assert.match(src('public/emphasis.js'), /if \(!App\.levelsReady\(\)\) return/);
  const spk = src('public/view-speakers.js');
  assert.equal((spk.match(/App\.levelsReady\(\)/g) || []).length, 3);
  assert.doesNotMatch(spk, /App\.state\.levels \|\| flatLevels\(\)/);
  assert.match(src('public/core.js'), /levelsReady\(\) \{[^]*?'\/api\/levels\/read'/);
  assert.match(src('public/view-home.js'), /s\.z2\.toneScale === 'old' \? 6 : 10/);
});

/* --- Liaison morte sans être fermée pendant la lecture (Wi-Fi qui décroche) : cause de fond du rapport VSX-923 --- */
const { EventEmitter } = require('node:events');
const { createDevice } = require('../lib/fake-device');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };
function deadRig(t, profile = 'modern') {
  const dev = createDevice({ demo: true, profile });
  dev.state.power = true;
  const net = { dead: false }, written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => { net.dead = false; this.emit('connect'); }, 5); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) { const cmd = d.trim(); written.push(cmd); if (net.dead) return; const lines = dev.handle(cmd); setTimeout(() => { if (!net.dead) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, 2); }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.helloMs = 30; avr.followMs = 60; avr.lostMs = 40; avr.probeMs = 150; avr.silentMs = 120; avr.retryMs = 20;
  t.after(() => avr.disconnect());
  return { avr, net, asked: () => written.filter((c) => c.startsWith('?')).length };
}
const settled = (avr) => until(() => avr.status === 'connected' && !avr.lowQueue.length && !avr.timer && !avr.refreshing);
const known = (s) => JSON.stringify({ levels: s.levels?.length ?? null, params: Object.keys(s.params || {}).sort(), names: Object.keys(s.names || {}).sort(), model: s.model, eq: !!s.eq });

test('liaison morte pendant la lecture : tout ce qui est parti dans le vide est reposé, rien ne manque à la fin', async (t) => {
  const ref = deadRig(t); ref.avr.connect('x', 23); await settled(ref.avr);
  const total = ref.asked(), full = known(ref.avr.state);
  assert.equal(ref.avr.readDone, true);
  for (const at of [40, 90, 150, 200]) {
    const r = deadRig(t);
    r.avr.connect('x', 23);
    await until(() => r.asked() >= at);
    r.net.dead = true;
    await until(() => r.avr.status !== 'connected', 5000);
    await settled(r.avr);
    assert.equal(known(r.avr.state), full, `liaison morte après ${at} questions`);
    assert.equal(r.avr.readDone, true);
    assert.ok(r.asked() < total + 120, `pas de relecture complète : ${r.asked()} questions pour ${total}`);
  }
});

test('liaison morte sur les dernières questions : la lecture n\'est ni tenue pour faite ni gardée avant d\'être vraiment finie', async (t) => {
  const ref = deadRig(t); ref.avr.connect('x', 23); await settled(ref.avr);
  const total = ref.asked(), full = known(ref.avr.state);
  const r = deadRig(t);
  let reads = 0, deadReads = 0;
  r.avr.on('read', () => { reads++; if (r.net.dead) deadReads++; });
  r.avr.connect('x', 23);
  await until(() => r.asked() >= total - 6);
  r.net.dead = true;
  await until(() => r.avr.status !== 'connected', 5000);
  assert.equal(r.avr.readDone, false, 'pas « lue » tant que la liaison ne répond plus');
  assert.equal(deadReads, 0);
  await settled(r.avr);
  assert.deepEqual([r.avr.readDone, reads >= 1, known(r.avr.state) === full], [true, true, true]);
});

test('lecture gardée : celle d\'une autre version de l\'appli, ou sans modèle, n\'est pas reprise', async () => {
  const { avr, engine } = offline();
  const state = { ...newState(), model: 'VSX-923', power: true };
  let config = { host: 'x', port: 23, cache: { host: 'x', model: 'VSX-923', at: Date.now(), state } };   // gardée par la 1.5.3 : pas de version
  const e2 = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  assert.equal(avr.cacheFor('x'), null);
  avr.host = 'x';
  avr.emit('read', { ...newState(), power: true });           // lecture finie sans modèle : pas gardée
  assert.equal(config.cache.v, undefined);
  avr.emit('read', state);
  assert.equal(config.cache.v, 2);
  assert.equal(avr.cacheFor('x').model, 'VSX-923');
  void engine; void e2;
});
