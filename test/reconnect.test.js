'use strict';
// Reconnexion : elle s'espace tant que la liaison ne tient pas, et la lecture complète n'est jamais envoyée à un
// appareil qui n'est pas un récepteur (adresse enregistrée reprise par une box, une imprimante, un NAS…).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const Diag = require('../public/journal');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };

// reply(cmd) : lignes renvoyées à chaque écriture ; life : durée après laquelle le pair ferme de lui-même (0 = jamais)
function make(t, { reply, life = 0 }) {
  const written = [], opened = [];
  class Sock extends EventEmitter {
    constructor() {
      super(); opened.push(Date.now());
      setTimeout(() => { this.emit('connect'); if (life) setTimeout(() => this.destroy(), life); }, 2);
    }
    setEncoding() {} setTimeout() {}
    write(d) { const cmd = d.trim(); written.push(cmd); const lines = reply(cmd); if (lines.length) setTimeout(() => { if (!this.dead) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, 2); }
    destroy() { if (this.dead) return; this.dead = true; setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.helloMs = 15;
  t.after(() => avr.disconnect());   // même si le test échoue : aucune reconnexion ne doit lui survivre
  return { avr, written, opened };
}

test('appareil qui n\'est pas un récepteur (invite de connexion) : la lecture complète ne lui est pas envoyée, la liaison est abandonnée', async (t) => {
  const { avr, written } = make(t, { reply: () => ['login: '] });
  const errors = [];
  avr.on('status', (s) => { if (s.status === 'disconnected' && s.error) errors.push(s.error); });
  avr.retryMs = 100000;   // une seule session observée
  avr.connect('x', 23);
  await until(() => errors.length);
  assert.ok(written.length <= 4, `${written.length} lignes écrites : ${written.join(' ')}`);
  assert.ok(written.every((c) => c === '?P'), written.join(' '));
  assert.equal(Diag.connectionProblem(errors[0]).kind, 'foreign');
  avr.disconnect();
});

test('ampli qui ne dit rien du tout après la connexion : pas pris pour un autre appareil, la lecture finit par partir', async (t) => {
  const { avr, written } = make(t, { reply: () => [] });
  avr.retryMs = 100000;
  avr.connect('x', 23);
  await until(() => written.some((c) => c !== '?P'));
  assert.equal(avr.status, 'connected');
  avr.disconnect();
});

test('liaison qui ne tient pas (pair qui ferme aussitôt) : les tentatives s\'espacent au lieu de se répéter', async (t) => {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  const { avr, opened } = make(t, { reply: (c) => dev.handle(c), life: 20 });
  avr.retryMs = 100;
  avr.connect('x', 23);
  await until(() => opened.length >= 4);
  avr.disconnect();
  const gaps = opened.slice(1).map((t, i) => t - opened[i]);   // 100, 200, 400 ms d'attente, plus la session
  assert.ok(gaps[2] > gaps[0] + 150, `écarts ${gaps.join(', ')} ms`);
});

test('liaison qui a tenu, puis coupure : la reconnexion repart du délai le plus court', async (t) => {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  const { avr, opened } = make(t, { reply: (c) => dev.handle(c), life: 150 });
  avr.retryMs = 30; avr.stableMs = 100;
  avr.connect('x', 23);
  await until(() => opened.length >= 4);
  avr.disconnect();
  const gaps = opened.slice(1).map((t, i) => t - opened[i]);   // 150 ms de session + 30 ms d'attente, à chaque fois
  assert.ok(gaps[2] < gaps[0] * 1.5, `écarts ${gaps.join(', ')} ms`);
});

test('flux sans fin de ligne : la mémoire tampon reste bornée', async (t) => {
  const { avr } = make(t, { reply: () => [] });
  avr.retryMs = 100000;
  avr.connect('x', 23);
  await until(() => avr.status === 'connected');
  for (let i = 0; i < 40; i++) avr.sock.emit('data', 'x'.repeat(1000));
  assert.ok(avr.buf.length <= 8192, `${avr.buf.length} caractères gardés`);
  avr.disconnect();
});

test('connexion qui aboutit après un abandon (prise remplacée ou déconnexion demandée) : ignorée, rien n\'est lu ni annoncé', async (t) => {
  const socks = [];
  class Sock extends EventEmitter { constructor() { super(); socks.push(this); } setEncoding() {} setTimeout() {} write() {} destroy() {} }
  const avr = new Avr({ createSocket: () => new Sock() });
  t.after(() => avr.disconnect());
  avr.connect('x', 23);
  avr.disconnect();
  assert.doesNotThrow(() => socks[0].emit('connect'));
  assert.equal(avr.status, 'disconnected');
});
