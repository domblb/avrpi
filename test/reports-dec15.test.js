'use strict';
// Rapports du 13 au 15 décembre 2026 (appli 1.5.4). Un SC-LX56 avait la tonalité contournée (« TO0 ») : l'utilisateur
// a monté les graves, l'ampli a répondu « E02 » en affichant « NOT AVAILABLE ». L'appli a renvoyé la consigne quatre
// fois (cinq écritures refusées en cinq secondes), et le refus n'a été dit qu'à la fin.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { load, tick } = require('./_dom');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };
const hex = (s) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
const NOT_AVAILABLE = `FL02${hex('NOT AVAILABLE ')}`;

function make(intercept = () => null) {
  const dev = createDevice({ demo: true, profile: 'mid' });
  const written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      const lines = intercept(cmd) || dev.handle(cmd);
      setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 5);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5;
  return { avr, dev, written };
}
const synced = (avr) => until(() => avr.status === 'connected' && avr.state.model && !avr.lowQueue.length && !avr.timer);

test('E02 avec « NOT AVAILABLE » sur l\'afficheur : refus dit aussitôt, la consigne ne repart pas', async () => {
  // Comme le SC-LX56 : l'afficheur arrive juste après l'erreur, ou juste avant
  const { avr, written } = make((c) => (c === '01BA' ? ['E02', NOT_AVAILABLE] : c === '02TR' ? [NOT_AVAILABLE, 'E02'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('01BA');
  await until(() => rejected.length === 1, 1500);
  avr.send('02TR');
  await until(() => rejected.length === 2, 1500);
  await wait(1200);
  assert.deepEqual(rejected, [{ cmd: '01BA', code: 'E02' }, { cmd: '02TR', code: 'E02' }]);
  assert.equal(written.filter((c) => c === '01BA').length, 1);
  assert.equal(written.filter((c) => c === '02TR').length, 1);
  avr.disconnect();
});

test('E02 sans « NOT AVAILABLE » (ampli occupé juste après l\'allumage) : la consigne est encore reposée', async () => {
  let n = 0;
  const { avr, written } = make((c) => (c === '03BA' && n++ < 1 ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('03BA');
  await until(() => written.filter((c) => c === '03BA').length === 2, 2000);
  await wait(300);
  assert.deepEqual(rejected, []);
  assert.equal(avr.state.bass, 3);
  avr.disconnect();
});

// Curseurs de graves et d'aigus (carte Tonalité, carte Emphase) : tonalité contournée, ils l'activent d'abord, comme la
// courbe le faisait déjà. Sans cela l'ampli refuse (« NOT AVAILABLE ») et rien ne dit pourquoi.
const cmds = (L) => L.calls.filter((c) => c.path === '/api/cmd').map((c) => c.body);
function sound(tone) {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-sound.js']);
  L.run(`App.status = 'connected'; App.meta.modes = {};
    App.state = { model: 'SC-LX56', mode: '0001', input: '44', audio: null, params: {}, names: {}, levels: null, eq: null, tone: ${tone}, bass: 0, treble: 0, inputLevels: {} };`);
  const App = L.run('App'), view = App.views.sound;
  L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Filtrer les modes').value = '';
  view.update(App.state);
  return { L, App, view };
}

test('carte Tonalité, tonalité contournée : glisser les graves active la tonalité avant d\'envoyer la valeur', async () => {
  const { L, view } = sound(false);
  const r = L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Graves');
  r.value = 5; r.fire('input'); r.value = 6; r.fire('input'); r.fire('change');
  await tick(400);
  const sent = cmds(L);
  assert.deepEqual(sent[0], { name: 'toneOn' });
  assert.equal(sent.filter((c) => c.name === 'toneOn').length, 1, 'une seule fois, l\'ampli n\'a pas encore répondu');
  assert.deepEqual(sent.at(-1), { name: 'bassSet', arg: 6 });
});

test('carte Tonalité, tonalité active ou inconnue : rien d\'autre que la valeur', async () => {
  for (const tone of [true, null]) {
    const { L, view } = sound(tone);
    const r = L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Aigus');
    r.value = -2; r.fire('input'); r.fire('change');
    await tick(300);
    assert.deepEqual(cmds(L), [{ name: 'trebleSet', arg: -2 }], String(tone));
  }
});

test('carte « Voix et basses » : Basses ne règle que le caisson, sans commande de tonalité', async () => {
  // Les graves de tonalité sont restés dans la carte Tonalité : cette carte ne parle plus que des enceintes
  const L = load(['core.js', 'emphasis.js']), App = L.run('App');
  L.run(`App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.status = 'connected';
    App.meta.params = { ATH: { type: 'enum', label: 'Dialog Enhancement', options: { 0: 'Off', 1: 'Flat' } }, ATM: { type: 'enum', label: 'LFE', options: { 0: '0 dB', 1: '-5 dB' } } };
    App.state = { model: 'SC-LX56', levels: [50, 50, 50, 50, 50, 50], params: { ATH: 0, ATM: 0 }, bass: 0, tone: false };`);
  const card = L.run('EmphasisCard()');
  card.update(App.state);
  const r = L.find(card.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Basses');
  r.value = 6; r.fire('input'); r.fire('change');
  await tick(400);
  assert.deepEqual(cmds(L), []);
  assert.deepEqual(L.calls.filter((c) => c.path === '/api/levels').at(-1)?.body.values, [50, 50, 50, 50, 50, 56]);
});
