'use strict';
// Diagnostic de connexion : état des ports de contrôle et conclusion, puis exposition par le moteur (/api/diagnose, /api/connect).
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const { createProbes } = require('../lib/discovery-core');
const { createEngine } = require('../lib/engine');
const { Avr } = require('../lib/avr');

// Faux réseau : `ports` associe un numéro de port à 'pioneer' (répond PWR0), 'mute' (ouvert, silencieux),
// 'refused' (fermé) ; tout autre port ne répond pas (délai dépassé).
function fakeNet(ports) {
  return (host, port) => {
    const s = new EventEmitter();
    const kind = ports[port];
    let timer = null;
    s.setEncoding = () => {}; s.destroy = () => { clearTimeout(timer); };
    s.setTimeout = (ms) => { if (!kind) timer = setTimeout(() => s.emit('timeout'), Math.min(ms, 20)); };
    s.write = (d) => { if (kind === 'pioneer' && /\?P/.test(d)) setImmediate(() => s.emit('data', 'PWR0\r\n')); };
    setImmediate(() => {
      if (kind === 'refused') s.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
      else if (kind) s.emit('connect');
    });
    return s;
  };
}
const diagnoseWith = (ports) => createProbes(fakeNet(ports)).diagnose('10.0.0.9', [23, 8102], 250);

test('diagnostic : un port qui répond comme un Pioneer', async () => {
  const d = await diagnoseWith({ 23: 'refused', 8102: 'pioneer' });
  assert.equal(d.verdict, 'ok');
  assert.equal(d.port, 8102);
  assert.deepEqual(d.ports.map((p) => [p.port, p.state, p.answers]), [[23, 'refused', false], [8102, 'open', true], [60128, 'none', false]]);
});

test('diagnostic : Pioneer récent (eISCP) reconnu au port 60128', async () => {
  const d = await diagnoseWith({ 60128: 'mute' });
  assert.equal(d.verdict, 'eiscp');
  assert.equal(d.port, 60128);
});

test('diagnostic : port ouvert mais muet (autre client connecté, carte réseau figée)', async () => {
  const d = await diagnoseWith({ 8102: 'mute' });
  assert.equal(d.verdict, 'mute');
  assert.equal(d.port, null);
});

test('diagnostic : un appareil répond mais les ports de contrôle sont fermés', async () => {
  assert.equal((await diagnoseWith({ 23: 'refused', 8102: 'refused', 60128: 'refused' })).verdict, 'refused');
});

test('diagnostic : aucun appareil à cette adresse', async () => {
  assert.equal((await diagnoseWith({})).verdict, 'unreachable');
});

test('diagnostic sur de vraies connexions : port fermé = refused, serveur muet = mute', async () => {
  const { diagnose } = require('../lib/discovery');
  const srv = net.createServer((c) => { c.on('error', () => {}); c.resume(); }).listen(0, '127.0.0.1');   // ouvert, ne répond rien
  await new Promise((r) => srv.once('listening', r));
  const open = srv.address().port;
  const tmp = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => tmp.once('listening', r));
  const closed = tmp.address().port;
  await new Promise((r) => tmp.close(r));
  try {
    const d = await diagnose('127.0.0.1', [closed, open], 300);
    assert.equal(d.ports[0].state, 'refused');
    assert.equal(d.ports[1].state, 'open');
    assert.equal(d.ports[1].answers, false);
    assert.equal(d.verdict, 'mute');
  } finally { await new Promise((r) => srv.close(r)); }
});

function engineWith({ identifyFn = async () => null, diagnoseFn } = {}) {
  let config = {};
  const avr = new Avr({ createSocket: fakeNet({}) });
  const engine = createEngine({ avr, identifyFn, diagnoseFn, discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  return { engine, avr, config: () => config };
}

test('moteur : /api/connect joint le diagnostic quand le récepteur ne répond pas', async () => {
  const { engine, config } = engineWith({ diagnoseFn: async (host) => ({ host, verdict: 'unreachable', port: null, ports: [] }) });
  const r = await engine.handle('POST', '/api/connect', { host: '10.0.0.9' });
  assert.equal(r.status, 502);
  assert.equal(r.body.diag.verdict, 'unreachable');
  assert.equal(config().host, undefined, "rien n'est mémorisé après un échec");
});

test('moteur : /api/diagnose valide l\'hôte et renvoie la conclusion', async () => {
  const { engine } = engineWith({ diagnoseFn: async (host) => ({ host, verdict: 'mute', port: null, ports: [{ port: 8102, state: 'open', answers: false }] }) });
  assert.equal((await engine.handle('POST', '/api/diagnose', { host: 'a b;rm' })).status, 400);
  assert.equal((await engine.handle('POST', '/api/diagnose', {})).status, 400);
  const r = await engine.handle('POST', '/api/diagnose', { host: '10.0.0.9' });
  assert.equal(r.status, 200);
  assert.equal(r.body.verdict, 'mute');
  assert.equal((await engineWith().engine.handle('POST', '/api/diagnose', { host: '10.0.0.9' })).status, 501);
});

test('moteur : port imposé à la connexion, port invalide refusé', async () => {
  const { engine, avr, config } = engineWith();
  assert.equal((await engine.handle('POST', '/api/connect', { host: '10.0.0.9', port: 70000 })).status, 400);
  assert.equal((await engine.handle('POST', '/api/connect', { host: '10.0.0.9', port: 'abc' })).status, 400);
  const r = await engine.handle('POST', '/api/connect', { host: '10.0.0.9', port: 8102 });
  assert.equal(r.status, 200);
  assert.equal(config().port, 8102);
  avr.disconnect();
});
