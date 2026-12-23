'use strict';
// Rapports du 21 au 23 décembre 2026 (appli 1.5.5).
// VSX-824 : curseur de volume déplacé dès la connexion, pendant que l'ampli accuse encore (« R ») les questions de la
// lecture initiale. Neuf « nnnVL » accusés « R », volume inchangé. VSX-529 : même refus (six « nnnVL » → « R »).
// SC-LX88 : « Détecter les disponibles » notait au journal chaque mode refusé, et laissait dans la liste les neuf modes
// que l'ampli ne connaît pas (« 0012SR » → E03).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { load } = require('./_dom');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };

function limited(t, { model = 'VSX-999' } = {}) {
  const dev = createDevice({ demo: true, profile: 'limited' }), written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      const lines = cmd === '?RGD' ? [`RGD<001><${model}/SYXE8>`] : dev.handle(cmd);
      if (lines.length) setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 5);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5;
  t.after(() => avr.disconnect());
  return { avr, dev, written };
}
const synced = (avr) => until(() => avr.status === 'connected' && avr.state.model && !avr.lowQueue.length && !avr.timer);

test('avance pas à pas : cible déplacée pendant un pas dont l\'écho est pris par une autre consigne, la descente reprend', async (t) => {
  const { avr, dev } = limited(t);
  avr.connect('x', 8102); await synced(avr);
  // État relevé en rejouant le VSX-824 : pas écrit et arrivé (91 → 89), écho pas rendu à l'avance, cible déplacée depuis
  const v = { re: /^(\d{3})VL$/, up: 'VU', down: 'VD', path: 'volume', current: (s) => s.volume };
  avr.state.volume = 89; dev.state.volume = 89;
  avr.stepOnly.add('volume');
  avr.stepping = { v, target: 79, n: 0, dir: 0, item: null, from: 91 };
  avr._stepStalled(avr.stepping);
  await until(() => dev.state.volume <= 79, 4000);
  assert.equal(dev.state.volume, 79);
});

test('avance pas à pas : une montée sans écho s\'arrête toujours là', async (t) => {
  const { avr, dev } = limited(t);
  avr.connect('x', 8102); await synced(avr);
  const v = { re: /^(\d{3})VL$/, up: 'VU', down: 'VD', path: 'volume', current: (s) => s.volume };
  for (const [volume, from, target] of [[93, 91, 101], [89, 91, 101], [91, 91, 79]]) {
    avr.state.volume = volume; dev.state.volume = volume;
    avr.stepping = { v, target, n: 0, dir: 0, item: null, from };
    avr._stepStalled(avr.stepping);
    await wait(60);
    assert.equal(avr.stepping, null);
    assert.equal(dev.state.volume, volume);
  }
});

test('VSX-824 et VSX-529 : volume réglé pas à pas dès le premier geste', async (t) => {
  for (const model of ['VSX-824', 'VSX-529']) {
    const { avr, dev, written } = limited(t, { model });
    avr.connect('x', 8102); await synced(avr);
    written.length = 0;
    avr.send('087VL');
    await until(() => dev.state.volume === 87);
    assert.ok(!written.includes('087VL'), model);
  }
});

function screen() {
  const handlers = {};
  function EventSource() { this.addEventListener = (type, f) => { handlers[type] = f; }; }
  const L = load(['core.js'], { extra: { EventSource } }), toasts = [];
  L.run("App.status = 'connected'; App.state = { model: 'SC-LX88', input: '15', params: {}, names: {} }; App.modeName = () => 'STANDARD';");
  L.ctx.__toast = (m) => toasts.push(m);
  L.run('App.toast = __toast; App.render = () => {}; connectSSE();');
  return { App: L.run('App'), toasts, fire: (r) => handlers.rejected({ data: JSON.stringify(r) }) };
}

test('mode d\'écoute inconnu de l\'ampli (E03) : retiré de la liste, comme en E06', () => {
  const { App, toasts, fire } = screen();
  fire({ cmd: '0012SR', code: 'E03', sure: true });
  assert.deepEqual([...App.unsupported('SR')], [12]);
  assert.deepEqual(toasts, ["Le mode « STANDARD » n'existe pas sur ce modèle"]);
  // Refus qui répond peut-être à une autre commande : rien n'est retenu
  fire({ cmd: '0013SR', code: 'E03' });
  assert.deepEqual([...App.unsupported('SR')], [12]);
});

test('« Détecter les disponibles » : modes absents retenus sans message ni ligne au journal', () => {
  const { App, toasts, fire } = screen();
  App.detectingModes = true;
  fire({ cmd: '0012SR', code: 'E03', sure: true });
  fire({ cmd: '0013SR', code: 'E03' });
  fire({ cmd: '0016SR', code: 'E06' });
  fire({ cmd: '0026SR', code: 'E02' });
  assert.deepEqual([...App.unsupported('SR')], [12, 16]);
  assert.deepEqual(toasts, []);
  assert.equal(App.journal.list().length, 0);
});
