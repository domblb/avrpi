'use strict';
// Relecture complète du 24 décembre 2026 : défauts reproduits avant correction (volume, réglages perdus, mauvais ampli).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { rig, stop, wait, until, createDevice } = require('./_rig');
const { load, tick } = require('./_dom');
const { createServer } = require('../server');
const Diag = require('../public/journal');
const Guided = require('../public/guided');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// ---------- Moteur ----------

async function poweredOff(cfg = {}) {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  const reply = (c, l) => (dev.state.power || /^(\?P|PO|PF)$/.test(c) ? l : c ? ['E02'] : []);
  const r = rig({ dev, reply, store: { cfg: { commandDelay: 30, ...cfg } } });
  r.avr.followMs = 400;
  await r.post('/api/connect', { host: '10.0.0.1', port: 8102 }); await r.synced();
  await r.post('/api/cmd', { name: 'powerOff' }); await until(() => r.avr.state.power === false); await wait(200);
  return r;
}

test('allumage puis choix aussitôt d\'une source : l\'état complet est quand même relu', async () => {
  const r = await poweredOff();
  r.dev.state.volume = 101;   // réglé en façade pendant la veille
  await r.post('/api/cmd', { name: 'powerOn' }); await until(() => r.avr.state.power === true);
  await r.post('/api/cmd', { name: 'inputSet', arg: '04' });
  await wait(2600);
  assert.equal(r.avr.state.volume, 101, 'volume relu après l\'allumage');
  assert.ok(r.written.includes('?AST'), 'le suivi du changement de source a lieu aussi');
  stop(r);
});

test('allumage : le volume d\'avant la veille n\'est plus tenu pour sûr, la limite ne peut pas être dépassée', async () => {
  const r = await poweredOff({ maxVolume: 131 });
  r.dev.state.volume = 131;
  await r.post('/api/cmd', { name: 'powerOn' }); await until(() => r.avr.state.power === true);
  for (let i = 0; i < 6; i++) { await r.post('/api/cmd', { name: 'volumeUp' }); await wait(60); }
  await wait(1200);
  assert.ok(r.dev.state.volume <= 131, `ampli à ${r.dev.state.volume} pour une limite de 131`);
  assert.equal(r.avr.state.volume, r.dev.state.volume);
  stop(r);
});

test('terminal : une espace autour d\'une commande ne contourne pas la limite de volume', async () => {
  const r = rig({ store: { cfg: { commandDelay: 30, maxVolume: 121 } } });
  await r.post('/api/connect', { host: '10.0.0.1', port: 8102 }); await r.synced();
  for (const cmd of ['151VL ', ' 151VL', '  151VL  ']) assert.equal((await r.post('/api/send', { cmd })).status, 400, JSON.stringify(cmd));
  assert.equal((await r.post('/api/send', { cmd: '   ' })).status, 400);
  await wait(100);
  assert.ok(!r.written.some((c) => c.includes('151VL')));
  stop(r);
});

// ---------- Serveur : fichiers de réglages, adresse demandée ----------

async function server(fn, prepare = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avrpi-dec24-')), configFile = path.join(dir, 'c.json'), presetsFile = path.join(dir, 'p.json');
  prepare({ configFile, presetsFile });
  const error = console.error, said = []; console.error = (...a) => said.push(a.join(' '));
  const { server: s, avr } = createServer({ configFile, presetsFile });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  const call = (p, b, headers = {}) => new Promise((resolve, reject) => {
    const rq = http.request({ host: '127.0.0.1', port, path: p, method: b === undefined ? 'GET' : 'POST', headers }, (res) => { let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, text: t })); }).on('error', reject);
    rq.end(b === undefined ? undefined : JSON.stringify(b));
  });
  try { await fn({ call, configFile, presetsFile, dir, said, port }); }
  finally { console.error = error; avr.disconnect(); s.close(); s.closeAllConnections?.(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('serveur : fichier abîmé pendant la marche, la limite de volume reste celle d\'avant et rien n\'est perdu', () => server(async ({ call, configFile, dir }) => {
  await call('/api/config', { maxVolume: 101 });
  fs.writeFileSync(configFile, '{ "maxVolume": 1');   // écriture coupée
  assert.equal((await call('/api/cmd', { name: 'volumeSet', arg: 150 })).status, 400, 'limite toujours appliquée');
  await call('/api/config', { commandDelay: 50 });
  assert.deepEqual([json(configFile).maxVolume, json(configFile).commandDelay], [101, 50]);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => /tmp/.test(f)), [], 'aucun fichier provisoire oublié');
}));

test('serveur : fichier illisible au démarrage, mis de côté et signalé, jamais écrasé sans copie', () => server(async ({ call, configFile, presetsFile, said }) => {
  await call('/api/config', { commandDelay: 50 });
  assert.equal(fs.readFileSync(`${configFile}.bad`, 'utf8'), '{ "maxVolume": 1');
  assert.equal(json(configFile).commandDelay, 50);
  assert.ok(said.some((l) => l.includes(configFile)), 'dit dans la console');
  assert.equal(fs.existsSync(`${presetsFile}.bad`), false);
}, ({ configFile }) => fs.writeFileSync(configFile, '{ "maxVolume": 1')));

test('serveur : un fichier modifié à la main pendant la marche est pris en compte', () => server(async ({ call, configFile }) => {
  await call('/api/config', { maxVolume: 121 });
  await wait(20);
  fs.writeFileSync(configFile, JSON.stringify({ ...json(configFile), maxVolume: 91, note: 'à la main' }));
  assert.equal((await call('/api/cmd', { name: 'volumeSet', arg: 101 })).status, 400);
}));

test('serveur : un nom de domaine public qui désigne ce PC est refusé, les noms de la maison passent', () => server(async ({ call, port }) => {
  const status = async (host) => (await call('/api/config', {}, { Host: host, Origin: `http://${host}` })).status;
  for (const h of ['evil.example', 'evil.example.', '1.2.3.4.nip.io', 'localhost.evil.example']) assert.equal(await status(`${h}:${port}`), 403, h);
  for (const h of ['127.0.0.1', 'localhost', '192.168.1.10', '[::1]', 'salon.local', os.hostname().toLowerCase()]) assert.notEqual(await status(`${h}:${port}`), 403, h);
}));

// ---------- Interface ----------

const onArc = (deg) => { const a = (deg * Math.PI) / 180; return { clientX: ((100 + 78 * Math.cos(a)) / 200) * 600, clientY: ((100 + 78 * Math.sin(a)) / 200) * 270, pointerId: 1 }; };
const at = (v) => 135 + (v / 185) * 270;
function dial() {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-home.js']);
  L.run('var sent = []; var dial = VolumeDial((v) => sent.push(v)); dial.set(121, false, 161);');
  return { set: (v) => L.run(`dial.set(${v}, false, 161)`), fire: (t, e) => L.run('dial.el').fire(t, e), sent: () => [...L.run('sent')] };
}
test('molette : doigt posé sans bouger, volume baissé ailleurs, rien n\'est envoyé au relâchement', async () => {
  const d = dial();
  d.fire('pointerdown', onArc(at(121))); d.fire('pointermove', onArc(at(121)));   // tremblement sans effet
  d.set(81);
  d.fire('pointerup', { pointerId: 1 }); await tick(150);
  assert.deepEqual(d.sent(), []);
});
test('molette : un vrai geste part du volume actuel de l\'ampli et sa dernière valeur est envoyée', async () => {
  const d = dial();
  d.fire('pointerdown', onArc(at(121))); d.set(81);
  d.fire('pointermove', onArc(at(121) + 3)); d.fire('pointerup', { pointerId: 1 }); await tick(150);
  assert.ok(d.sent().length > 0);
  for (const v of d.sent()) assert.ok(v > 81 && v <= 84, `envoyé ${v}, attendu 81 et un peu plus`);
});

const ALL = ['core.js', 'emphasis.js', 'curves.js', 'view-home.js', 'view-speakers.js', 'view-sound.js', 'diag.js', 'guided-ui.js', 'view-more.js', 'view-help.js', 'view-install.js', 'view-remote.js', 'boot.js'];
test('clavier : touche P ou M maintenue, une seule commande ; les flèches se répètent', async () => {
  const L = load(ALL, { extra: { Option: function () {}, EventSource: function () { this.addEventListener = () => {}; }, I18N: { LANGS: {}, lang: 'fr', t: (s) => s, set() {}, init() {} } } });
  L.run("App.status = 'connected'; App.state = { power: true, mute: false, volume: 81, params: {}, z2: {}, z3: {}, hdz: {}, tuner: {}, video: {}, names: {} }");
  const target = { matches: () => false };
  for (const key of ['p', 'm', 'ArrowUp']) for (let i = 0; i < 4; i++) L.fireDoc('keydown', { key, repeat: i > 0, target });
  await tick(20);
  const names = L.calls.filter((c) => c.path === '/api/cmd').map((c) => c.body.name);
  assert.deepEqual([names.filter((n) => /power/.test(n)).length, names.filter((n) => /mute/.test(n)).length, names.filter((n) => n === 'volumeUp').length], [1, 1, 4]);
});

test('réglage jugé après coup : ampli changé entre-temps, rien ne lui est écrit ni masqué', async () => {
  const L = load(['core.js']), App = L.run('App');
  App.meta.params = { ATH: { label: 'Dialog', type: 'enum', options: { 0: 'Off', 1: 'Flat', 2: 'Up 1' } } };
  App.host = '10.0.0.1'; App.state = { model: 'SC-LX79', params: { ATH: 1 } }; App.set('ATH', 2);
  App.host = '10.0.0.2'; App.state = { model: 'VSX-921', params: { ATH: 0 } };
  await tick(2000);
  assert.deepEqual(L.calls.filter((c) => c.path === '/api/set').map((c) => c.body.value), ['2']);
  assert.equal(L.mem['pr:unsup:VSX-921'], undefined);
});

test('commande refusée : l\'écran est redessiné, le choix refusé ne reste pas affiché', () => {
  const on = {}, L = load(['core.js', 'view-home.js'], { extra: { Option: function () {}, EventSource: function () { this.addEventListener = (e, f) => { on[e] = f; }; } } });
  L.run("connectSSE(); App.status = 'connected'; var renders = 0; App.render = () => { renders++; }; App.state = { model: 'X', params: {}, protocol: 'pioneer' };");
  on.rejected({ data: JSON.stringify({ cmd: '04ZS', code: 'E02' }) });
  assert.ok(L.run('renders') > 0);
});

function emphasis(levels) {
  const L = load(['core.js', 'emphasis.js']), App = L.run('App');
  App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.status = 'connected';
  App.meta.params = { ATH: { type: 'enum', label: 'D', options: { 0: 'Off' } }, ATM: { type: 'enum', label: 'L', options: { 0: '0 dB' } } };
  App.state = { model: 'V', levels, params: {} };
  const card = L.run('EmphasisCard()'); card.update(App.state);
  const find = (t, f) => L.find(card.el, (d) => d.tag === t && f(d));
  const move = async (label, v) => { const s = find('input', (d) => d.a['aria-label'] === label); s.value = v; s.fire('input'); s.fire('change'); await tick(200); };
  // L'ampli annonce ces niveaux, longtemps après la dernière écriture
  const later = async (l) => { const now = Date.now; L.ctx.Date = class extends Date { static now() { return now() + 60000; } }; App.state = { ...App.state, levels: l }; card.update(App.state); L.ctx.Date = Date; };
  const sent = () => L.calls.filter((c) => c.path === '/api/levels').pop()?.body.values;
  return { move, later, sent, reset: () => find('button', (d) => d.p.textContent === "Réglage d'origine") };
}
test('voix et basses : écriture coupée en route, le réglage d\'origine est gardé et peut être remis', async () => {
  const e = emphasis([50, 40, 50, 50, 50, 44]);
  await e.move('Voix', 22);
  const target = e.sent();
  await e.later([target[0], target[1], 50, 50, 50, 44]);   // deux enceintes écrites sur cinq
  assert.equal(!!e.reset()._.p.disabled, false, 'le retour reste proposé');
  e.reset().fire('click'); await tick(50);
  assert.deepEqual([...e.sent()], [50, 40, 50, 50, 50, 44]);
});
test('voix et basses : enceintes recalibrées ailleurs, le nouveau réglage devient l\'origine', async () => {
  const e = emphasis([50, 30, 50, 50, 50, 44]);
  await e.move('Basses', 2);
  await e.later([50, 50, 50, 56, 56, 52]);
  assert.equal(e.reset()._.p.disabled, true);
  await e.move('Basses', 4);
  assert.deepEqual([...e.sent()], [50, 50, 50, 56, 56, 56]);
});

test('détection des modes : liaison perdue en route, rien n\'est retenu et le mode de départ est remis au retour', async () => {
  let n = 0, down = false; const asked = [];
  const L = load(['core.js', 'curves.js', 'emphasis.js', 'view-more.js', 'view-sound.js'], { extra: { AboutCard() {}, Scenes: require('../public/scenes'), fetch: async (p, o) => {
    const b = JSON.parse(o.body);
    if (b.name === 'modeSet') { n++; if (n === 3) { down = true; App.status = 'disconnected'; } if (!down) { asked.push(b.arg); App.state.mode = b.arg; return { ok: true, status: 200, json: async () => ({}) }; } }
    return { ok: false, status: 409, json: async () => ({ error: 'Non connecté', offline: true }) };
  } } });
  const App = L.run('App');
  App.meta.modes = { '0001': 'STEREO', '0003': 'F', '0005': 'A', '0006': 'B', '0007': 'C', '0010': 'STANDARD' };
  App.status = 'connected'; App.state = { model: 'M', power: true, mode: '0010', input: '04', params: {}, audio: null, names: {}, z2: {}, z3: {}, tuner: {}, video: {} };
  L.find(App.views.sound.el, (d) => d.p.textContent === 'Détecter les disponibles').fire('click'); await tick(20);
  L.dlgFind('Confirmer').fire('click'); await tick(5000);
  assert.ok(n <= 4, `${n} commandes : la détection s'arrête`);
  assert.equal(L.mem['pr:avail'], undefined, 'liste partielle non retenue');
  down = false; n = 10; App.status = 'connected'; await tick(1500);
  assert.equal(asked.at(-1), '0010', 'mode de départ remis');
});

test('découverte guidée : sourdine inconnue, le son n\'est pas touché', async () => {
  const mute = Guided.STEPS.find((s) => s.id === 'mute'), sent = [];
  const io = { speed: 0.01, state: () => ({ mute: null }), cmd: async (c) => { sent.push(c); return true; }, connected: () => true };
  assert.equal(mute.available(io.state(), io), false);
  assert.equal(mute.available({ mute: false }, io), true);
  await mute.run(io);
  assert.deepEqual(sent, []);
});

// ---------- Rapports ----------

test('rapport : le nom d\'hôte tapé par l\'utilisateur est masqué dans le journal et la trace aussi', () => {
  const host = 'ampli.dupont-martin.lan';
  const r = Diag.buildReport({ state: { model: 'VSX-921' }, host, trace: [{ t: 1e12, dir: 'info', text: `connexion : disconnected (getaddrinfo ENOTFOUND ${host})` }],
    journal: [{ t: 1e12, sev: 'major', title: `${host} ne répond pas comme un récepteur (ports 23, 8102 testés)`, raw: `getaddrinfo ENOTFOUND ${host}`, n: 1 },
      { t: 1e12, sev: 'major', title: 'ancien-nom ne répond pas comme un récepteur (ports 23 testés)', raw: 'getaddrinfo EAI_AGAIN ancien-nom', n: 1 }] });
  assert.doesNotMatch(JSON.stringify(r), /dupont|ancien-nom/);
  assert.match(r.journal[0].title, /ne répond pas comme un récepteur \(ports 23, 8102 testés\)/);
});

test('vérification de compatibilité : « Arrêter » pendant un lot perdu est retenu', async () => {
  const mem = {}, store = { get: (k, d) => (mem[k] === undefined ? d : JSON.parse(JSON.stringify(mem[k]))), set: (k, v) => { mem[k] = v; } };
  const r = Diag.createCheckRunner({ store, settle: async () => {}, ready: () => 'X', failedOf: () => [], onFinish: () => {}, probe: async () => { r.stop(); return { complete: false }; } });
  await r.start({ model: 'X', version: 1, mode: 'full', queue: ['?P', '?V'] });
  assert.equal(await r.resume({ auto: true }), false);
  assert.equal(r.state().run.stopped, true);
});

// ---------- WebView ancienne, Android ----------

test('styles : « inset » (Chrome 87) n\'est jamais la seule écriture', () => {
  assert.doesNotMatch(src('public/style.css').replace(/\/\*[\s\S]*?\*\//g, ''), /[;{\s]inset\s*:/);
});

test('Android : volume maintenu au rythme de l\'écran, greffon sûr après la fermeture de l\'écran', () => {
  const main = src('mobile/android/app/src/main/java/fr/pioneerremote/app/MainActivity.java'), net = src('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java');
  assert.match(main, /getRepeatCount\(\)/);
  assert.match(net, /volatile boolean destroyed/);
  assert.match(net, /RejectedExecutionException/);
});
