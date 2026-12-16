'use strict';
// Correctif 1.5.6, pont eISCP : prise muette, fiche NRI tardive, entrées des zones 2 et 3, tonalité de la zone 2.
// Aucun réseau ni matériel : prise simulée en mémoire.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { EiscpBridge, frame, createDeframer, toLatin1 } = require('../lib/eiscp');
const { nriXml } = require('../lib/fake-eiscp');
const { parseLine, applyEvent, newState } = require('../lib/protocol');
const { rig, stop, wait, until, createEiscpDevice } = require('./_rig');
const { load } = require('./_dom');

// Pont seul derrière une prise simulée, horloge simulée
function bridge(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const sent = [], out = [], infos = [], df = createDeframer();
  class Raw extends EventEmitter {
    setEncoding() {} setTimeout() {} destroy() {}
    write(d) { sent.push(...df(typeof d === 'string' ? d : d.toString('latin1'))); }
  }
  const b = new EiscpBridge(() => new Raw(), 'x');
  let connected = false;
  b.on('connect', () => { connected = true; });
  b.on('data', (d) => out.push(...d.split('\r\n').filter(Boolean)));
  b.on('info', (l) => infos.push(l));
  const tick = (ms) => t.mock.timers.tick(ms);
  const rx = (body) => { b.raw.emit('data', frame(`!1${body}\x1a\r\n`)); tick(1); };
  const say = (c) => { b.write(`${c}\r`); tick(1); };
  b.raw.emit('connect');
  return { b, sent, out, infos, tick, rx, say, connected: () => connected };
}

test('prise muette : en attente après 3 s sans trame réelle, délai de la première trame noté ensuite', (t) => {
  const k = bridge(t);
  k.tick(3000); k.tick(1);
  assert.equal(k.connected(), false);
  assert.ok(k.sent.includes('PWRQSTN'));
  assert.equal(k.b.realAt, 0, 'repère et réponses du pont ne sont pas des trames de l\'ampli');
  assert.ok(k.infos.some((l) => /^eiscpFirstFrame=none waitedMs=3000$/.test(l)), k.infos.join(' | '));
  k.tick(500); k.rx('PWR01');
  assert.ok(k.b.realAt > 0);
  assert.equal(k.connected(), true);
  assert.ok(k.out.includes('EISCP1'));
  assert.ok(k.infos.includes('eiscpFirstFrameMs=3501 code=PWR'), k.infos.join(' | '));
  k.rx('MVL20');
  assert.equal(k.infos.filter((l) => l.startsWith('eiscpFirstFrameMs=')).length, 1, 'noté une seule fois');
});

test('Avr : prise eISCP muette ni « entendue » ni vivante, ampli sans NRI qui répond à PWR entendu', async (t) => {
  const mute = rig({ eiscpDev: { stream: () => () => '' } });
  t.after(() => stop(mute));
  mute.avr.gapMs = 5; mute.avr.connect('x', 60128);
  await wait(3600);
  assert.equal(mute.avr.status, 'connecting');
  assert.equal(!!mute.avr.heard, false, 'zéro octet reçu de l\'ampli');
  assert.equal(mute.avr.wanted, true, 'reconnexion toujours demandée');

  const r = rig({ eiscpDev: createEiscpDevice({ nri: false }) });
  t.after(() => stop(r));
  const log = []; r.avr.on('linkInfo', (l) => log.push(l));
  r.avr.gapMs = 5; r.avr.connect('x', 60128); await r.synced();
  assert.equal(r.avr.heard, true);
  assert.equal(r.avr.state.power, true);
  assert.ok(log.some((l) => /^eiscpFirstFrameMs=\d+ code=[A-Z0-9]{3}$/.test(l)), log.join(' | '));
});

test('fiche NRI tardive : identité, noms d\'entrées, présélections, entrées par zone et zone 3 redits', (t) => {
  const k = bridge(t);
  k.tick(3001); k.rx('PWR01');
  k.say('?RGB29'); k.say('?RGD');
  assert.ok(k.out.includes('RGB290AUX') && k.out.includes('RGD<eISCP/eISCP>'), k.out.join(' | '));
  k.out.length = 0; k.sent.length = 0;
  k.rx(`NRI${toLatin1(nriXml({ 3: { value: 1, volmax: 82, volstep: 0 } }))}`);
  for (const l of ['RGD<VSX-LX303/eISCP>', 'SSI"1050-6000-3070-0010"', 'SSOSalon LX303', 'RGB290', 'RGB050TV', 'RGB250BD/DVD', 'TQA1"France Inter"',
    'EISCPZI2010206101725263349', 'EISCPZI3']) assert.ok(k.out.includes(l), `${l} : ${k.out.join(' | ')}`);
  for (const q of ['MVLQSTN', 'ZVLQSTN', 'VL3QSTN', 'ZPWQSTN', 'PW3QSTN', 'MT3QSTN', 'SL3QSTN']) assert.ok(k.sent.includes(q), `${q} : ${k.sent.join(' ')}`);
  // Lignes de l'appli : le modèle et la zone 3 prennent la place des valeurs supposées
  const s = newState();
  for (const l of k.out) applyEvent(s, parseLine(l));
  assert.equal(s.model, 'VSX-LX303');
  assert.equal(s.names['29'], '', 'entrée absente de la fiche effacée');
  assert.deepEqual(s.zoneInputs.z2, ['01', '02', '06', '10', '17', '25', '26', '33', '49']);
  assert.deepEqual(s.zoneInputs.z3, [], 'sélecteurs de cette fiche sans le bit 04 : l\'interface ne propose aucune entrée');
});

test('fiche tardive sans zone 2 : la zone 2 supposée redevient inconnue', (t) => {
  const k = bridge(t);
  k.tick(3001); k.rx('PWR01');
  k.rx(`NRI${toLatin1(nriXml({ 2: { value: 0 } }))}`);
  assert.ok(k.out.includes('EISCPZ2-'), k.out.join(' | '));
  assert.ok(!k.out.some((l) => l.startsWith('EISCPZI2')));
  const s = newState(); s.z2.power = false;
  applyEvent(s, parseLine('EISCPZ2-'));
  assert.equal(s.z2.power, null);
});

test('fiche dès la connexion : entrées des zones 2 et 3 d\'après les masques de sélecteurs', (t) => {
  const k = bridge(t);
  k.rx(`NRI${toLatin1(nriXml())}`); k.tick(1);
  assert.ok(k.out.includes('EISCPZI2010206101725263349'), k.out.join(' | '));
  assert.ok(!k.out.some((l) => l.startsWith('EISCPZI3')), 'zone 3 absente de la fiche');
});

test('tonalité zone 2 : pas de ZGA1 inventé, ZTN codé et décodé sur ±10 dB', (t) => {
  const k = bridge(t);
  k.tick(3001); k.rx('PWR01'); k.out.length = 0;
  k.say('?ZGA');
  assert.ok(k.sent.includes('ZTNQSTN'));
  k.say('1ZGA'); k.say('0ZGA');
  assert.ok(!k.out.includes('ZGA1'), k.out.join(' | '));
  assert.deepEqual(k.out, ['E04', 'E04']);
  k.rx('ZTNB+4T-A');
  assert.deepEqual(k.out.slice(2), ['ZGA1', 'ZGB54', 'ZGC40']);
  const s = newState();
  for (const l of k.out.slice(2)) applyEvent(s, parseLine(l));
  assert.deepEqual([s.z2.tone, s.z2.bass, s.z2.treble, s.z2.toneScale], [true, 4, -10, 'fy13']);
  k.sent.length = 0;
  for (const c of ['50ZGB', '53ZGB', '47ZGC', '60ZGB', '40ZGC', '04ZGB', '06ZGC']) k.say(c);
  assert.deepEqual(k.sent, ['ZTNB00', 'ZTNB+3', 'ZTNT-3', 'ZTNB+A', 'ZTNT-A', 'ZTNB+2', 'ZTNT00']);
  k.out.length = 0; k.rx('ZTNN/A');
  assert.deepEqual(k.out, ['E02'], 'tonalité refusée : rien d\'inventé');
});

test('moteur : tonalité zone 2 jamais lue, 0 et ±3 dB envoyés tels quels', async (t) => {
  const r = rig({ eiscpDev: createEiscpDevice() });
  t.after(() => stop(r));
  r.avr.gapMs = 5; r.avr.connect('x', 60128); await r.synced();
  assert.equal(r.avr.state.z2.tone, null, 'ampli sans ZTN : pas de tonalité annoncée');
  const start = r.frames.length;
  for (const arg of [0, 3, -3]) { await r.post('/api/cmd', { name: 'z2BassSet', arg }); await wait(60); }
  const sets = () => [...new Set(r.frames.slice(start).filter((f) => f.startsWith('ZTNB')))].sort();
  await until(() => sets().length >= 3, 3000);
  assert.deepEqual(sets(), ['ZTNB+3', 'ZTNB-3', 'ZTNB00']);
});

test('interface : menus des zones 2 et 3 d\'après la fiche, repli sur la liste Pioneer sinon', () => {
  const l = load(['core.js', 'view-home.js']);
  const z2 = l.run("App.state={names:{'05':'TV','25':'BD','01':'CD','23':'HDMI 5'},zoneInputs:{z2:['25','01'],z3:['01']}};zoneInputs('z2')");
  assert.deepEqual([...z2], ['01', '25']);
  assert.deepEqual([...l.run("zoneInputs('z3')")], ['01']);
  const old = l.run("App.state={names:{'05':'TV','01':'CD','10':'VIDEO'}};zoneInputs('z2')");
  assert.deepEqual([...old], ['01', '05', '10']);
});
