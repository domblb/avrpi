'use strict';
// Garde-fous du moteur : ce qui ne doit jamais être écrit deux fois, rejoué, ou accepté tel quel.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createDevice } = require('../lib/fake-device');
const { parseLine } = require('../lib/protocol');
const { createServer } = require('../server');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (fn()) return; await wait(20); }
  throw new Error('timeout: condition non atteinte');
}
// Moteur réel + récepteur simulé. `reply(cmd, lines)` peut remplacer la réponse du récepteur à une commande.
async function rig({ reply = (cmd, lines) => lines, sync = true } = {}) {
  const dev = createDevice({ demo: true, profile: 'fy11' }), written = [];
  let sock = null;
  class Sock extends EventEmitter {
    constructor() { super(); sock = this; setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      written.push(d);
      const cmd = d.trim(), lines = reply(cmd, cmd ? dev.handle(cmd) : []);
      setTimeout(() => { if (lines.length) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, 15);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  let cfg = { commandDelay: 30 };
  const engine = createEngine({ avr, store: { getConfig: () => cfg, saveConfig: (c) => { cfg = c; }, loadPresets: () => [], savePresets() {} }, discoverFn: async () => [], identifyFn: async () => null });
  avr.connect('x', 8102);
  if (sync) await until(() => avr.state.volume != null && !avr.lowQueue.length && !avr.queue.length);
  else await until(() => avr.status === 'connected');
  const count = (cmd) => written.filter((w) => w.trim() === cmd).length;
  return { avr, engine, written, count, sock: () => sock, close: () => avr.disconnect() };
}

test('touche de lecture ou chiffre du tuner : écrit une seule fois (ce n\'est pas une consigne à renvoyer)', async () => {
  const r = await rig();
  try {
    for (const cmd of ['13NW', '34NW', '5TP']) assert.equal((await r.engine.handle('POST', '/api/send', { cmd })).status, 200);
    await wait(3200);   // deux délais de renvoi
    assert.deepEqual({ '13NW': r.count('13NW'), '34NW': r.count('34NW'), '5TP': r.count('5TP') }, { '13NW': 1, '34NW': 1, '5TP': 1 });
  } finally { r.close(); }
});

test('consigne de valeur restée sans réponse : toujours renvoyée', async () => {
  let dropped = 0;
  const r = await rig({ reply: (cmd, lines) => (cmd === '095VL' && !dropped++ ? [] : lines) });
  try {
    await r.engine.handle('POST', '/api/cmd', { name: 'volumeSet', arg: 95 });
    await until(() => r.avr.state.volume === 95, 5000);
    assert.equal(r.count('095VL'), 2);
  } finally { r.close(); }
});

test('consigne refusée « occupé » puis remplacée par une autre : l\'ancienne n\'est pas rejouée', async () => {
  const r = await rig({ reply: (cmd, lines) => (cmd === '131VL' ? ['B00'] : lines) });
  try {
    await r.engine.handle('POST', '/api/cmd', { name: 'volumeSet', arg: 131 });
    await wait(250);
    await r.engine.handle('POST', '/api/cmd', { name: 'volumeSet', arg: 101 });
    await wait(2500);
    assert.equal(r.avr.state.volume, 101);
    assert.equal(r.count('131VL'), 1, 'la consigne abandonnée n\'est écrite qu\'une fois');
  } finally { r.close(); }
});

test('commande nommée : ni retour chariot glissé dans l\'argument, ni nom hérité de Object', async () => {
  const r = await rig();
  try {
    const before = r.written.length;
    assert.equal((await r.engine.handle('POST', '/api/cmd', { name: 'inputSet', arg: '185VL\r25' })).status, 400);
    assert.equal((await r.engine.handle('POST', '/api/cmd', { name: 'constructor', arg: ['12AB'] })).status, 400);
    assert.equal((await r.engine.handle('POST', '/api/cmd', { name: 'toString' })).status, 400);
    await wait(300);
    assert.deepEqual(r.written.slice(before).filter((w) => !w.startsWith('?')), []);
    assert.equal((await r.engine.handle('POST', '/api/cmd', { name: 'inputSet', arg: '25' })).status, 200, 'une entrée normale passe toujours');
  } finally { r.close(); }
});

test('mise en marche alors que l\'état de l\'ampli est encore inconnu : précédée du retour chariot de réveil', async () => {
  const r = await rig({ reply: () => [], sync: false });   // ampli muet (en veille)
  try {
    assert.equal(r.avr.state.power, null);
    r.avr.send('PO');
    await until(() => r.written.includes('PO\r'), 5000);
    assert.equal(r.written[r.written.indexOf('PO\r') - 1], '\r');
  } finally { r.close(); }
});

test('ligne coupée au moment de la déconnexion : elle ne se colle pas à la première de la connexion suivante', async () => {
  const r = await rig();
  try {
    r.sock().emit('data', 'VOL1');
    r.avr.disconnect();
    assert.equal(r.avr.buf, '');
  } finally { r.close(); }
});

test('modèle annoncé par l\'ampli : toujours un nom propre, quelle que soit la forme de la réponse', () => {
  const model = (line) => parseLine(line).value;
  assert.equal(model('RGD<001><VSX-921/SYXCN5>'), 'VSX-921');
  assert.equal(model('RGD<003><VSX-1021/SYXE8    >'), 'VSX-1021');
  assert.equal(model('RGD<VSX-828/SYXCN5>'), 'VSX-828');
  assert.equal(model('RGD<001><SC-9/XX>'), 'SC-9', 'nom court');
  assert.equal(model('RGD<001><SC-LX87 "x"&é/EU>'), 'SC-LX87 x');
  assert.equal(model('RGDVSX-527'), 'VSX-527');
  assert.equal(model('RGD'), null);
  assert.equal(model('RGD<001><>'), null);
});

test('eISCP : un en-tête vide ne bloque pas le découpage des messages', () => {
  const code = `const { createDeframer, frame } = require(${JSON.stringify(path.join(__dirname, '../lib/eiscp'))});
    const d = createDeframer(); d('ISCP' + '\\0'.repeat(12)); const out = d(frame('!1PWR01\\x1a\\r\\n')); process.stdout.write(JSON.stringify(out));`;
  const run = spawnSync(process.execPath, ['-e', code], { timeout: 4000, encoding: 'utf8' });
  assert.equal(run.status, 0, 'le découpage ne rend pas la main');
  assert.deepEqual(JSON.parse(run.stdout), ['PWR01']);
});

async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pioneer-guard-'));
  const { server, avr } = createServer({ presetsFile: path.join(dir, 'p.json'), configFile: path.join(dir, 'c.json') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const raw = (method, p, headers = {}, body = '') => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b })); });
    req.on('error', reject); req.setTimeout(3000, () => req.destroy(new Error('pas de réponse du serveur'))); req.end(body);
  });
  try { await fn({ raw, port }); }
  finally { avr.disconnect(); server.close(); server.closeAllConnections?.(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('serveur local : une page d\'un autre site ne peut pas piloter l\'ampli ni changer la limite de volume', async () => {
  await withServer(async ({ raw, port }) => {
    const evil = await raw('POST', '/api/config', { Origin: 'http://evil.example', 'Content-Type': 'text/plain' }, JSON.stringify({ maxVolume: 185 }));
    assert.equal(evil.status, 403);
    const state = JSON.parse((await raw('GET', '/api/state')).body);
    assert.notEqual(state.meta?.maxVolume ?? state.maxVolume, 185);
    // L'interface servie par ce même serveur (même origine) et les appels sans origine (curl, tests) passent toujours
    assert.equal((await raw('POST', '/api/config', { Origin: `http://127.0.0.1:${port}` }, JSON.stringify({ commandDelay: 90 }))).status, 200);
    assert.equal((await raw('POST', '/api/config', {}, JSON.stringify({ commandDelay: 80 }))).status, 200);
  });
});

test('serveur local : une adresse mal formée reçoit une erreur, le serveur reste debout', async () => {
  await withServer(async ({ raw }) => {
    assert.equal((await raw('GET', '//')).status, 400);
    assert.equal((await raw('GET', '/api/state')).status, 200);
  });
});

test('recherche sur le réseau : un appareil qui annonce une adresse non http ne fait pas tomber l\'appli', async () => {
  const dgram = require('node:dgram');
  const { ssdp } = require('../lib/discovery');
  const fake = dgram.createSocket('udp4');
  await new Promise((r) => fake.bind(0, '127.0.0.1', r));
  let open = true;
  fake.on('error', () => {});
  fake.on('message', (msg, rinfo) => { if (open) fake.send('HTTP/1.1 200 OK\r\nLOCATION: https://127.0.0.1:1/desc.xml\r\n\r\n', rinfo.port, rinfo.address, () => {}); });
  try {
    const found = await ssdp({ timeout: 900, target: { address: '127.0.0.1', port: fake.address().port } });
    assert.deepEqual(found, []);
  } finally { open = false; await wait(150); fake.close(); }
});

// Relevé par la contre-expertise d'Astra : la réponse coupée ne finissait jamais (ni « end », ni erreur de la requête),
// et la recherche partagée restait en attente pour toutes les demandes suivantes
test('recherche sur le réseau : une description coupée en route ne bloque pas la recherche', async () => {
  const dgram = require('node:dgram');
  const net = require('node:net');
  const { ssdp } = require('../lib/discovery');
  const web = net.createServer((s) => s.once('data', () => s.end('HTTP/1.1 200 OK\r\nContent-Length: 200\r\nConnection: close\r\n\r\n<ro')));
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const fake = dgram.createSocket('udp4');
  await new Promise((r) => fake.bind(0, '127.0.0.1', r));
  let open = true;
  fake.on('error', () => {});
  fake.on('message', (msg, rinfo) => { if (open) fake.send(`HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:${web.address().port}/desc.xml\r\n\r\n`, rinfo.port, rinfo.address, () => {}); });
  try {
    const done = ssdp({ timeout: 300, target: { address: '127.0.0.1', port: fake.address().port } });
    const r = await Promise.race([done, wait(4500).then(() => 'en attente')]);
    assert.deepEqual(r, []);
  } finally { open = false; await wait(150); fake.close(); web.close(); }
});
