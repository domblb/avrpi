'use strict';
// Découverte eISCP (correctif 1.5.6) : port 60128 ouvert ≠ récepteur identifié sans trame eISCP réelle, annonce ECN sur
// un autre port (60129) qui garde le protocole eISCP, relocalisation sur identité fiable sans fuite de MAC, ECN natif
// de l'APK. Aucun réseau ni matériel : fausses prises en mémoire.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createProbes, parseEcn, isEiscp } = require('../lib/discovery-core');
const { createEngine } = require('../lib/engine');
const { Avr } = require('../lib/avr');
const { frame } = require('../lib/eiscp');

const ROOT = path.join(__dirname, '..');
const ecnText = (body) => frame(`!1ECN${body}\x1a\r\n`);
const tick = () => new Promise((r) => setTimeout(r, 5));

// Faux réseau : table[hôte][port] = 'pioneer' (PWR0 à « ?P »), 'eiscp' (trame eISCP à « PWRQSTN »), 'mute' (ouvert,
// silencieux), 'chatty' (ouvert, répond autre chose), 'refused' ; sinon rien ne répond. conns : connexions ouvertes.
function fakeNet(table, conns = []) {
  return (host, port) => {
    const kind = (table[host] || {})[port];
    conns.push(`${host}:${port}`);
    const s = new EventEmitter();
    let timer = null;
    s.setEncoding = () => {}; s.destroy = () => clearTimeout(timer);
    s.setTimeout = (ms) => { if (!kind) timer = setTimeout(() => s.emit('timeout'), Math.min(ms, 20)); };
    s.write = (d) => {
      if (kind === 'pioneer' && /\?P/.test(d)) setImmediate(() => s.emit('data', 'PWR0\r\n'));
      if (kind === 'eiscp' && /PWRQSTN/.test(d)) setImmediate(() => s.emit('data', frame('!1PWR01\x1a\r\n')));
      if (kind === 'chatty') setImmediate(() => s.emit('data', 'HTTP/1.0 400 Bad Request\r\n\r\n'));
    };
    setImmediate(() => {
      if (kind === 'refused') s.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
      else if (kind) s.emit('connect');
    });
    return s;
  };
}

test('ECN : port annoncé 60129 gardé, protocole eISCP, MAC hors JSON', () => {
  const d = parseEcn('192.0.2.9', ecnText('TX-NR656/60129/DX/0009B0123456'));
  assert.equal(d.port, 60129);
  assert.equal(d.eiscp, true);
  assert.ok(isEiscp(d));
  assert.equal(d.ecnId, '0009B0123456');
  assert.ok(!Object.keys(d).includes('ecnId'));
  assert.ok(!JSON.stringify(d).includes('0009B0'));
  // Identifiant qui n'est pas une MAC : rien de gardé
  assert.equal(parseEcn('192.0.2.9', ecnText('TX-NR656/60128/DX/abc')).ecnId, undefined);
  // Port hors bornes : port eISCP par défaut
  assert.equal(parseEcn('192.0.2.9', ecnText('TX-NR656/99999/DX/')).port, 60128);
});

test('inspect / identify : 60128 muet = candidat, trame eISCP réelle = vérifié, autre service = rien', async () => {
  const net = fakeNet({
    mute: { 23: 'refused', 8102: 'refused', 60128: 'mute' },
    real: { 23: 'refused', 8102: 'refused', 60128: 'eiscp' },
    other: { 23: 'refused', 8102: 'refused', 60128: 'chatty' },
  });
  const p = createProbes(net);
  assert.deepEqual(await p.inspect('mute', [23, 8102], 60), { host: 'mute', port: 60128, eiscp: true, source: 'silent', name: 'mute' });
  assert.equal(await p.identify('mute', [23, 8102], 60), null, 'un port 60128 muet ne suffit plus à se connecter');
  assert.deepEqual(await p.identify('real', [23, 8102], 60), { host: 'real', port: 60128, eiscp: true, source: 'verified', name: 'real' });
  assert.equal(await p.inspect('other', [23, 8102], 60), null);
});

test('diagnostic : candidat eISCP muet et eISCP vérifié distingués', async () => {
  const diag = (k) => createProbes(fakeNet({ h: { 23: 'refused', 8102: 'refused', 60128: k } })).diagnose('h', [23, 8102], 60);
  const mute = await diag('mute');
  assert.equal(mute.verdict, 'eiscp');
  assert.equal(mute.eiscpVerified, false);
  assert.deepEqual(mute.ports.at(-1), { port: 60128, state: 'open', answers: false, silent: true });
  const real = await diag('eiscp');
  assert.equal(real.verdict, 'eiscp');
  assert.equal(real.eiscpVerified, true);
  assert.equal(real.ports.at(-1).answers, true);
  const other = await diag('chatty');
  assert.equal(other.verdict, 'mute');
  assert.equal(other.port, null);
});

test('balayage : eISCP vérifié ou muet, sans connexion de plus au port 60128 fermé', async () => {
  const conns = [];
  const p = createProbes(fakeNet({
    '10.0.0.1': { 23: 'refused', 8102: 'refused', 60128: 'eiscp' },
    '10.0.0.2': { 23: 'refused', 8102: 'refused', 60128: 'mute' },
    '10.0.0.3': { 23: 'pioneer', 8102: 'refused', 60128: 'refused' },
  }, conns));
  const skip = Array.from({ length: 251 }, (_, i) => `10.0.0.${i + 4}`);
  const found = await p.scan({ prefixes: ['10.0.0'], skip, timeout: 20, askTimeout: 60, concurrency: 4 });
  const by = Object.fromEntries(found.map((d) => [d.host, d]));
  assert.deepEqual(by['10.0.0.1'], { host: '10.0.0.1', port: 60128, eiscp: true, source: 'verified', name: '10.0.0.1' });
  assert.equal(by['10.0.0.2'].source, 'silent');
  assert.equal(by['10.0.0.2'].eiscp, true);
  assert.equal(by['10.0.0.3'].port, 23);
  assert.equal(by['10.0.0.3'].source, 'verified');
  const at = (h) => conns.filter((c) => c === `${h}:60128`).length;
  assert.equal(at('10.0.0.3'), 1, 'port 60128 fermé : seulement la sonde du balayage');
  assert.equal(at('10.0.0.1'), 2, 'port 60128 ouvert : la sonde puis la question eISCP, pas de seconde sonde');
});

function engineRig(t, { cfg = {}, ...extra } = {}) {
  const store = { cfg: { ...cfg } };
  const avr = new Avr({ createSocket: () => { const s = new EventEmitter(); s.setEncoding = s.setTimeout = s.write = s.destroy = () => {}; return s; } });
  const log = [], events = [];
  const engine = createEngine({ avr, store: { getConfig: () => store.cfg, saveConfig: (c) => { store.cfg = c; }, loadPresets: () => [], savePresets: () => {} },
    discoverFn: async () => ({ found: [] }), identifyFn: async () => null, ...extra });
  engine.subscribe((ev, d) => { events.push([ev, d]); if (ev === 'log' && d.dir === 'info') log.push(d.text); });
  t.after(() => { avr.wanted = false; avr.disconnect(); avr.removeAllListeners(); });
  return { avr, store, log, events, post: (p, b) => engine.handle('POST', '/api/' + p, b) };
}

test('connexion : annonce ECN au port 60129 en eISCP, protocole repris à la nouvelle tentative', async (t) => {
  const r = engineRig(t);
  assert.equal((await r.post('connect', { host: '192.0.2.9', port: 60129, proto: 'eiscp' })).status, 200);
  assert.equal(r.avr.proto, 'eiscp');
  assert.equal(r.store.cfg.proto, 'eiscp');
  assert.equal((await r.post('connect', { host: '192.0.2.9', port: 60129 })).status, 200);
  assert.equal(r.avr.proto, 'eiscp', 'même récepteur, même port : protocole mémorisé');
  assert.equal((await r.post('connect', { host: '192.0.2.10', port: 60129 })).status, 200);
  assert.equal(r.avr.proto, null, 'autre récepteur : pas de protocole supposé');
});

test('connexion par adresse : candidat eISCP muet refusé, eISCP vérifié accepté', async (t) => {
  const ports = [{ port: 23, state: 'refused', answers: false }, { port: 8102, state: 'refused', answers: false }];
  let verified = false;
  const r = engineRig(t, { diagnoseFn: async (host) => ({ host, verdict: 'eiscp', port: 60128, eiscpVerified: verified, ports: [...ports, { port: 60128, state: 'open', answers: verified, silent: !verified }] }) });
  assert.equal((await r.post('connect', { host: '192.0.2.9' })).status, 502);
  verified = true;
  assert.equal((await r.post('connect', { host: '192.0.2.9' })).status, 200);
  assert.equal(r.avr.port, 60128);
  assert.equal(r.avr.proto, 'eiscp');
});

test('journal de recherche : ECN, eISCP vérifié et candidat muet comptés, sans adresse ni MAC', async (t) => {
  const ecn = parseEcn('nom-prive', ecnText('TX-NR656/60129/DX/0009B0123456'));
  const r = engineRig(t, { discoverFn: async () => ({ found: [ecn, { host: 'v', port: 60128, eiscp: true, source: 'verified', name: 'v' }, { host: 's', port: 60128, eiscp: true, source: 'silent', name: 's' }] }) });
  const body = JSON.stringify((await r.post('discover')).body);
  assert.ok(!body.includes('0009B0'), 'la MAC annoncée ne sort pas par l\'API');
  const line = r.log.find((l) => l.startsWith('scan '));
  assert.match(line, /ecn=1 /);
  assert.match(line, /eiscp=1 /);
  assert.match(line, /eiscpSilent=1 /);
  assert.ok(!r.log.join(' ').includes('nom-prive') && !r.log.join(' ').includes('0009B0'));
});

async function lose(r) {
  r.avr.connect(r.store.cfg.host, r.store.cfg.port, r.store.cfg.proto);
  r.avr.setStatus('disconnected', { error: 'ETIMEDOUT' });
  for (let i = 0; i < 20; i++) await tick();
}

test('relocalisation eISCP : même identifiant annoncé par ECN, port et protocole repris', async (t) => {
  const found = [
    { host: '192.0.2.20', port: 60128, eiscp: true, source: 'silent', name: 'x' },
    { host: '192.0.2.21', port: 60128, eiscp: true, source: 'verified', name: 'y' },
    parseEcn('192.0.2.22', ecnText('TX-NR656/60129/DX/0009B0123456')),
  ];
  let ids = 0;
  const r = engineRig(t, { cfg: { host: '192.0.2.9', port: 60128, proto: 'eiscp', model: 'TX-NR656', mac: '0009B0123456' }, discoverFn: async () => ({ found }), idFn: async () => { ids++; return {}; } });
  await lose(r);
  assert.equal(r.store.cfg.host, '192.0.2.22');
  assert.equal(r.store.cfg.port, 60129);
  assert.equal(r.store.cfg.proto, 'eiscp');
  assert.equal(r.avr.proto, 'eiscp');
  assert.equal(ids, 0, 'pas de « ?SVB » / « ?RGD » envoyés à un ampli eISCP');
  assert.ok(r.events.some(([ev, d]) => ev === 'relocated' && d.to === '192.0.2.22'));
});

test('relocalisation eISCP : MAC connue comparée à l\'annonce, jamais sur un simple port ouvert', async (t) => {
  const run = async (found, cfg) => {
    const r = engineRig(t, { cfg: { host: '192.0.2.9', port: 60128, proto: 'eiscp', ...cfg }, discoverFn: async () => ({ found }) });
    await lose(r);
    return r;
  };
  const other = parseEcn('192.0.2.30', ecnText('TX-NR656/60128/DX/0009B0FFFFFF'));
  const same = parseEcn('192.0.2.31', ecnText('TX-NR656/60128/DX/0009B0123456'));
  assert.equal((await run([other], { mac: '0009B0123456', model: 'TX-NR656' })).store.cfg.host, '192.0.2.9', 'autre MAC : rien ne change');
  const ok = await run([other, same], { mac: '00:09:B0:12:34:56', model: 'TX-NR656' });
  assert.equal(ok.store.cfg.host, '192.0.2.31');
  assert.ok(!JSON.stringify(ok.events).includes('0009B0FFFFFF'));
  // Rien d'identifié par ECN (port ouvert, vérifié sans modèle) ou rien de mémorisé : pas de relocalisation
  const bare = [{ host: '192.0.2.40', port: 60128, eiscp: true, source: 'verified', name: 'z' }];
  assert.equal((await run(bare, { model: 'TX-NR656' })).store.cfg.host, '192.0.2.9');
  assert.equal((await run([same], {})).store.cfg.host, '192.0.2.9', 'ni MAC ni modèle mémorisés : identité non fiable');
});

test('relocalisation classique : les récepteurs eISCP ne sont pas interrogés en « ?RGD »', async (t) => {
  const asked = [];
  const r = engineRig(t, {
    cfg: { host: '192.0.2.9', port: 8102, model: 'VSX-921' },
    discoverFn: async () => ({ found: [parseEcn('192.0.2.50', ecnText('VSX-921/60129/DX/')), { host: '192.0.2.51', port: 8102, source: 'verified', name: 'a' }] }),
    idFn: async (h) => { asked.push(h); return { model: 'VSX-921' }; },
  });
  await lose(r);
  assert.deepEqual(asked, ['192.0.2.51']);
  assert.equal(r.store.cfg.host, '192.0.2.51');
  assert.equal(r.store.cfg.proto ?? null, null);
});

// Écran de recherche (public/boot.js) : même découpe que test/scan-retry.test.js
function bootRig() {
  const src = fs.readFileSync(path.join(ROOT, 'public/boot.js'), 'utf8');
  const calls = [];
  let finish;
  const empty = () => {};
  const ctx = vm.createContext({
    App: { status: 'disconnected', api: (url, params) => (url === '/api/discover' ? new Promise((r) => { finish = r; }) : (calls.push(params), Promise.resolve({}))) },
    $: () => ({ classList: { add: empty, remove: empty }, style: {} }), connState: { hidden: true }, connReport: { hidden: true }, lostHost: null, foundEl: {}, logEl: {},
    hideDiag: empty, endWait: empty, showWait: empty, setConnState: empty, syncConnButtons: empty, noteLost: empty, lostAgain: () => false, plog: empty, setMsg: empty, addFound: empty, lastTarget: null, diagFor: null, shown: null,
  });
  vm.runInContext(src.slice(src.indexOf('let connectionChoice'), src.indexOf('for (const [b] of scanBtns) b.onclick')), ctx);
  return { ctx, calls, finish: (v) => finish(v) };
}

test('écran : récepteur annoncé par ECN au port 60129, connexion automatique en eISCP', async () => {
  const b = bootRig();
  const pending = b.ctx.discover();
  b.finish({ found: [{ host: '192.0.2.9', port: 60129, eiscp: true, source: 'ecn', name: 'TX-NR656', model: 'TX-NR656' }] });
  await pending;
  assert.deepEqual(JSON.parse(JSON.stringify(b.calls)), [{ host: '192.0.2.9', port: 60129, proto: 'eiscp' }]);
  assert.equal(b.ctx.lastTarget.proto, 'eiscp', 'le bouton « Reconnecter » garde le protocole');
});

test('écran : récepteur classique sans protocole imposé, candidat eISCP muet sans connexion automatique', async () => {
  const b = bootRig();
  let pending = b.ctx.discover();
  b.finish({ found: [{ host: '192.0.2.9', port: 60128, eiscp: true, source: 'silent' }] });
  await pending;
  assert.deepEqual(b.calls, []);
  pending = b.ctx.discover();
  b.finish({ found: [{ host: '192.0.2.9', port: 8102, source: 'verified' }] });
  await pending;
  assert.deepEqual(JSON.parse(JSON.stringify(b.calls)), [{ host: '192.0.2.9', port: 8102 }]);
});

test('APK : ECN natif branché dans la recherche, repli SSDP / TCP sans greffon à jour', () => {
  const entry = fs.readFileSync(path.join(ROOT, 'mobile/native/entry.js'), 'utf8');
  assert.match(entry, /ecn: typeof plugin\.ecn === 'function'/);
  assert.match(entry, /parseEcn\(/);
  const java = fs.readFileSync(path.join(ROOT, 'mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java'), 'utf8');
  assert.match(java, /@PluginMethod\s+public void ecn\(PluginCall call\)/);
  assert.match(java, /ECNQSTN/);
  assert.match(java, /60128/);
  assert.match(java, /setBroadcast\(true\)/);
});
