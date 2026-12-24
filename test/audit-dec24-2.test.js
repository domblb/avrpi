'use strict';
// Relecture complète du 24 décembre 2026, second lot : Solo, sourdine d'un preset, recherche réseau, rapports en attente,
// copie native des réglages, sauvegarde abîmée, chaîne de publication.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { rig, stop, wait, until, createDevice } = require('./_rig');
const { load, tick } = require('./_dom');
const { createServer } = require('../server');
const { startFake } = require('../fake-avr');
const { createProbes, discoverWith, deviceFromXml } = require('../lib/discovery-core');
const { createEiscpDevice } = require('./_rig');
const Diag = require('../public/journal');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('Solo tenu : un preset enregistré garde les vrais niveaux, une écriture des niveaux attend la fin du Solo', async () => {
  const r = rig({ profile: 'fy11', store: { cfg: { commandDelay: 30 }, presets: [] } });
  await r.post('/api/connect', { host: '10.0.0.1', port: 8102 }); await r.synced();
  const real = [...r.avr.state.levels];
  assert.equal((await r.post('/api/solo', { index: 1 })).status, 200);
  await until(() => r.avr.state.levels.filter((v) => v === 26).length > 3);
  await r.post('/api/presets', { name: 'P', fields: ['levels'] });
  assert.deepEqual(r.store.presets[0].data.levels, real);
  assert.equal((await r.post('/api/levels', { values: real })).status, 409);
  assert.equal((await r.post(`/api/presets/${r.store.presets[0].id}/apply`, {})).status, 409);
  await r.post('/api/solo', { restore: true });
  await until(() => String(r.avr.state.levels) === String(real), 5000);
  stop(r);
});

test('preset qui attend pour rendre le son : une sourdine demandée entre-temps reste', async () => {
  const r = rig({ profile: 'limited', store: { cfg: { commandDelay: 30, maxVolume: 121 }, presets: [{ id: 'p', name: 'P', data: { volume: 71, mute: false } }] } });
  await r.post('/api/connect', { host: '10.0.0.1', port: 8102 }); await r.synced();
  await r.post('/api/cmd', { name: 'muteOn' }); await until(() => r.avr.state.mute === true);
  const applied = r.post('/api/presets/p/apply', {});
  await wait(150);
  await r.post('/api/cmd', { name: 'muteOn' });
  await applied; await wait(400);
  assert.equal(r.dev.state.mute, true);
  stop(r);
});

test('recherche automatique : l\'ampli auquel on se reconnecte n\'est pas sondé', async () => {
  const tried = [], { EventEmitter } = require('node:events');
  const probes = createProbes((host) => { tried.push(host); const s = new EventEmitter(); s.destroy = s.end = () => {}; s.setTimeout = s.setNoDelay = s.setEncoding = s.write = () => {}; setImmediate(() => s.emit('error', new Error('x'))); return s; });
  await discoverWith({ ssdp: async () => [], networks: async () => ['192.0.2'], scan: (o) => probes.scan(o), avoid: (h) => h === '192.0.2.7' });
  assert.ok(tried.includes('192.0.2.8') && !tried.includes('192.0.2.7'));
  // Moteur : adresse à éviter transmise pour la recherche automatique, pas quand l'utilisateur cherche lui-même
  let avoid = null, release;
  const r = rig({ store: { cfg: { commandDelay: 30, host: '10.0.0.1', port: 8102, model: 'VSX-921' } }, extra: { discoverFn: (o) => { avoid = o.avoid; return new Promise((ok) => { release = () => ok({ found: [] }); }); } } });
  await r.post('/api/connect', { host: '10.0.0.1', port: 8102 }); await r.synced();
  r.socks.at(-1).emit('error', new Error('coupure')); r.socks.at(-1).emit('close');
  await until(() => avoid);
  assert.equal(avoid('10.0.0.1'), true);
  assert.equal(avoid('10.0.0.2'), false);
  const asked = r.post('/api/discover', {}); await wait(20);
  assert.equal(avoid('10.0.0.1'), false, 'recherche demandée à l\'écran : tout est sondé');
  release(); await asked; stop(r);
});

test('eISCP : noms avec « & » lisibles, volume de zone relu puis réécrit jamais plus fort', () => {
  assert.equal(deviceFromXml('h', '<manufacturer>Pioneer</manufacturer><friendlyName>Salon &amp; TV</friendlyName><modelName>VSX-LX303</modelName>').name, 'Salon & TV');
  const { parseNri, zvlToZone, zoneToZvl, volScale } = require('../lib/eiscp');
  assert.equal(parseNri('<response><selector id="10" value="1" name="Blu-ray &amp; DVD &#39;1&#x27;"/></response>').selectors[0].name, "Blu-ray & DVD '1'");
  for (const volstep of ['0', '1']) for (let n = 2; n <= 160; n++) {
    const sc = volScale({ volstep }), hex = n.toString(16).toUpperCase().padStart(2, '0');
    if (n <= sc.max) assert.ok(parseInt(zoneToZvl(sc, zvlToZone(sc, hex)), 16) <= Math.max(n, 2), `pas ${volstep}, ${n}`);
  }
});

test('rapport en attente : renvoyé dès le retour du réseau ; un site muet ne bloque pas la file', async () => {
  const mem = {}, store = { get: (k, d) => mem[k] ?? d, set: (k, v) => { mem[k] = v; } };
  let up = false, n = 0;
  const box = Diag.createOutbox({ store, send: async () => { n++; if (!up) throw new Error('x'); return 'ID'; } });
  assert.deepEqual(await box.submit({ a: 1 }), { queued: true });
  up = true;
  assert.equal(await box.flush(), 0, 'sans signal : l\'heure prévue est respectée');
  assert.equal(await box.flush({ force: true }), 1);
  assert.equal(box.list().length, 0); assert.equal(n, 2);
  const f = Diag.createSiteFetch({ fetch: (u, o) => new Promise((ok, ko) => { o.signal.addEventListener('abort', () => ko(new Error('délai'))); }), testLab: null, timeout: 30 });
  await assert.rejects(f('u', { method: 'POST' }));
  assert.match(src('public/diag.js'), /'online', \(\) => outbox\.flush\(\{ force: true \}\)/);
});

test('Android : limite de volume, sauvegarde Solo et presets retrouvés si la WebView les a perdus, jamais remplacés par une copie plus ancienne', () => {
  const { createSettingsCopy } = require('../mobile/native/settings-copy');
  const mem = new Map(), storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  let native = null, saves = 0;
  const make = () => createSettingsCopy({ storage, save: (t) => { native = t; saves++; } });
  const a = make();
  assert.equal(a.restore(null, { maxVolume: 161 }, []), null);
  const base = saves, stamp = mem.get('pioneer.savedAt');
  a.changed({ maxVolume: 101, cache: { big: 1 } }, [{ id: 'p' }]);
  assert.equal(saves, base + 1);
  a.changed({ maxVolume: 101, cache: { big: 2 } }, [{ id: 'p' }]);
  assert.equal(saves, base + 1, 'la lecture gardée seule ne réécrit rien ici');
  assert.ok(!native.includes('big'));
  // Appli tuée avant l'écriture de la WebView : ancien repère, ancienne limite
  mem.set('pioneer.savedAt', stamp);
  const back = make().restore(native, { maxVolume: 161, cache: { k: 1 } }, []);
  assert.deepEqual(back, { config: { maxVolume: 101, cache: { k: 1 } }, presets: [{ id: 'p' }] });
  // WebView à jour : la copie native, plus ancienne, est ignorée puis refaite
  mem.set('pioneer.savedAt', String(Date.now() + 1000));
  assert.equal(make().restore(native, { maxVolume: 91 }, []), null);
  assert.equal(JSON.parse(native).config.maxVolume, 91);
  assert.equal(make().restore('{abîmé', { maxVolume: 91 }, []), null);
  // Avant la reprise, rien n'est copié : l'état de la WebView peut être l'ancien
  const b = make(), before = saves; b.changed({ maxVolume: 1 }, []); assert.equal(saves, before);
  const entry = src('mobile/native/entry.js');
  assert.match(entry, /loadCache\?\.\(\{ key: 'settings' \}\)/);
  assert.match(src('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java'), /getString\("key", "cache"\)/);
});

test('envoi retenu d\'un curseur : jamais vers un autre ampli', async () => {
  const L = load(['core.js']), App = L.run('App');
  App.host = '10.0.0.1'; L.run('var got = []; var send = throttle((v) => got.push(v), 60); send(1); send(2);');
  App.host = '10.0.0.2'; await tick(100);
  assert.deepEqual([...L.run('got')], [1]);
  L.run('send(3); send(4)'); await tick(100);
  assert.deepEqual([...L.run('got')], [1, 3, 4]);
});

test('sauvegarde abîmée ou modifiée à la main : les préférences de mauvais type sont ignorées, à la restauration comme à la lecture', () => {
  const L = load(['core.js', 'view-more.js'], { extra: { AboutCard() {} } });
  const ok = L.run('goodLocal');
  assert.equal(ok('hiddenInputs', 5), false); assert.equal(ok('hiddenInputs', ['01']), true);
  assert.equal(ok('layout', { FL: null }), false); assert.equal(ok('layout', { FL: [1, 2] }), true);
  assert.equal(ok('avail', { a: 3 }), false); assert.equal(ok('avail', { a: ['0001'] }), true);
  assert.equal(ok('theme', {}), false); assert.equal(ok('theme', 'dark'), true); assert.equal(ok('volumeKeys', true), true);
  L.mem['pr:hiddenInputs'] = '5';
  L.run('App').state = { names: { '01': 'A' }, inputsPresent: ['01'] };
  assert.doesNotThrow(() => L.run('App').inputIds());
});

test('découverte guidée : liaison perdue avant la remise en place, l\'écran le dit', () => {
  const ui = src('public/guided-ui.js');
  assert.match(ui, /function offline\(i, where, next, text, r = \{\}\)[^]*?r\.restored === false[^]*?L'état de départ n'a pas été retrouvé/);
});

test('serveur : sauvegarde volumineuse acceptée, envoi démesuré refusé proprement ; ampli simulé visible de ce PC seulement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avrpi-dec24-'));
  const { server, avr } = createServer({ configFile: path.join(dir, 'c.json'), presetsFile: path.join(dir, 'p.json') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const send = (size) => new Promise((ok) => { const rq = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/config', method: 'POST' }, (res) => { res.resume(); ok(res.statusCode); }).on('error', (e) => ok(e.code)); rq.end(JSON.stringify({ maxVolume: 101, x: 'a'.repeat(size) })); });
  try { assert.equal(await send(150000), 200); assert.equal(await send(3e6), 413); }
  finally { avr.disconnect(); server.close(); server.closeAllConnections?.(); fs.rmSync(dir, { recursive: true, force: true }); }
  const fake = startFake({ tcpPort: 0, httpPort: 0, ssdp: false }); await fake.ready;
  try { assert.equal(fake.address?.(), '127.0.0.1'); } finally { await fake.close(); }
  assert.doesNotMatch(src('test/e2e.test.js'), /'\.\.', 'config\.json'/, 'les tests ne touchent pas au vrai fichier de réglages');
});

test('publication : la clé de signature n\'est donnée qu\'aux étapes qui signent, les tests tournent à chaque envoi', () => {
  const y = src('.github/workflows/android.yml');
  const steps = y.split(/\n      - /), withKey = steps.slice(1).filter((s) => /secrets\.PIONEER_KEYSTORE_B64 \}\}/.test(s));
  assert.doesNotMatch(steps[0], /KS_B64: \$\{\{ secrets\.PIONEER_KEYSTORE_B64 \}\}/);
  assert.equal(withKey.length, 1);
  assert.match(y, /softprops\/action-gh-release@[0-9a-f]{40}/);
  const t = src('.github/workflows/test.yml');
  assert.match(t, /push:/); assert.match(t, /pull_request:/); assert.match(t, /contents: read/); assert.doesNotMatch(t, /secrets\./);
});
