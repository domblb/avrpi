'use strict';
// Rapports du 19 et du 20 décembre 2026 (appli 1.5.5).
// VSX-1123 et VSX-80 : l'ampli donne un nom à des entrées qu'il n'a pas (« ?RGB00 » → PHONO, « ?RGB12 » → MULTI CH IN,
// « ?RGB03 » → CD-R/TAPE) ; l'appli les proposait, l'ampli les refusait (« 00FN » et « 12FN » → E03, « 03FN » → E06).
// VSX-1123 : « 53FN » (Spotify) refusé « E02 » : l'entrée ne s'ouvre que depuis l'appli Spotify (Spotify Connect).
// L'appli renvoyait chaque appui quatre fois (15 écritures refusées en quelques secondes), puis « indisponible ».
// VSX-80 : mode Pro Logic refusé (« 0013SR » → E02) avec une source multicanal : le bouton « Passer en mode Film » de
// la carte Voix et basses doit choisir un mode qui va avec le signal.
// VSX-1123 : seize connexions ratées en vingt minutes, « ne répond pas comme un récepteur Pioneer », sans trace de ce que
// le test des ports avait trouvé : le journal garde maintenant ce constat (sans adresse).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { EmphasisCore } = require('../public/emphasis');
const { load, tick } = require('./_dom');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };

function make(t, intercept = () => null) {
  const dev = createDevice({ demo: true, profile: 'mid' });
  const written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      const lines = intercept(cmd) || dev.handle(cmd);
      setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 3);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.retryMs = 20;
  t.after(() => avr.disconnect());
  return { avr, written };
}
const synced = (avr) => until(() => avr.status === 'connected' && avr.state.model && avr.state.power != null && !avr.lowQueue.length && !avr.timer && !avr.refreshing);

function screen(model = 'VSX-1123') {
  const handlers = {};
  function EventSource() { this.addEventListener = (type, f) => { handlers[type] = f; }; }
  const L = load(['core.js'], { extra: { EventSource } });
  const toasts = [];
  L.run(`App.status = 'connected'; App.meta.inputs = { '00': 'PHONO', '01': 'CD', '03': 'CD-R/TAPE', '04': 'DVD', '53': 'SPOTIFY' };
    App.state = { model: '${model}', input: '04', params: { SSA: 0 }, names: { '00': 'PHONO', '01': 'CD', '03': 'CD-R/TAPE', '04': 'DVD', '53': 'SPOTIFY' } };`);
  L.ctx.__toast = (m, err) => toasts.push([m, !!err]);
  L.run('App.toast = __toast; App.render = () => {}; connectSSE();');
  const fire = (r) => handlers.rejected({ data: JSON.stringify(r) });
  return { L, App: L.run('App'), fire, toasts };
}

test('entrée refusée comme inconnue (E03, E06) : retirée de la liste pour ce modèle, et dit une fois', async () => {
  const { App, fire, toasts } = screen();
  fire({ cmd: '00FN', code: 'E03', sure: true });
  fire({ cmd: '03FN', code: 'E06', sure: true });
  await tick(20);
  assert.deepEqual([...App.inputIds()], ['01', '04', '53']);
  assert.equal(App.journal.list()[0].title, "L'entrée « CD-R/TAPE » n'existe pas sur ce modèle");
  assert.equal(toasts.length, 2);
  // Retenu pour ce modèle seulement
  App.state.model = 'VSX-923';
  assert.deepEqual([...App.inputIds()], ['00', '01', '03', '04', '53']);
});

test('entrée refusée sans certitude (réponse peut-être à une autre question) : gardée', async () => {
  const { App, fire } = screen();
  fire({ cmd: '00FN', code: 'E03' });
  await tick(20);
  assert.deepEqual([...App.inputIds()], ['00', '01', '03', '04', '53']);
});

test('entrée « pour l\'instant » indisponible (E02) : gardée', async () => {
  const { App, fire } = screen();
  fire({ cmd: '04FN', code: 'E02', sure: true });
  await tick(20);
  assert.ok(App.inputIds().includes('04'));
});

test('Spotify refusé (E02) : explique Spotify Connect, l\'entrée reste', async () => {
  const { App, fire } = screen();
  fire({ cmd: '53FN', code: 'E02', sure: true });
  await tick(20);
  const e = App.journal.list()[0];
  assert.equal(e.title, 'Spotify se lance depuis l\'appli Spotify');
  assert.match(e.advice, /Spotify Connect/);
  assert.ok(App.inputIds().includes('53'));
});

test('Spotify refusé (E02) : pas renvoyé quatre fois', async (t) => {
  const { avr, written } = make(t, (c) => (c === '53FN' ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('53FN');
  await until(() => rejected.length === 1, 1500);
  await wait(400);
  assert.equal(written.filter((c) => c === '53FN').length, 1);
  assert.equal(rejected[0].code, 'E02');
});

test('bouton Film : avec une source multicanal, un mode qui va avec le signal', () => {
  const names = { '0001': 'STEREO', '0006': 'AUTO SURROUND', '0010': 'STANDARD', '0013': 'PRO LOGIC2 MOVIE' };
  const ids = Object.keys(names);
  assert.equal(EmphasisCore.filmMode(ids, names), '0013');
  // Pro Logic et Standard réservés aux sources 2 canaux : écartés par l'appelant, Auto Surround reste
  assert.equal(EmphasisCore.filmMode(ids, names, (id) => !['0010', '0013'].includes(id)), '0006');
});

test('connexion ratée : le journal garde le constat du test des ports, sans adresse', () => {
  const { Diag } = { Diag: require('../public/journal') };
  const s = Diag.diagText({ verdict: 'mute', host: '192.168.1.20', ports: [{ port: 23, state: 'refused' }, { port: 8102, state: 'open', silent: true }, { port: 60128, state: 'timeout' }] });
  assert.equal(s, 'mute · 23 refused · 8102 open, silent · 60128 timeout');
  assert.doesNotMatch(s, /192\.168/);
  assert.equal(Diag.diagText(null), '');
});

// Accueil : les zones éteintes n'y figuraient pas (la carte rapide n'apparaît qu'une zone allumée) ; il fallait passer par
// « Plus › Zones ». Une ligne « Zones » donne un bouton par zone que l'ampli possède, pour l'allumer ou l'éteindre.
function home() {
  const L = load(['core.js', 'view-home.js'], { extra: { Option: function (text, value) { this.text = text; this.value = value; } } });
  const strip = L.run('__strip = ZoneStrip(); __strip');
  const cmds = () => L.calls.filter((c) => c.path === '/api/cmd').map((c) => c.body.name);
  const set = (s) => { L.run(`App.state = ${JSON.stringify(s)}; __strip.update(App.state)`); };
  return { L, strip, cmds, set };
}
const zst = (z2, z3, hdz) => ({ power: true, names: {}, z2: { power: z2 }, z3: { power: z3 }, hdz: { power: hdz } });

test('Accueil : une ligne « Zones » avec un bouton par zone présente, allumée ou non', () => {
  const { L, strip, set } = home();
  set(zst(true, false, null));
  assert.equal(strip.el._.p.hidden, false);
  const btns = L.all(strip.el).filter((e) => e._.tag === 'button' && e._.a['data-zone']);
  assert.deepEqual(btns.filter((b) => !b._.p.hidden).map((b) => b._.a['data-zone']), ['z2', 'z3']);
  const z2 = btns.find((b) => b._.a['data-zone'] === 'z2');
  assert.equal(z2._.a['aria-pressed'], 'true');
  assert.equal(btns.find((b) => b._.a['data-zone'] === 'z3')._.a['aria-pressed'], 'false');
});

test('Accueil : un appui sur une zone l\'allume ou l\'éteint', async () => {
  const { L, strip, cmds, set } = home();
  set(zst(true, false, false));
  const btn = (id) => L.all(strip.el).find((e) => e._.tag === 'button' && e._.a['data-zone'] === id);
  btn('z3').fire('click'); btn('z2').fire('click'); btn('hdz').fire('click');
  await tick(10);
  assert.deepEqual(cmds(), ['z3PowerOn', 'z2PowerOff', 'hdzPowerOn']);
});

test('Accueil : ampli sans zone (ou pas encore lu) : pas de ligne « Zones »', () => {
  const { strip, set } = home();
  set(zst(null, null, null));
  assert.equal(strip.el._.p.hidden, true);
});

test('Accueil : la HDZone allumée a aussi sa carte rapide', () => {
  const L = load(['core.js', 'view-home.js'], { extra: { Option: function (text, value) { this.text = text; this.value = value; } } });
  const c = L.run("__c = ZoneQuickCard(Zones.def('hdz')); App.state = { names: { '25': 'BD' }, hdz: { power: true, volume: 40, mute: false, input: '25' } }; __c.update(App.state); __c");
  assert.equal(c.el._.p.hidden, false);
});
