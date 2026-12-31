'use strict';
// Récepteurs eISCP inconnus (Onkyo, Integra, Pioneer récents) : ce que les rapports disent de ce qu'ils savent faire.
// Fiche de l'ampli tirée de la fiche NRI (champs choisis un par un, rien de privé), codes reçus que le pont ne traduit pas,
// commandes refusées « N/A », questions restées sans réponse, questions eISCP posées par le site, découverte UDP « ECN »,
// et le « + » d'un ampli sans fiche (volume tu par le pont).
const test = require('./_together');
const assert = require('node:assert/strict');
const dgram = require('node:dgram');
const { EventEmitter } = require('node:events');
const { rig, stop, wait, until, createEiscpDevice, createDevice } = require('./_rig');
const { frame, toLatin1, createDeframer, EiscpBridge } = require('../lib/eiscp');
const { nriXml } = require('../lib/fake-eiscp');
const Diag = require('../public/journal');
const { isPioneer, parseEcn, discoverWith } = require('../lib/discovery-core');
const { buildCommands, levelsSkipped } = require('../lib/presets-core');

// Fiche d'un Integra avec sa liste de fonctions et les champs privés qu'une vraie fiche contient
const CONTROLS = '<controllist count="4"><control id="Bass" value="1" zone="1" min="-10" max="10" step="2"/><control id="Treble" value="1" zone="1" min="-10" max="10" step="2"/>'
  + '<control id="Dimmer" value="1"/><control id="LMD Movie/TV" value="0" code="MOVIE"/></controllist>';
const PRIVATE = '<macaddress>0009B0AABBCC</macaddress><deviceserial>SN998877665544</deviceserial><ipaddress>192.168.1.77</ipaddress>'
  + '<netservicelist count="1"><netservice id="0E" value="1" name="TuneIn Radio" account="secretuser" password="hunter2" zone="03"/></netservicelist>';
const integra = (extra = CONTROLS + PRIVATE) => createEiscpDevice({ nriExtra: extra });

async function open(eiscpDev, cfg = {}) {
  const r = rig({ eiscpDev, store: { cfg: { commandDelay: 30, ...cfg } } });
  r.log = [];
  r.engine.subscribe((ev, d) => { if (ev === 'log') r.log.push({ t: Date.now(), dir: d.dir, text: d.text }); });
  assert.equal((await r.post('/api/connect', { host: '192.0.2.1', port: 60128 })).status, 200);
  await until(() => r.avr.state.power != null, 8000);
  await r.synced();
  return r;
}

/* --- pont seul --- */
function bridge(devOpts = {}, state = {}) {
  const dev = createEiscpDevice(devOpts), sent = [], lines = [], infos = [], raws = [];
  Object.assign(dev.state, state);
  const df = createDeframer();
  class Raw extends EventEmitter {
    constructor() { super(); raws.push(this); this.io = dev.stream(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) { const s = typeof d === 'string' ? d : d.toString('latin1'); sent.push(...df(s)); const out = this.io(s); if (out) setTimeout(() => this.emit('data', out), 3); }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const b = new EiscpBridge(() => new Raw(), '192.0.2.1');
  b.on('data', (d) => lines.push(...d.split('\r\n').filter(Boolean)));
  b.on('info', (t) => infos.push(t));
  const ready = new Promise((res) => b.once('connect', res));
  const push = (body) => raws.at(-1).emit('data', frame(`!1${toLatin1(body)}\x1a\r\n`));
  return { b, dev, sent, lines, infos, ready, push, end: () => b.destroy() };
}

/* ---------- 1. Fiche de l'ampli ---------- */

test('fiche eISCP : marque, modèle, zones, entrées, fonctions annoncées ; dans le rapport et la fiche « Mon ampli fonctionne »', async () => {
  const dev = integra();
  const r = await open(dev);
  await until(() => r.avr.state.eiscp?.card, 4000);
  const c = r.avr.state.eiscp.card;
  assert.equal(c.brand, 'Pioneer');
  assert.equal(c.model, 'VSX-LX303');
  assert.equal(c.category, 'AV Receiver');
  assert.equal(c.year, '2018');
  assert.equal(c.destination, 'xx');
  assert.equal(c.firmware, '1050-6000-3070-0010');
  assert.deepEqual(c.zones.map((z) => [z.id, z.on, z.volstep, z.volmax, z.name]), [['1', true, '0', '82', 'Main'], ['2', true, '0', '82', 'Zone2'], ['3', false, '0', '0', 'Zone3']]);
  assert.ok(c.selectors.some((s) => s.id === '10' && s.zone === 3 && !('name' in s)), JSON.stringify(c.selectors));   // nom d'entrée jamais envoyé (renommable)
  assert.equal(c.presets, 3);
  assert.deepEqual(c.controls.find((x) => x.id === 'Bass'), { id: 'Bass', v: '1', zone: '1', min: '-10', max: '10', step: '2' });
  assert.deepEqual(c.controls.find((x) => x.id === 'LMD Movie/TV'), { id: 'LMD Movie/TV', v: '0', code: 'MOVIE' });
  assert.equal(c.controlsTotal, 4);
  const trace = r.log;
  for (const kind of ['report', 'profile']) {
    const rep = kind === 'report' ? Diag.buildReport({ state: r.avr.state, host: '192.0.2.1', trace }) : Diag.buildProfile({ state: r.avr.state, host: '192.0.2.1', trace });
    assert.equal(rep.receiver.eiscp?.card?.model, 'VSX-LX303', kind);
    assert.equal(rep.receiver.eiscp.card.controls.length, 4, kind);
  }
  stop(r);
});

test('fiche eISCP : ni nom réseau, ni MAC, ni numéro de série, ni adresse, ni compte dans le rapport', async () => {
  const r = await open(integra());
  await until(() => r.avr.state.eiscp?.card, 4000);
  await r.post('/api/send', { cmd: '?SSO' });
  await wait(200);
  assert.equal(r.avr.state.friendlyName, 'Salon LX303', 'le nom est bien connu de l\'appli');
  for (const rep of [Diag.buildReport({ state: r.avr.state, host: '192.0.2.1', trace: r.log }), Diag.buildProfile({ state: r.avr.state, host: '192.0.2.1', trace: r.log })]) {
    const json = JSON.stringify(rep);
    for (const secret of ['Salon', '0009B0AABBCC', 'AABBCC', 'SN998877665544', '192.168.1.77', 'secretuser', 'hunter2']) assert.ok(!json.includes(secret), `${secret} dans le rapport`);
    assert.equal(rep.receiver.eiscp.card.model, 'VSX-LX303');
  }
  stop(r);
});

test('fiche eISCP : liste de fonctions plafonnée (200), le total annoncé reste', async () => {
  const many = `<controllist>${Array.from({ length: 250 }, (_, i) => `<control id="C${i}" value="1"/>`).join('')}</controllist>`;
  const k = bridge({ nriExtra: many });
  await k.ready;
  assert.equal(k.b.diag.card.controls.length, 200);
  assert.equal(k.b.diag.card.controlsTotal, 250);
  // Le rapport relit la fiche : rien n'y entre qui ne soit pas du bon type
  const rep = Diag.buildReport({ state: { eiscp: { ...k.b.diag, card: { ...k.b.diag.card, friendlyname: 'X', controls: [...k.b.diag.card.controls, { id: '<x>', v: 1 }] } } } });
  assert.equal(rep.receiver.eiscp.card.friendlyname, undefined);
  assert.equal(rep.receiver.eiscp.card.controls.length, 200);
  k.end();
});

/* ---------- 2. Codes inconnus, refus, silences ---------- */

test('codes reçus que le pont ne traduit pas : comptés, un exemple court, rien des métadonnées ; une ligne au journal la première fois', async () => {
  const k = bridge();
  await k.ready;
  k.push('DIM01'); k.push('DIM02'); k.push('NATSecret Artist'); k.push('IFNHDMI 1,1920x1080 60Hz,RGB,24bit');
  k.push('XYZ0123456789ABCDEF0123456789');
  await wait(50);
  const u = k.b.diag.unknown;
  assert.deepEqual(u.DIM, { n: 2, v: '02' });
  assert.deepEqual(u.NAT, { n: 1, v: '' }, 'métadonnée : aucune valeur');
  assert.ok(!JSON.stringify(u).includes('Secret'));
  assert.ok(u.IFN && u.IFN.v.length <= 24);
  assert.ok(!/[0-9A-F]{12}/.test(u.XYZ.v), `pas de longue suite hexadécimale (MAC, texte codé) : ${u.XYZ.v}`);
  assert.deepEqual(k.infos.filter((l) => l.startsWith('eiscpUnknown=DIM')), ['eiscpUnknown=DIM01'], k.infos.join(' | '));
  assert.ok(k.infos.includes('eiscpUnknown=NAT'));
  // Codes traduits : rien de noté
  k.push('PWR01'); k.push('NTISong'); k.push('MVL30');
  await wait(50);
  for (const c of ['PWR', 'NTI', 'MVL']) assert.equal(u[c], undefined, c);
  // 60 codes distincts au plus
  for (let i = 0; i < 80; i++) k.push(`Q${String(i).padStart(2, '0')}1`);
  await wait(100);
  assert.equal(Object.keys(k.b.diag.unknown).length, 60);
  k.end();
});

test('commande refusée « N/A » : la commande eISCP envoyée est gardée par code ; une ligne au journal', async () => {
  const k = bridge();
  await k.ready;
  k.b.write('5002SR\r');   // LMD02 : inconnu du faux ampli, il répond LMDN/A
  await until(() => k.lines.includes('E02'), 4000);
  assert.deepEqual(k.b.diag.na.LMD, { sent: 'LMD02', n: 1 });
  assert.ok(k.infos.includes('eiscpNA=LMD02'), k.infos.join(' | '));
  assert.ok(k.lines.includes('E02'), 'l\'appli reçoit toujours son refus');
  k.end();
});

test('question restée sans réponse : notée (fiche NRI jamais venue)', async () => {
  const k = bridge({ nri: false });
  k.b.silentMs = 150;
  await k.ready;
  await wait(300);
  assert.deepEqual(k.b.diag.silent.NRI, { n: 1 });
  assert.ok(k.infos.includes('eiscpSilent=NRIQSTN'), k.infos.join(' | '));
  assert.equal(k.b.diag.silent.PWR, undefined);
  k.end();
});

test('rapport : codes inconnus, refus et silences y figurent (receiver.eiscp)', async () => {
  const r = await open(createEiscpDevice());
  r.raws.at(-1).emit('data', frame('!1DIM01\x1a\r\n'));
  await r.post('/api/send', { cmd: '5002SR' });
  await until(() => r.avr.state.eiscp?.na?.LMD && r.avr.state.eiscp?.unknown?.DIM, 4000);
  const rep = Diag.buildReport({ state: r.avr.state, trace: r.log });
  assert.deepEqual(rep.receiver.eiscp.unknown.DIM, { n: 1, v: '01' });
  assert.equal(rep.receiver.eiscp.na.LMD.sent, 'LMD02');
  assert.ok(rep.trace.some((l) => l.includes('eiscpUnknown=DIM01')), 'ligne au journal, donc dans la trace');
  stop(r);
});

/* ---------- 3. Questions eISCP posées par le site ---------- */

test('question eISCP du site (« ?E_DIM ») : seulement « DIMQSTN » part, la réponse est notée et revient dans la trace', async () => {
  const r = await open(createEiscpDevice());
  const before = r.frames.length;
  const res = await r.post('/api/probe', { queries: ['?E_DIM', '?E_ACE'] });
  assert.equal(res.status, 200);
  await until(() => r.avr.state.eiscp?.na?.ACE && r.avr.state.eiscp?.unknown?.DIM, 4000);
  const sent = r.frames.slice(before);
  assert.ok(sent.includes('DIMQSTN') && sent.includes('ACEQSTN'), sent.join(' '));
  assert.ok(sent.every((f) => f.endsWith('QSTN')), `rien d'autre qu'une question : ${sent.join(' ')}`);
  assert.deepEqual(r.avr.state.eiscp.unknown.DIM, { n: 1, v: '01' });
  assert.equal(r.avr.state.eiscp.na.ACE.sent, 'ACEQSTN');
  const got = (text) => r.log.some((l) => l.dir === 'rx' && l.text === text);
  await until(() => got('E_DIM01') && got('E_ACEN/A'), 3000).catch(() => {});
  assert.ok(got('E_DIM01') && got('E_ACEN/A'), r.log.map((l) => l.text).join(' | '));
  stop(r);
});

test('question eISCP : forme stricte (3 lettres ou chiffres), jamais la fiche NRI, rien d\'autre ne part', async () => {
  const k = bridge();
  await k.ready;
  const before = k.sent.length;
  for (const q of ['?E_DI', '?E_DIMX', '?E_dim', '?E_NRI', '?E_PWR01']) k.b.write(`${q}\r`);
  await wait(80);
  assert.deepEqual(k.sent.slice(before), []);
  assert.equal(k.lines.filter((l) => l === 'E04').length, 5);
  k.b.write('?E_ECN\r');
  assert.equal(k.sent.at(-1), 'ECNQSTN');
  k.end();
});

test('question eISCP sur un ampli classique : jamais envoyée, dite non prise en charge', async () => {
  const r = rig({ store: { cfg: { commandDelay: 30 } } });
  r.avr.connect('x', 8102); await r.synced();
  const res = await r.post('/api/probe', { queries: ['?E_DIM', '?P'] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.unsupported, ['?E_DIM']);
  assert.ok(!r.written.some((w) => w.includes('E_')), r.written.join(' '));
  assert.ok(r.written.includes('?P'));
  stop(r);
});

/* ---------- 4. Découverte ---------- */

test('UPnP : Integra reconnu comme Onkyo et Pioneer', () => {
  assert.equal(isPioneer('<root><device><manufacturer>Integra</manufacturer><modelName>DRX-3.4</modelName></device></root>'), true);
  assert.equal(isPioneer('<root><device><manufacturer>ONKYO</manufacturer><modelName>TX-NR656</modelName></device></root>'), true);
  assert.equal(isPioneer('<root><device><manufacturer>Sonos</manufacturer><modelName>One</modelName></device></root>'), false);
});

test('réponse ECN : modèle, port, région ; l\'identifiant (MAC) n\'est pas gardé ; l\'écho de la question est ignoré', () => {
  const body = (b) => frame(`!1${b}\x1a\r\n`);
  assert.deepEqual(parseEcn('192.0.2.9', body('ECNTX-NR656/60128/DX/0009B0123456')), { host: '192.0.2.9', port: 60128, eiscp: true, source: 'ecn', name: 'TX-NR656', model: 'TX-NR656', region: 'DX' });
  assert.equal(parseEcn('192.0.2.9', frame('!xECNQSTN\r')), null);
  assert.equal(parseEcn('192.0.2.9', 'n\'importe quoi'), null);
  assert.ok(!JSON.stringify(parseEcn('192.0.2.9', body('ECNTX-NR656/60128/DX/0009B0123456'))).includes('0009B0'));
});

test('découverte : les récepteurs eISCP qui répondent à « ECNQSTN » sont ajoutés (Node, UDP)', async () => {
  const { ecn } = require('../lib/discovery');
  const srv = dgram.createSocket('udp4');
  const got = [];
  srv.on('message', (msg, rinfo) => {
    got.push(msg.toString('latin1'));
    srv.send(msg, rinfo.port, rinfo.address);   // écho de la question (diffusion reçue par soi-même)
    srv.send(Buffer.from(frame('!1ECNTX-NR656/60128/DX/0009B0123456\x1a\r\n'), 'latin1'), rinfo.port, rinfo.address);
  });
  await new Promise((res) => srv.bind(0, '127.0.0.1', res));
  const list = await ecn({ timeout: 400, target: { address: '127.0.0.1', port: srv.address().port } });
  srv.close();
  assert.ok(got.some((g) => g.includes('!xECNQSTN')) && got.some((g) => g.includes('!pECNQSTN')), got.join(' | '));
  assert.deepEqual(list, [{ host: '127.0.0.1', port: 60128, eiscp: true, source: 'ecn', name: 'TX-NR656', model: 'TX-NR656', region: 'DX' }]);
});

test('découverte commune : les réponses ECN s\'ajoutent à celles d\'UPnP', async () => {
  const r = await discoverWith({ ssdp: async () => [{ host: '192.0.2.5', port: null, source: 'ssdp', name: 'VSX', model: 'VSX-921' }], ecn: async () => [{ host: '192.0.2.9', port: 60128, eiscp: true, source: 'ecn', name: 'TX-NR656', model: 'TX-NR656' }], networks: async () => [], scan: async () => [] });
  assert.deepEqual(r.found.map((d) => d.host).sort(), ['192.0.2.5', '192.0.2.9']);
});

/* ---------- 5. « + » sur un ampli eISCP sans fiche ---------- */

test('ampli eISCP sans fiche : « + » marche à chaque appui (un écho reçu, même tu, en laisse partir un autre)', async () => {
  const dev = createEiscpDevice({ nri: false });
  dev.state.MVL = 0x28;
  const r = await open(dev);
  assert.equal(r.avr.state.volume, null);
  for (let i = 0; i < 3; i++) {
    assert.equal((await r.post('/api/cmd', { name: 'volumeUp' })).status, 200);
    await until(() => dev.state.MVL === 0x29 + i, 3000);
    await wait(120);
  }
  assert.equal(dev.state.MVL, 0x2B);
  stop(r);
});

test('ampli eISCP sans fiche : jamais plus d\'un « + » sans écho', async () => {
  const dev = createEiscpDevice({ nri: false });
  dev.state.MVL = 0x28;
  const r = await open(dev);
  // L'ampli n'écoute plus le volume : aucun écho
  const handle = dev.handle;
  dev.handle = (b) => (b.startsWith('MVL') ? [] : handle(b));
  const eDev = r.raws.at(-1);
  eDev.io = ((df) => (chunk) => df(chunk).flatMap((b) => dev.handle(b)).map((b) => frame(`!1${b}\x1a\r\n`)).join(''))(createDeframer());
  for (let i = 0; i < 6; i++) { await r.post('/api/cmd', { name: 'volumeUp' }); await wait(150); }
  assert.equal(r.frames.filter((f) => f === 'MVLUP').length, 1, r.frames.join(' '));
  stop(r);
});

/* ---------- 6. Preset : niveaux d'enceintes laissés de côté ---------- */

test('preset ILV : niveaux inconnus du preset et de l\'ampli, le bloc ne part pas et la réponse le dit', async () => {
  const data = { levels: [50, null, 50, 50, 50, 50, 50, 50, 50] };
  assert.equal(levelsSkipped(data, { levelsMode: 'ILV', currentLevels: null }), true);
  assert.equal(levelsSkipped(data, { levelsMode: 'ILV', currentLevels: [50, 50, 50, 50, 50, 50, 50, 50, 50] }), false);
  assert.equal(levelsSkipped({ volume: 80 }, { levelsMode: 'ILV' }), false);
  assert.ok(!buildCommands(data, { levelsMode: 'ILV' }).some((c) => c.endsWith('ILV')));
  const store = { cfg: { commandDelay: 30 }, presets: [] };
  const r = rig({ store });
  r.avr.connect('x', 8102); await r.synced();
  r.avr.state.levels = null;
  await r.post('/api/presets', { name: 'Soir', data });
  const res = await r.post(`/api/presets/${store.presets[0].id}/apply`, {});
  assert.equal(res.status, 200);
  assert.equal(res.body.levelsSkipped, true);
  stop(r);
});

test('preset : niveaux laissés de côté, le message le dit (traduit)', async () => {
  const { load, tick } = require('./_dom');
  const answer = async (path) => ({ ok: true, status: 200, json: async () => (/\/apply$/.test(String(path)) ? { ok: true, sent: ['01FN'], complete: true, levelsSkipped: true } : {}) });
  const L = load(['core.js', 'diag.js', 'view-more.js'], { extra: { fetch: answer } });
  L.run(`App.status = 'connected'; App.state = { volume: 100, mute: false, names: {} }; globalThis.__toasts = []; App.toast = (t, err) => { __toasts.push([t, !!err]); };`);
  L.run(`applyPreset(${JSON.stringify({ id: 'p1', name: 'Soir', data: { levels: [50, null, 50, 50, 50, 50, 50, 50, 50] } })})`);
  await tick();
  assert.deepEqual(JSON.parse(L.run('JSON.stringify(__toasts)')), [["« Soir » appliqué, sauf les niveaux des enceintes : l'ampli n'a pas dit tous ses niveaux.", true]]);
  const en = require('../i18n/en.json');
  assert.ok(en["« {} » appliqué, sauf les niveaux des enceintes : l'ampli n'a pas dit tous ses niveaux."], 'traduit');
});
