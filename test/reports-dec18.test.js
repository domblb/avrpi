'use strict';
// Rapports du 17 et du 18 décembre 2026 (appli 1.5.5).
// SC-LX87 (« Klangregelung zeigt immer starke Bass Anhebung. Wenn man sie gerade zieht springt sie nach 2, 3 sek
// zurück ») : l'ampli était resté dans son menu de réglage (System Setup › Input Setup, renommage d'une entrée), affiché
// « FL03… » sur son afficheur pendant vingt minutes. Il refusait alors graves, aigus, tonalité, égaliseur, niveaux et mode
// d'écoute (« E02 ») ; le volume passait. L'appli renvoyait chaque consigne jusqu'à quatre fois (« 06BA » 29 fois), puis
// le curseur revenait à la valeur de l'ampli (+5 dB, celle de cette entrée) sans rien dire : le refus n'allait qu'au
// journal, en « indisponible pour l'instant ». La même entrée refusée menu ouvert était acceptée 22 s plus tard, menu fermé.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { parseLine, applyEvent, newState } = require('../lib/protocol');
const { load, tick } = require('./_dom');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };
const hex = (s) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
// Afficheur du SC-LX87 relevé dans les rapports : 03 = menu, 02 = affichage ordinaire
const MENU_TOP = `FL03${hex('4b.Input Setup')}`;
const MENU_ITEM = `FL03${hex('Inp \x09DVD & MD\x0A')}`;
const TONE_READOUT = `FL03${hex('TONE  \x09  ON  \x0A')}`;
const STEREO = `FL02${hex('    STEREO    ')}`;

function make(t, intercept = () => null) {
  const dev = createDevice({ demo: true, profile: 'mid' });
  const written = [], net = { sock: null };
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => { net.sock = this; this.emit('connect'); }, 5); }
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
  const push = (...lines) => net.sock.emit('data', lines.map((l) => l + '\r\n').join(''));
  return { avr, dev, written, push };
}
const synced = (avr) => until(() => avr.status === 'connected' && avr.state.model && avr.state.power != null && !avr.lowQueue.length && !avr.timer && !avr.refreshing);

test('afficheur : le drapeau « 03 » (menu de l\'ampli) est lu avec le texte', () => {
  assert.deepEqual(parseLine(MENU_TOP), { path: 'display', value: '4b.Input Setup', menu: true });
  assert.deepEqual(parseLine(STEREO), { path: 'display', value: 'STEREO' });
  const s = newState();
  applyEvent(s, parseLine(MENU_ITEM));
  assert.equal(s.displayMenu, true);
  applyEvent(s, parseLine(STEREO));
  assert.equal(s.displayMenu, false);
});

test('menu de réglage de l\'ampli ouvert (entrée numérotée) : E02 dit aussitôt comme tel, la consigne ne repart pas', async (t) => {
  const { avr, written, push } = make(t, (c) => (/^\d\dBA$|^\dTO$/.test(c) ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  push(MENU_TOP);
  await until(() => avr.state.displayMenu === true, 500);
  avr.send('06BA');
  await until(() => rejected.length === 1, 1500);
  avr.send('0TO');
  await until(() => rejected.length === 2, 1500);
  await wait(1200);
  assert.deepEqual(rejected, [{ cmd: '06BA', code: 'E02', menu: true }, { cmd: '0TO', code: 'E02', menu: true }]);
  assert.equal(written.filter((c) => c === '06BA').length, 1);
  assert.equal(written.filter((c) => c === '0TO').length, 1);
});

test('liaison ouverte ampli déjà dans un sous-menu (« Inp ◀DVD & MD▶ » resté affiché) : reconnu passé quelques secondes', async (t) => {
  const { avr, written, push } = make(t, (c) => (c === '06BA' ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  avr.menuMs = 300;
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  push(MENU_ITEM);
  await wait(400);
  push(MENU_ITEM);   // même texte redit (réponse à « ?FL ») : le menu est toujours là, pas un nouvel affichage
  avr.send('06BA');
  await until(() => rejected.length === 1, 1500);
  await wait(1200);
  assert.deepEqual(rejected.map(({ cmd, code, menu }) => ({ cmd, code, menu })), [{ cmd: '06BA', code: 'E02', menu: true }]);
  assert.equal(written.filter((c) => c === '06BA').length, 1);
});

test('réglage affiché un instant après une consigne (« TONE ON », menu des paramètres audio) : pas pris pour le menu', async (t) => {
  let n = 0;
  const { avr, written, push } = make(t, (c) => (c === '03BA' && n++ < 1 ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  avr.menuMs = 300;
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  push('APA', TONE_READOUT);
  await until(() => avr.state.displayMenu === true, 500);
  await wait(400);   // plus longtemps que menuMs : c'est « APA » qui dit que ce n'est pas le menu de réglage
  avr.send('03BA');
  await until(() => written.filter((c) => c === '03BA').length === 2, 2000);
  await wait(200);
  assert.deepEqual(rejected, [], 'reposée comme un refus passager');
});

test('menu refermé (affichage ordinaire revenu) : un E02 est de nouveau traité comme passager', async (t) => {
  let n = 0;
  const { avr, written, push } = make(t, (c) => (c === '05FN' && n++ < 1 ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  push(MENU_TOP, STEREO);
  await until(() => avr.state.displayMenu === false, 500);
  avr.send('05FN');
  await until(() => written.filter((c) => c === '05FN').length === 2, 2000);
  await wait(200);
  assert.deepEqual(rejected, []);
});

test('relance déjà prévue quand le menu s\'ouvre : abandonnée et le refus est dit avec le menu', async (t) => {
  const { avr, written, push } = make(t, (c) => (c === '07BA' ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('07BA');
  await until(() => written.filter((c) => c === '07BA').length === 1, 1000);
  await wait(40);
  push(MENU_TOP);   // menu ouvert sur l'ampli avant la relance (500 ms après le refus)
  await until(() => rejected.length === 1, 2000);
  await wait(800);
  assert.deepEqual(rejected, [{ cmd: '07BA', code: 'E02', menu: true }]);
  assert.equal(written.filter((c) => c === '07BA').length, 1);
});

// Écran : le refus menu ouvert est dit tout de suite (pas seulement au journal), avec la façon d'en sortir
function screen() {
  const handlers = {};
  function EventSource() { this.addEventListener = (type, f) => { handlers[type] = f; }; }
  const L = load(['core.js'], { extra: { EventSource } });
  const toasts = [];
  L.run('App.status = \'connected\'; App.state = { model: \'SC-LX87\', display: \'Inp  DVD & MD\', displayMenu: true, params: { SSA: 0 } };');
  L.ctx.__toast = (m, err) => toasts.push([m, !!err]);
  L.run('App.toast = __toast; connectSSE();');
  const fire = (r) => handlers.rejected({ data: JSON.stringify(r) });
  return { L, App: L.run('App'), fire, toasts };
}

test('écran : réglage refusé menu de l\'ampli ouvert : message visible et conseil pour fermer le menu', async () => {
  const { App, fire, toasts } = screen();
  fire({ cmd: '06BA', code: 'E02', menu: true });
  await tick(20);
  const e = App.journal.list()[0];
  assert.equal(e.title, 'Le menu de réglage du récepteur est ouvert');
  assert.match(e.advice, /HOME MENU/);
  assert.deepEqual(toasts, [['Le menu de réglage du récepteur est ouvert', true]]);
  // Un curseur qu'on déplace donne plusieurs refus : un seul message à l'écran
  fire({ cmd: '05BA', code: 'E02', menu: true });
  await tick(20);
  assert.equal(toasts.length, 1);
});

test('écran : refus ordinaire (sans menu) : au journal, et dit une fois (le curseur n\'envoie plus rien, voir reports-dec21)', async () => {
  const { App, fire, toasts } = screen();
  fire({ cmd: '06BA', code: 'E02' });
  await tick(20);
  assert.equal(App.journal.list()[0].title, '« Graves » indisponible pour l\'instant');
  fire({ cmd: '05BA', code: 'E02' });
  assert.deepEqual(toasts, [['« Graves » indisponible pour l\'instant', true]]);
});

// SC-1227 en PLII Music (le seul mode où Center Width s'applique) : « 3ATP », « 4ATP »… « 7ATP » tous refusés « E06 »
// (valeur invalide) ; VSX-923 : « 3ATP » → E06. Tous les modèles des rapports répondent « ATP03 » : la consigne est
// écrite sur deux chiffres, comme la réponse (et comme ATS, ATT, ATR).
test('Center Width (ATP) : écrit sur deux chiffres, comme l\'ampli le donne', () => {
  const { paramCommand } = require('../lib/protocol');
  assert.equal(paramCommand('ATP', 3), '03ATP');
  assert.equal(paramCommand('ATP', 7), '07ATP');
  assert.deepEqual(parseLine('ATP03'), { path: 'params.ATP', value: 3 });
});
