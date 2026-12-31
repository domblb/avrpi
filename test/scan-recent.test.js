'use strict';
// Récepteurs récents (eISCP) : rapport d'un appareil trouvé par son annonce réseau, port 60128 ouvert et muet, dont le
// modèle restait inconnu. Le modèle annoncé entre au rapport, un port eISCP muet est attendu comme un port classique, et
// l'échec cite les ports vraiment testés.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createProbes, deviceFromXml } = require('../lib/discovery-core');
const { createEngine } = require('../lib/engine');
const { frame } = require('../lib/eiscp');
const { Avr } = require('../lib/avr');
const Diag = require('../public/journal');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const XML = '<root><device><friendlyName>Salon de Camille</friendlyName><manufacturer>Onkyo &amp; Pioneer Corporation</manufacturer><modelName>VSX-LX302</modelName></device></root>';

function engineWith({ ports, answers = [], port = null }) {
  let config = {};
  const waited = [], calls = [];
  const avr = new Avr({ createSocket: () => new EventEmitter() });
  avr.connect = (...a) => calls.push(a.slice(0, 3));
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [],
    diagnoseFn: async (host) => ({ host, verdict: 'eiscp', port, eiscpVerified: false, ports }),
    wakeFn: async (h, p) => { waited.push(p); return answers.includes(p); },
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  return { post: (b) => engine.handle('POST', '/api/connect', b), waited, calls, config: () => config };
}
const shut = (port) => ({ port, state: 'refused', answers: false });
const mute = (port) => ({ port, state: 'open', answers: false, silent: true });

test('annonce réseau : la marque et le modèle sont gardés', () => {
  const d = deviceFromXml('192.0.2.9', XML);
  assert.equal(d.model, 'VSX-LX302');
  assert.match(d.brand, /Onkyo/);
});

test('rapport : modèle annoncé, test des ports et liste trouvée, sans adresse, nom ni MAC', () => {
  const d = { ...deviceFromXml('192.0.2.9', XML), mac: '0009B0123456' };
  const r = Diag.buildReport({ host: '192.0.2.9', discovery: {
    target: d, found: [d, { host: '192.0.2.10', name: '192.0.2.10', port: 60128, eiscp: true, source: 'silent' }],
    test: { host: '192.0.2.9', verdict: 'eiscp', eiscpVerified: false, port: 60128, ports: [shut(23), shut(8102), mute(60128)] } } });
  assert.equal(r.discovery.target.model, 'VSX-LX302');
  assert.match(r.discovery.target.brand, /^Onkyo/);
  assert.equal(r.discovery.target.source, 'ssdp');
  assert.deepEqual(r.discovery.found[1], { source: 'silent', brand: null, model: null, port: 60128, eiscp: true });
  assert.equal(r.discovery.test.verdict, 'eiscp');
  assert.equal(r.discovery.test.eiscpVerified, false);
  assert.deepEqual(r.discovery.test.ports[2], { port: 60128, state: 'open', answers: false, silent: true });
  const json = JSON.stringify(r);
  for (const secret of ['Camille', '192.0.2.9', '192.0.2.10', '0009B0123456', '123456']) assert.ok(!json.includes(secret), secret);
});

test('rapport : une fiche mal formée ne passe pas, et sans recherche le champ est vide', () => {
  assert.equal(Diag.buildReport({}).discovery, null);
  const r = Diag.buildReport({ discovery: { target: { model: 'X 192.0.2.7 00:09:B0:12:34:56', brand: 5, source: '<b>' }, found: 'x', test: { verdict: '<i>', ports: [{ port: 'a', state: 'zz' }, null] } } });
  const json = JSON.stringify(r.discovery);
  assert.ok(!/192\.0\.2\.7|12:?34:?56|<|zz/.test(json), json);
});

test('annonces retenues : une par adresse, un port muet sans modèle n\'efface pas le modèle connu', () => {
  let list = Diag.noteFound([], deviceFromXml('192.0.2.9', XML));
  list = Diag.noteFound(list, { host: '192.0.2.9', port: 60128, eiscp: true, source: 'silent', name: '192.0.2.9' });
  assert.equal(list.length, 1);
  assert.equal(list[0].model, 'VSX-LX302');
  assert.ok(!JSON.stringify(list).includes('Camille'), 'le nom donné par l\'utilisateur n\'est pas gardé');
  for (let i = 0; i < 30; i++) list = Diag.noteFound(list, { host: `198.51.100.${i}`, model: 'VSX-1', source: 'ecn' });
  assert.ok(list.length <= 10);
});

test('port eISCP 60128 ouvert et muet : attendu, puis connexion en eISCP', async () => {
  const e = engineWith({ ports: [shut(23), shut(8102), mute(60128)], port: 60128, answers: [60128] });
  assert.equal((await e.post({ host: '192.0.2.9' })).status, 200);
  assert.deepEqual(e.waited, [60128]);
  assert.deepEqual(e.calls, [['192.0.2.9', 60128, 'eiscp']]);
  assert.equal(e.config().proto, 'eiscp');
});

test('port classique et port eISCP muets : les deux sont essayés, le classique d\'abord', async () => {
  const e = engineWith({ ports: [mute(23), mute(8102), mute(60128)], port: 60128, answers: [60128] });
  assert.equal((await e.post({ host: '192.0.2.9' })).status, 200);
  assert.deepEqual(e.waited, [23, 60128]);
  assert.deepEqual(e.calls, [['192.0.2.9', 60128, 'eiscp']]);
});

test('échec : le message cite les ports testés, eISCP compris', async () => {
  const e = engineWith({ ports: [shut(23), shut(8102), mute(60128)], port: 60128 });
  const r = await e.post({ host: '192.0.2.9' });
  assert.equal(r.status, 502);
  assert.equal(r.body.error, '192.0.2.9 ne répond pas comme un récepteur (ports 23, 8102, 60128 testés)');
  assert.deepEqual(e.calls, []);
});

test('attente eISCP : une connexion tenue ouverte jusqu\'à la première réponse, abandon borné', async () => {
  const net = (delay) => { const conns = []; return { conns, open: () => {
    const s = new EventEmitter(); let at = 0, dead = false; conns.push(s);
    s.setEncoding = s.setTimeout = () => {}; s.destroy = () => { dead = true; };
    s.write = (d) => { at ||= Date.now(); if (delay && /PWRQSTN/.test(d) && Date.now() - at >= delay) setImmediate(() => { if (!dead) s.emit('data', frame('!1PWR00\x1a\r\n')); }); };
    setImmediate(() => s.emit('connect'));
    return s;
  } }; };
  const slow = net(200);
  assert.equal((await createProbes(slow.open).askEiscp('h', 60128, 60, { patience: 3000, every: 20 })).ok, true);
  assert.equal(slow.conns.length, 1);
  const t0 = Date.now();
  assert.equal((await createProbes(net(0).open).askEiscp('h', 60128, 60, { patience: 150, every: 20 })).ok, false);
  assert.ok(Date.now() - t0 < 1000);
});

test('serveur et APK : le réveil du port 60128 pose la question eISCP, avec la même attente', () => {
  for (const f of ['server.js', 'mobile/native/entry.js']) {
    const line = read(f).split('\n').find((l) => /wakeFn (\|\|)?= \(h, p\)/.test(l));
    assert.match(line, /p === EISCP_PORT \|\| eiscpPorts\(h\)\.includes\(p\)/, f);
    assert.match(line, /askEiscp\(h, p, 5000, \{ patience: 25000, every: 1000 \}\)/, f);
  }
});

test('écran de connexion : rapport possible sans connexion, avec ce que la recherche a vu', () => {
  assert.match(read('public/index.html'), /id="btnConnReport"[^>]*hidden/);
  const boot = read('public/boot.js');
  assert.match(boot, /\$\('#btnConnReport'\)\.onclick = \(\) => reportDialog\(\)/);
  assert.match(read('public/diag.js'), /discovery: App\.demo \? null : App\.discovery\?\.\(\)/);
});
