'use strict';
// Volume et file d'attente : des appuis plus rapides que le « délai entre commandes » ne doivent ni franchir la limite
// de sécurité, ni continuer à monter le volume une fois le bouton lâché, ni rejouer le trajet d'un curseur.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createDevice } = require('../lib/fake-device');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (fn()) return; await wait(20); }
  throw new Error('timeout: condition non atteinte');
}
// Moteur réel + récepteur simulé, reliés par un faux socket : `written` reçoit chaque commande écrite à l'ampli.
async function rig({ maxVolume = 121 } = {}) {
  let echoMs = 20;
  const dev = createDevice({ demo: true, profile: 'fy11' }), written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.trim(); if (cmd) written.push(cmd);
      const lines = dev.handle(cmd);
      setTimeout(() => { if (lines.length) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, echoMs);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  let cfg = { maxVolume, commandDelay: 30 };
  const engine = createEngine({ avr, store: { getConfig: () => cfg, saveConfig: (c) => { cfg = c; }, loadPresets: () => [], savePresets() {} }, discoverFn: async () => [], identifyFn: async () => null });
  avr.connect('x', 8102);
  await until(() => avr.state.volume != null && !avr.lowQueue.length && !avr.queue.length);
  const cmd = (name, arg) => engine.handle('POST', '/api/cmd', { name, arg });
  // Volume de départ, puis délai entre commandes lent (ampli qui demande du temps)
  const start = async (volume, commandDelay) => {
    await cmd('volumeSet', volume); await until(() => avr.state.volume === volume);
    await engine.handle('POST', '/api/config', { commandDelay }); await wait(50);
  };
  const settled = async () => { await until(() => !avr.queue.length); await wait(avr.gapMs + 300); };
  return { avr, engine, cmd, start, settled, written, slowEcho: (ms) => { echoMs = ms; }, close: () => avr.disconnect() };
}

test('« + » répété plus vite que l\'ampli n\'écrit : le volume ne franchit jamais la limite de sécurité', async () => {
  const r = await rig({ maxVolume: 121 });
  try {
    await r.start(113, 200);
    let top = 0; r.avr.on('state', (s) => { top = Math.max(top, s.volume); });
    // Touche de volume du téléphone maintenue : un appui toutes les 40 ms pendant 1,6 s
    for (let i = 0; i < 40; i++) { await r.cmd('volumeUp'); await wait(40); }
    await r.settled();
    assert.ok(top <= 121, `volume monté à ${top}, limite 121`);
  } finally { r.close(); }
});

test('« + » maintenu puis lâché : le volume ne continue pas à monter (au plus un pas en attente)', async () => {
  const r = await rig({ maxVolume: 161 });
  try {
    await r.start(81, 300);
    for (let i = 0; i < 24; i++) { await r.cmd('volumeUp'); await wait(50); }
    const before = r.written.filter((c) => c === 'VU').length;
    await r.settled();
    const after = r.written.filter((c) => c === 'VU').length - before;
    assert.ok(after <= 1, `${after} pas « + » écrits après le relâchement`);
  } finally { r.close(); }
});

test('curseur de volume déplacé : seule la dernière consigne en attente part, pas tout le trajet', async () => {
  const r = await rig({ maxVolume: 161 });
  try {
    await r.start(81, 300);
    // Glissé vers le haut puis retour : une consigne toutes les 50 ms
    for (const v of [91, 97, 103, 109, 115, 121, 115, 103]) { await r.cmd('volumeSet', v); await wait(50); }
    const mark = r.written.length;
    await r.cmd('volumeSet', 91);
    await r.settled();
    const sets = r.written.slice(mark).filter((c) => /^\d{3}VL$/.test(c));
    assert.deepEqual([...new Set(sets)], ['091VL'], `consignes écrites après la dernière demande : ${sets.join(' ')}`);
    assert.equal(r.avr.state.volume, 91);
  } finally { r.close(); }
});

test('« + » tapé posément : chaque appui compte (rien n\'est écarté quand l\'ampli suit)', async () => {
  const r = await rig({ maxVolume: 161 });
  try {
    await r.start(81, 80);
    const mark = r.written.length;
    for (let i = 0; i < 4; i++) { await r.cmd('volumeUp'); await wait(250); }
    await r.settled();
    assert.equal(r.written.slice(mark).filter((c) => c === 'VU').length, 4);
  } finally { r.close(); }
});

test('ampli plus lent à répondre que le délai entre commandes : les pas écrits sans écho comptent pour la limite', async () => {
  const r = await rig({ maxVolume: 121 });
  try {
    await r.start(111, 80); r.slowEcho(250);
    let top = 0; r.avr.on('state', (s) => { top = Math.max(top, s.volume); });
    for (let i = 0; i < 40; i++) { await r.cmd('volumeUp'); await wait(40); }
    await r.settled(); await wait(400);
    assert.ok(top <= 121, `volume monté à ${top}, limite 121`);
  } finally { r.close(); }
});
