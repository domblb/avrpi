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
    const slow = ports[port]?.slow || 0, kind = slow ? 'pioneer' : ports[port];   // { slow: ms } : muet ce temps-là après la connexion
    let timer = null, since = 0;
    s.setEncoding = () => {}; s.destroy = () => { clearTimeout(timer); };
    s.setTimeout = (ms) => { if (!kind) timer = setTimeout(() => s.emit('timeout'), Math.min(ms, 20)); };
    s.write = (d) => { (s.written ||= []).push(d); if (Date.now() - since < slow) return; if ((kind === 'pioneer' || kind === 'standby') && /\?P/.test(d)) setImmediate(() => s.emit('data', kind === 'standby' ? 'PWR2\r\n' : 'PWR0\r\n')); };
    setImmediate(() => {
      if (kind === 'refused') s.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
      else if (kind) { since = Date.now(); s.emit('connect'); }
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

test('accès annexes : page d\'état HTTP lue par socket brut, ports de contrôle jamais touchés', async () => {
  const http = require('node:http');
  const srv = http.createServer((req, res) => {
    if (req.url === '/StatusHandler.asp') { res.writeHead(200, { Server: 'Pioneer-Web', 'Content-Type': 'text/html' }); return res.end('{"Z":[{"MZ":{"P":1,"V":37,"M":0,"F":2}}],"L":"0010"}'); }
    if (req.url === '/') { res.writeHead(200, { Server: 'Pioneer-Web' }); return res.end('<html><head><title>VSX-828</title></head></html>'); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const real = srv.address().port, asked = [];
  try {
    // Le port 80 de l'ampli est redirigé vers le serveur de test ; les autres ports ne répondent pas
    const probes = createProbes((host, port) => {
      asked.push(port);
      return port === 80 ? net.createConnection({ host: '127.0.0.1', port: real }) : fakeNet({})(host, port);
    });
    const page = await probes.httpGet('10.0.0.9', '/StatusHandler.asp');
    assert.equal(page.code, 200);
    assert.equal(page.server, 'Pioneer-Web');
    assert.match(page.body, /"L":"0010"/);
    assert.equal((await probes.httpGet('10.0.0.9', '/nope')).code, 404);
    asked.length = 0;
    const n = await probes.netProbe('10.0.0.9');
    assert.deepEqual(n.ports, { 80: 'open', 8080: 'none', 60128: 'none' });
    assert.match(n.http.status.body, /"MZ"/);
    assert.deepEqual(n.http.home, { code: 200, server: 'Pioneer-Web', title: 'VSX-828' });
    assert.ok(!asked.includes(23) && !asked.includes(8102), 'les ports de contrôle ne sont pas sondés');
    // Pas de serveur web : rien d'autre n'est tenté
    assert.deepEqual(await createProbes(fakeNet({ 80: 'refused' })).netProbe('10.0.0.9'), { ports: { 80: 'refused', 8080: 'none', 60128: 'none' }, http: null });
  } finally { await new Promise((r) => srv.close(r)); }
});

test('diagnostic : un ampli en veille qui répond PWR2 (VSX-827, VSX-529) est bien reconnu', async () => {
  const d = await diagnoseWith({ 8102: 'standby' });
  assert.equal(d.verdict, 'ok');
  assert.equal(d.port, 8102);
  assert.deepEqual(await createProbes(fakeNet({ 8102: 'standby' })).identify('10.0.0.9', [23, 8102], 250), { host: '10.0.0.9', port: 8102, source: 'verified', name: '10.0.0.9' });
});

test('moteur : /api/netprobe seulement une fois connecté', async () => {
  const { engine } = engineWith({});
  assert.equal((await engine.handle('POST', '/api/netprobe')).status, 409);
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

test('récepteur muet un moment après la connexion (VSX-921 qui sort de veille) : reconnu quand même, la question est reposée', async () => {
  const probes = createProbes(fakeNet({ 8102: { slow: 180 } }));
  assert.deepEqual(await probes.identify('10.0.0.9', [23, 8102], 100), { host: '10.0.0.9', port: 8102, source: 'verified', name: '10.0.0.9' });
  assert.equal((await probes.diagnose('10.0.0.9', [23, 8102], 100)).verdict, 'ok');
});

test('port ouvert qui ne répond jamais : la reconnaissance abandonne dans un délai borné', async () => {
  const t0 = Date.now();
  assert.equal(await createProbes(fakeNet({ 8102: 'mute' })).identify('10.0.0.9', [8102], 100), null);
  assert.ok(Date.now() - t0 < 700, `${Date.now() - t0} ms`);
});

test('balayage : seuls les réseaux privés sont parcourus, jamais une plage publique ni celle d\'un opérateur mobile', () => {
  const { rankPrefixes } = require('../lib/discovery-core');
  assert.deepEqual(rankPrefixes(['100.72.14', '10.0.0', '192.168.1', '82.64.12', '172.20.3', '172.40.1', '169.254.7', '192.168.1', '8.8.8']),
    ['192.168.1', '10.0.0', '172.20.3', '169.254.7']);
});
