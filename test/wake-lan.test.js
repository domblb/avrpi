'use strict';
// Retour du 27 décembre (VSX-921) : la recherche ne pouvait pas être arrêtée et continuait après la connexion ; l'ampli
// éteint ne pouvait pas être allumé depuis l'écran de connexion.
const test = require('node:test');
const assert = require('node:assert');
const dgram = require('node:dgram');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { magicPacket, stopSignal, discoverWith, createProbes, deviceFromXml, macFromXml } = require('../lib/discovery-core');
const { wol } = require('../lib/discovery');
const { createEngine } = require('../lib/engine');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const MAC = '00E036AA0001';

// Ampli simulé : ce que le moteur lui demande est noté
function rig(extra = {}) {
  const avr = new EventEmitter();
  Object.assign(avr, { state: { z2: {}, z3: {}, params: {}, video: {} }, status: 'disconnected', host: null, wanted: false, sent: [], woken: 0, lowQueue: [], queue: [],
    send(c) { this.sent.push(c); }, wake() { this.woken++; }, capVolume() {}, askedTarget() { return null; }, pendingSteps: () => ({ flying: 0 }),
    connect(host, port) { this.host = host; this.port = port; this.wanted = true; this.go('connecting'); },
    disconnect() { this.wanted = false; this.go('disconnected', { retry: false }); },
    go(status, more) { this.status = status; this.emit('status', { status, host: this.host, retry: this.wanted, ...more }); } });
  let config = { host: 'amp', port: 23 };
  const store = { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} };
  const engine = createEngine({ avr, store, discoverFn: async () => ({ found: [] }), identifyFn: async () => null, ...extra });
  return { avr, engine, config: () => config, setConfig: (c) => { config = c; }, post: (p, b) => engine.handle('POST', p, b || {}) };
}

test('paquet « Wake-on-LAN » : six FF puis seize fois la MAC ; une MAC invalide ne donne rien', () => {
  const p = magicPacket('00:E0:36:AA:00:01');
  assert.equal(p.length, 102);
  assert.deepEqual([...p.slice(0, 12)], [255, 255, 255, 255, 255, 255, 0, 0xe0, 0x36, 0xaa, 0, 1]);
  assert.deepEqual([...p.slice(96)], [0, 0xe0, 0x36, 0xaa, 0, 1]);
  for (const bad of [null, '', '1234', '000000000000', 'FFFFFFFFFFFF']) assert.equal(magicPacket(bad), null);
});

test('serveur : le paquet part en UDP', async () => {
  const sock = dgram.createSocket('udp4'), got = [];
  sock.on('message', (m) => got.push(m));
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  assert.equal(await wol(MAC, { targets: [['127.0.0.1', sock.address().port]], every: 20 }), true);
  await wait(30); sock.close();
  assert.ok(got.length >= 1);
  assert.deepEqual([...got[0]], [...magicPacket(MAC)]);
  assert.equal(await wol('rien'), false);
});

test('page de description : la MAC est gardée sur la fiche, invisible dans le JSON', () => {
  const d = deviceFromXml('h', `<manufacturer>PIONEER CORPORATION</manufacturer><modelName>VSX-921</modelName><UDN>uuid:5F9EC1B3-ED59-79BB-4530-${MAC}</UDN>`);
  assert.equal(d.ecnId, MAC);
  assert.ok(!JSON.stringify(d).includes(MAC));
  assert.equal(deviceFromXml('h', '<manufacturer>PIONEER CORPORATION</manufacturer><modelName>VSX-921</modelName>').ecnId, undefined);
});

// Vu sur un vrai VSX-921 le 28 décembre : sa page annonce une MAC faite de zéros. Prise pour la sienne, elle partait dans
// le paquet d'allumage et deux amplis de ce modèle auraient eu la même identité.
test('MAC faite de zéros : ignorée, sur la page de description comme dans la configuration déjà enregistrée', async () => {
  const page = (udn, more = '') => macFromXml(`<UDN>uuid:5F9EC1B3-ED59-79BB-4530-${udn}</UDN>${more}`);
  assert.equal(page('000000000000'), null);
  assert.equal(page('FFFFFFFFFFFF'), null);
  assert.equal(page('000000000000', '<macAddress>00:E0:36:AA:00:01</macAddress>'), MAC);
  assert.equal(page(MAC), MAC);
  const macs = [], r = rig({ wolFn: async (m) => { macs.push(m); return true; } });
  r.setConfig({ host: 'amp', port: 23, mac: '000000000000' });
  r.avr.connect('amp', 23);
  assert.equal((await r.post('/api/wake')).body.wol, false);
  assert.deepEqual(macs, []);
});

test('allumer un ampli injoignable : paquet envoyé, puis « allumer » dès qu\'il répond en veille, une seule fois', async () => {
  const macs = [];
  const r = rig({ wolFn: async (m) => { macs.push(m); return true; } });
  r.setConfig({ host: 'amp', port: 23, mac: MAC });
  r.avr.connect('amp', 23); r.avr.go('disconnected', { error: 'EHOSTUNREACH' });
  const a = await r.post('/api/wake');
  assert.deepEqual([a.status, a.body.wol, macs], [200, true, [MAC]]);
  assert.equal(r.avr.woken, 1, 'nouvelle tentative tout de suite');
  assert.deepEqual(r.avr.sent, []);
  r.avr.go('connected'); r.avr.emit('line', 'PWR1'); r.avr.emit('line', 'PWR1');
  assert.deepEqual(r.avr.sent, ['PO']);
});

test('allumer : ampli déjà allumé, autre ampli choisi ou attente arrêtée, rien n\'est envoyé', async () => {
  const start = async () => { const r = rig(); r.avr.connect('amp', 23); r.avr.go('disconnected', { error: 'x' }); assert.equal((await r.post('/api/wake')).body.wol, false, 'MAC inconnue'); return r; };
  let r = await start();
  r.avr.go('connected'); r.avr.emit('line', 'PWR0'); r.avr.emit('line', 'PWR1');
  assert.deepEqual(r.avr.sent, [], 'allumé : une veille demandée ensuite est respectée');
  r = await start();
  await r.post('/api/connect', { host: 'other', port: 23 });
  r.avr.go('connected'); r.avr.emit('line', 'PWR1');
  assert.deepEqual(r.avr.sent, []);
  r = await start();
  await r.post('/api/stop');
  assert.equal(r.avr.wanted, false);
  assert.equal(r.config().host, 'amp', 'l\'ampli reste mémorisé');
  r.avr.go('connected'); r.avr.emit('line', 'PWR1');
  assert.deepEqual(r.avr.sent, []);
  assert.equal((await r.post('/api/wake')).status, 409);
});

// Balayage de 254 adresses dont aucune ne répond avant longtemps
const slowNet = () => { let opened = 0; const probes = createProbes(() => { opened++; const s = new EventEmitter(); s.setTimeout = (ms) => { setTimeout(() => s.emit('timeout'), ms).unref(); }; s.destroy = () => {}; return s; }); return { probes, opened: () => opened }; };

test('recherche arrêtée : rendue aussitôt, plus aucune adresse sondée, les récepteurs déjà trouvés restent', async () => {
  const net = slowNet(), stop = stopSignal(), said = [];
  const start = Date.now();
  const run = discoverWith({ ssdp: async () => [{ host: 'a', port: null, source: 'ssdp', name: 'A' }], networks: async () => ['10.0.0'], stop,
    scan: (o) => net.probes.scan(o), scanOpts: { concurrency: 8, timeout: 300, retryTimeout: 600 }, onProgress: (p) => said.push(p) });
  await wait(50); stop.stop();
  const r = await run;
  assert.ok(Date.now() - start < 250, `${Date.now() - start} ms`);
  assert.deepEqual([r.stopped, r.found.map((d) => d.host)], [true, ['a']]);
  const n = net.opened(), m = said.length;
  await wait(400);
  assert.equal(net.opened(), n); assert.equal(said.length, m, 'plus rien d\'annoncé');
});

test('moteur : la recherche s\'arrête sur demande et dès que l\'ampli est rejoint ; une nouvelle demande en lance une autre', async () => {
  const stops = [];
  const r = rig({ discoverFn: async ({ stop }) => { stops.push(stop); await stop.promise; return { found: [], stopped: true }; } });
  let p = r.post('/api/discover'); await wait(5);
  const second = (await r.post('/api/discover/stop'), r.post('/api/discover'));
  assert.equal((await p).body.stopped, true);
  await wait(5);
  assert.deepEqual(stops.map((s) => s.stopped), [true, false]);
  r.avr.connect('amp', 23); r.avr.go('connected');
  assert.equal((await second).body.stopped, true);
  assert.equal((await r.post('/api/discover/stop')).status, 200, 'sans recherche en cours : sans effet');
});

test('ampli à une nouvelle adresse qui ne redit pas sa MAC : reconnu s\'il est le seul de son modèle', async () => {
  const run = async (ids) => {
    const r = rig({ discoverFn: async () => ({ found: Object.keys(ids).map((host) => ({ host, port: 23, source: 'verified' })) }), idFn: async (h) => ids[h] });
    r.setConfig({ host: 'old', port: 23, mac: MAC, model: 'VSX-921' });
    r.avr.connect('old', 23); r.avr.go('disconnected', { error: 'EHOSTUNREACH' });
    await wait(20);
    return r.config().host;
  };
  assert.equal(await run({ new: { mac: null, model: 'VSX-921' } }), 'new');
  assert.equal(await run({ new: { mac: '00E036BB0002', model: 'VSX-921' } }), 'old', 'autre MAC : autre ampli');
  assert.equal(await run({ a: { mac: null, model: 'VSX-921' }, b: { mac: null, model: 'VSX-921' } }), 'old', 'deux candidats : pas de choix');
});

test('greffon Android et serveur : même commande « wol »', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(src('mobile/native/entry.js'), /plugin\.wol\(\{ mac \}\)/);
  assert.match(src('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java'), /@PluginMethod\s+public void wol\(PluginCall call\)/);
});
