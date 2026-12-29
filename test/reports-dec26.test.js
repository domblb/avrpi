'use strict';
// Rapports du 23 au 26 décembre 2026 (applis 1.5.5 et 1.5.6).
// VSX-1122 et VSX-80 : une consigne partie pendant la lecture initiale recevait l'erreur d'une question de fond (« PO » →
// E04 alors que l'ampli s'allume, « SW_55CLV » → E06 juste avant son écho).
// VSX-LX105 (eISCP) : « Courbe X » proposée et envoyée (« 0SST » → E04) à un ampli qui n'a pas ce réglage.
// VSX-935 (eISCP) : un propriétaire demande à voir le signal audio et vidéo reçu.
const test = require('node:test');
const assert = require('node:assert/strict');
const { rig, stop, wait, until, createEiscpDevice } = require('./_rig');
const { parseLine, applyEvent, newState } = require('../lib/protocol');
const { load } = require('./_dom');

function screen() {
  const handlers = {}, toasts = [];
  const L = load(['core.js'], { extra: { EventSource: function () { this.addEventListener = (e, f) => { handlers[e] = f; }; }, __toast: (t) => toasts.push(t) } });
  L.run("App.state = { model: 'VSX-1122', params: {}, names: {} }; App.meta.modes = { '0016': 'PRO LOGIC2 GAME' };");
  L.run('App.toast = __toast; App.render = () => {}; connectSSE();');
  return { App: L.run('App'), toasts, fire: (r) => handlers.rejected({ data: JSON.stringify(r) }) };
}

test('lecture en cours : un refus qui répond peut-être à une question ne masque pas un mode et ne va pas au journal', () => {
  const { App, toasts, fire } = screen();
  App.reading = true;
  fire({ cmd: '0016SR', code: 'E06' });
  fire({ cmd: 'PO', code: 'E04' });
  fire({ cmd: 'SW_55CLV', code: 'E06' });
  assert.deepEqual([...App.unsupported('SR')], []);
  assert.equal(App.journal.list().length, 0);
  assert.deepEqual(toasts, []);
});

test('lecture en cours : un refus sûr compte toujours ; lecture finie, comme avant', () => {
  const { App, fire } = screen();
  App.reading = true;
  fire({ cmd: '0016SR', code: 'E06', sure: true });
  assert.deepEqual([...App.unsupported('SR')], [16]);
  App.reading = false;
  fire({ cmd: '0013SR', code: 'E06' });
  assert.deepEqual([...App.unsupported('SR')].sort(), [13, 16]);
  fire({ cmd: 'PO', code: 'E04' });
  assert.equal(App.journal.list().length, 3);
});

test('Courbes 3D : la courbe X n\'est proposée que si l\'ampli a répondu à « ?SST »', () => {
  const L = load(['core.js', 'curves.js']);
  L.run("App.meta.params = { SST: { label: 'Courbe X', type: 'range', min: -3, max: 0, step: 0.5, codeStep: -0.5 } };");
  const card = L.run('CurvesCard()'), chip = L.find(card.el, (d) => d.a['data-l'] === 'x' || d.p.textContent === 'Courbe X');
  const box = L.find(card.el, (d) => d.kids.includes(chip));
  box._.p.querySelector = () => chip; box._.p.querySelectorAll = () => [];
  card.update({ params: {} });
  assert.equal(chip._.p.hidden, true);
  card.update({ params: { SST: 0 } });
  assert.equal(chip._.p.hidden, false);
});

test('eISCP : signal audio et vidéo reçu lu sur l\'ampli', async () => {
  const eiscpDev = createEiscpDevice(), r = rig({ eiscpDev });
  try {
    r.avr.connect('demo', 60128);
    await until(() => r.avr.state.signalAudio);
    assert.equal(r.avr.state.signalAudio, 'Dolby Digital · 48 kHz · 5.1 ch');
    await until(() => r.avr.state.signalVideo);
    assert.equal(r.avr.state.signalVideo, '1920 x 1080p 60 Hz');
    assert.equal(r.avr.state.audio, null);   // pas la disposition des enceintes d'un « ?AST »
  } finally { stop(r); }
});

test('signal eISCP : champs vides retirés, plus de signal, texte nettoyé', () => {
  const s = newState(), say = (l) => applyEvent(s, parseLine(l));
  say('EISCPSA|PCM|44.1 kHz|2.0 ch'); assert.equal(s.signalAudio, 'PCM · 44.1 kHz · 2.0 ch');
  say('EISCPSA||44.1 kHz|'); assert.equal(s.signalAudio, '44.1 kHz');
  say('EISCPSA|||'); assert.equal(s.signalAudio, null);
  say('EISCPSV|'); assert.equal(s.signalVideo, null);
});

test('signal eISCP : un ampli qui ne le donne pas (« N/A ») ne produit pas de refus', async () => {
  const eiscpDev = createEiscpDevice(); eiscpDev.state.IFA = null;
  const r = rig({ eiscpDev }), refused = [];
  r.avr.on('rejected', (x) => refused.push(x));
  try {
    r.avr.connect('demo', 60128);
    await until(() => r.avr.state.signalVideo);
    assert.equal(r.avr.state.signalAudio, null);
    assert.deepEqual(refused, []);
  } finally { stop(r); }
});

test('journal : touches de lecture et touches de menu nommées, plus de code brut', () => {
  const { rejectedWhat } = require('../public/journal.js');
  for (const [cmd, label] of [['10BT', 'Lecture'], ['10NW', 'Lecture'], ['00IP', 'Lecture'], ['APA', 'Paramètres audio'], ['VPA', 'Paramètres vidéo'], ['HPA', 'Sortie HDMI'], ['CLC', 'Sélection du canal']])
    assert.deepEqual(rejectedWhat({ cmd, code: 'E04' }), { label }, cmd);
});

// SC-LX88 : TUNER touché dix-sept fois depuis l'accueil, « rappeler une station mémorisée » demandé en note
test('accueil : tuner en écoute, un bouton mène à l\'écran Radio', () => {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-home.js'], { extra: { Option: function () { return {}; } } });
  const App = L.run('App'), shown = [];
  App.show = (n) => shown.push(n);
  const home = App.views.home, s = { ...newState(), power: true, input: '02', model: 'SC-LX88', tuner: { band: 'FM', freq: 89.3, preset: 'A06', names: {} } };
  App.state = s; home.update(s);
  const btn = L.find(home.el, (d) => d.tag === 'button' && d.p.textContent === 'Radio');
  assert.ok(btn, 'bouton présent');
  assert.equal(btn._.p.hidden, false);
  btn.fire('click'); assert.deepEqual(shown, ['radio']);
  home.update({ ...s, input: '04' }); assert.equal(btn._.p.hidden, true);
  home.update({ ...s, power: false }); assert.equal(btn._.p.hidden, true);
});

test('signal eISCP : relu toutes les 30 s ampli allumé, jamais en veille ni sur un ampli qui ne le donne pas', async () => {
  const eiscpDev = createEiscpDevice(), r = rig({ eiscpDev }), asked = () => r.frames.filter((f) => /IFAQSTN/.test(f)).length;
  try {
    r.avr.connect('demo', 60128);
    await until(() => r.avr.state.signalAudio); await r.synced();
    eiscpDev.state.IFA = 'HDMI 1,PCM,44.1 kHz,2.0 ch,Stereo,2.1 ch,';
    const n = asked();
    r.avr._watchdog(); r.avr._watchdog();
    await until(() => r.avr.state.signalAudio === 'PCM · 44.1 kHz · 2.0 ch', 3000);
    assert.equal(asked(), n + 1, 'une question pour deux passages');
    r.avr.state.power = false;
    r.avr._watchdog(); r.avr._watchdog(); await wait(400);
    assert.equal(asked(), n + 1, 'rien en veille');
  } finally { stop(r); }
  const mute = createEiscpDevice(); mute.state.IFA = null; mute.state.IFV = null;
  const q = rig({ eiscpDev: mute });
  try {
    q.avr.connect('demo', 60128); await q.synced();
    const before = q.frames.length;
    q.avr._watchdog(); q.avr._watchdog(); await wait(400);
    assert.deepEqual(q.frames.slice(before), []);
  } finally { stop(q); }
});
