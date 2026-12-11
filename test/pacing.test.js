'use strict';
// Rythme des questions de fond : il ralentit quand l'ampli prend du retard, et pas sinon (voir LOW_STEP_MS dans lib/avr.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };

// Ampli qui traite les questions une à une, `work` ms chacune : envoyées plus vite, ses réponses prennent du retard.
// `silent` : questions auxquelles il ne répond rien du tout. `lateEvery` : une réponse sur N arrive 40 ms plus tard.
function make(work, { silent = [], lateEvery = 0 } = {}) {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  const sent = [];
  class Sock extends EventEmitter {
    constructor() { super(); this.busy = 0; setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.trim(); sent.push({ cmd, at: Date.now() });
      const lines = silent.includes(cmd) ? [] : dev.handle(cmd);
      this.busy = Math.max(Date.now(), this.busy) + work;
      const late = lateEvery && sent.length % lateEvery === 0 ? 40 : 0;
      setTimeout(() => { if (lines.length) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, this.busy - Date.now() + late);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 10;
  return { avr, sent };
}
const lowGaps = (sent) => sent.filter((s) => s.cmd.startsWith('?')).map((s, i, a) => (i ? s.at - a[i - 1].at : 0)).slice(1);
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

test('ampli lent : les questions de fond s\'espacent jusqu\'à son rythme', async () => {
  const { avr, sent } = make(40);
  avr.connect('x', 23);
  await until(() => avr.state.model && sent.length > 120);
  assert.ok(avr.lowExtra >= 20, `écart ajouté : ${avr.lowExtra} ms`);
  assert.ok(avr.lowExtra <= 220);
  const late = lowGaps(sent).slice(-40);
  assert.ok(median(late) >= 30, `écart médian en fin de lecture : ${median(late)} ms`);
  avr.disconnect();
  assert.equal(avr.lowExtra, 0, 'remis à zéro à la déconnexion');
});

test('ampli rapide : le rythme réglé reste le même', async () => {
  const { avr, sent } = make(2);
  avr.connect('x', 23);
  await until(() => avr.state.model && sent.length > 120);
  assert.equal(avr.lowExtra, 0);
  assert.ok(median(lowGaps(sent).slice(-40)) < 30);
  avr.disconnect();
});

test('ampli rapide qui laisse une question sans réponse : le rythme ne ralentit pas pour autant', async () => {
  // Relevé sur un VSX-921 : certaines questions ne reçoivent aucune ligne. Une seule suffisait à tripler la lecture.
  const { avr, sent } = make(2, { silent: ['?ATW', '?ATB'] });
  avr.connect('x', 23);
  await until(() => avr.state.model && !avr.lowQueue.length && sent.length > 120);
  assert.equal(avr.lowExtra, 0);
  assert.ok(median(lowGaps(sent).slice(-40)) < 30, `écart médian en fin de lecture : ${median(lowGaps(sent).slice(-40))} ms`);
  avr.disconnect();
});

test('ampli rapide dont une réponse sur vingt arrive en retard : pas de ralentissement durable', async () => {
  const { avr, sent } = make(2, { lateEvery: 20 });
  avr.connect('x', 23);
  await until(() => avr.state.model && !avr.lowQueue.length && sent.length > 120);
  assert.ok(avr.lowExtra <= 20, `écart ajouté en fin de lecture : ${avr.lowExtra} ms`);
  assert.ok(median(lowGaps(sent)) < 30, `écart médian sur toute la lecture : ${median(lowGaps(sent))} ms`);
  avr.disconnect();
});
