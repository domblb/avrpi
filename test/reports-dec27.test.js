'use strict';
// Rapports du 26 et 27 décembre 2026.
// Play 1.5.6 (CFQC-F63A) : un nom tapé à la place de l'adresse, sept essais, et pour seule réponse « ports testés ».
// VSX-922 et VSX-923 réglés sur « Zone 2 » (SSF 04) : enceintes B et A+B demandées douze fois, l'ampli reste sur A sans
// que l'appli dise rien.
// VSX-824 (VVAP-NE63) : volume réglé pendant la lecture initiale, chaque « nnnVL » accusé « R » et perdu.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createProbes } = require('../lib/discovery-core');
const { createDevice } = require('../lib/fake-device');
const { load } = require('./_dom');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 6000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };

test('nom introuvable : le diagnostic le dit, sans parler de ports', async () => {
  for (const code of ['ENOTFOUND', 'EAI_AGAIN']) {
    const sock = () => { const s = new EventEmitter(); s.setTimeout = s.setEncoding = s.write = s.destroy = () => {}; setTimeout(() => s.emit('error', Object.assign(new Error(`getaddrinfo ${code} vsx`), { code })), 1); return s; };
    const d = await createProbes(sock).diagnose('vsx', [23, 8102], 60);
    assert.equal(d.verdict, 'name');
    assert.deepEqual(d.ports, []);
  }
  // Sur Android l'erreur n'a pas de code : le texte du greffon suffit
  const android = () => { const s = new EventEmitter(); s.setTimeout = s.setEncoding = s.write = s.destroy = () => {}; setTimeout(() => s.emit('error', new Error('ENOTFOUND vsx')), 1); return s; };
  assert.equal((await createProbes(android).diagnose('vsx', [23, 8102], 60)).verdict, 'name');
});

function speakers(params) {
  const L = load(['core.js']), problems = [];
  L.run("App.state = { model: 'VSX-922', spk: 1, params: {}, names: {} }; App.meta.params = { SPK: { label: \"Système d'enceintes\", type: 'enum', options: { 0: 'Off', 1: 'A', 2: 'B', 3: 'A+B' } } };");
  const App = L.run('App');
  App.state.params = params; App.echoWait = () => 20; App.api = async () => ({}); App.problem = (p) => problems.push(p); App.render = () => {};
  return { App, problems };
}

test('enceintes B refusées : l\'appli dit que les bornes servent à la zone 2', async () => {
  const { App, problems } = speakers({ SSF: 4 });
  App.set('SPK', 2); await wait(60);
  assert.equal(problems.length, 1);
  assert.match(problems[0].advice, /zone 2/i);
  assert.equal(problems[0].raw, 'SPK 2 → 1');
  assert.deepEqual([...App.unsupported('SPK')], [], 'le choix reste proposé : il dépend de la configuration');
});

test('enceintes B refusées avec une autre configuration, ou acceptées', async () => {
  const other = speakers({ SSF: 0 });
  other.App.set('SPK', 3); await wait(60);
  assert.equal(other.problems.length, 1);
  assert.doesNotMatch(other.problems[0].advice, /zone 2/i);
  const ok = speakers({ SSF: 0 });
  ok.App.set('SPK', 3); ok.App.state.spk = 3; await wait(60);
  assert.deepEqual(ok.problems, []);
});

test('VSX-824 : volume réglé dès le début de la lecture, pas à pas sans attendre', async () => {
  const dev = createDevice({ demo: true, profile: 'limited' }), written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 2); }
    setEncoding() {} setTimeout() {}
    write(d) { const cmd = d.trim(); written.push(cmd); const lines = dev.handle(cmd); if (lines.length) setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 2); }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 20;
  avr.connect('x', 8102);
  try {
    await until(() => avr.state.model);
    assert.ok(!avr.state.limited, 'le modèle est connu avant la fin de la détection');
    const target = avr.state.volume - 4;
    avr.send(`${String(target).padStart(3, '0')}VL`);
    await until(() => dev.state.volume === target, 3000);
    assert.ok(!written.some((c) => /^\d{3}VL$/.test(c)), 'aucune consigne absolue, que cet ampli ignore');
  } finally { avr.disconnect(); }
});

test('moteur : adresse incomplète refusée tout de suite, nom introuvable dit clairement', async () => {
  const { createEngine } = require('../lib/engine');
  let config = {}, asked = 0;
  const avr = new Avr({ createSocket: () => { const s = new EventEmitter(); s.setTimeout = s.setEncoding = s.write = s.destroy = () => {}; return s; } });
  const engine = createEngine({ avr, identifyFn: async () => { asked++; return null; }, diagnoseFn: async (host) => ({ host, verdict: 'name', port: null, ports: [] }), discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  for (const host of ['192.168.1', '192.168.1.300', '192.168.1.']) {
    const r = await engine.handle('POST', '/api/connect', { host });
    assert.equal(r.status, 400); assert.match(r.body.error, /incomplète/);
  }
  assert.equal(asked, 0, 'aucun appareil n\'est contacté');
  const r = await engine.handle('POST', '/api/connect', { host: 'vsx' });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, 'Ce nom est introuvable sur le réseau.', 'le nom tapé n\'est pas recopié');
  assert.equal(r.body.diag.verdict, 'name');
});
