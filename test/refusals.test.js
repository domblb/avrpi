'use strict';
// Commandes refusées par l'ampli : chaque refus est gardé avec l'état de l'ampli à ce moment (zones allumées, sources,
// mode d'écoute, configuration d'enceintes), et avec l'état dans lequel le même réglage a été accepté s'il l'a été.
// Le rapport les donne côte à côte. Avant, il fallait reconstituer cet état à la main dans la trace, qui ne garde que
// ses 1500 dernières lignes (rapport du 13 décembre 2026, SC-LX87 : tonalité de la zone 2 refusée).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const Diag = require('../public/journal');
const siteReport = require('../site/api/report');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };
function make(profile, intercept = () => null) {
  const dev = createDevice({ demo: true, profile });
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

const STANDBY = { power: false, input: '04', mode: '0001', z2: { power: true, input: '04' }, z3: { power: false }, hdz: { power: false }, params: { SSF: 13 } };
const ON = { ...STANDBY, power: true };

test('état retenu avec un refus : ce qui conditionne le plus souvent un réglage, rien de personnel', () => {
  assert.deepEqual(Diag.refusalState(STANDBY), { power: false, z2: true, z3: false, hdz: false, input: '04', z2input: '04', mode: '0001', speakers: 13 });
  assert.deepEqual(Diag.refusalState({}), { power: null, z2: null, z3: null, hdz: null, input: null, z2input: null, mode: null, speakers: null });
  assert.deepEqual(Diag.refusalState(null), Diag.refusalState({}));
});

test('refus : regroupés par réglage, code et état ; une question n\'est pas un refus', () => {
  let list = Diag.noteRefusal([], { cmd: '45ZGB', code: 'E02' }, STANDBY, 1000);
  list = Diag.noteRefusal(list, { cmd: '52ZGB', code: 'E02' }, STANDBY, 2000);
  assert.deepEqual(list, [{ cmd: 'ZGB', code: 'E02', n: 2, last: '52ZGB', at: 2000, state: Diag.refusalState(STANDBY), ok: null }]);
  // Même réglage refusé dans un autre état, ou avec un autre code : une ligne de plus
  list = Diag.noteRefusal(list, { cmd: '45ZGB', code: 'E02' }, ON, 3000);
  list = Diag.noteRefusal(list, { cmd: '12ZGB', code: 'E06' }, ON, 4000);
  assert.deepEqual(list.map((e) => [e.cmd, e.code, e.n, e.state.power]), [['ZGB', 'E02', 2, false], ['ZGB', 'E02', 1, true], ['ZGB', 'E06', 1, true]]);
  assert.equal(Diag.noteRefusal(list, { cmd: '?ZGB', code: 'E04' }, ON, 5000), list);
  assert.equal(Diag.noteRefusal(list, null, ON, 5000), list);
  // Au plus 20 lignes : les plus anciennes sortent
  let many = [];
  for (let i = 0; i < 30; i++) many = Diag.noteRefusal(many, { cmd: `1X${String.fromCharCode(65 + i % 26)}${i > 25 ? 'B' : 'A'}`, code: 'E02' }, ON, i);
  assert.equal(many.length, 20);
});

test('réglage accepté après avoir été refusé : l\'état de ce moment est gardé à côté du refus', () => {
  let list = Diag.noteRefusal([], { cmd: '45ZGB', code: 'E02' }, STANDBY, 1000);
  assert.equal(Diag.noteAccepted(list, { cmd: '45ZV' }, ON, 2000), list, 'réglage jamais refusé : rien à retenir');
  list = Diag.noteAccepted(list, { cmd: '47ZGB' }, ON, 3000);
  list = Diag.noteAccepted(list, { cmd: '48ZGB' }, ON, 4000);
  assert.deepEqual(list[0].ok, { n: 2, last: '48ZGB', at: 4000, state: Diag.refusalState(ON) });
});

test('rapport : refus et acceptation côte à côte, avec ce qui diffère entre les deux états', () => {
  let list = Diag.noteRefusal([], { cmd: '45ZGB', code: 'E02' }, STANDBY, Date.UTC(2026, 11, 13, 0, 49, 28));
  list = Diag.noteRefusal(list, { cmd: '0ZGA', code: 'E02' }, STANDBY, Date.UTC(2026, 11, 13, 0, 49, 40));
  list = Diag.noteAccepted(list, { cmd: '47ZGB' }, ON, Date.UTC(2026, 11, 13, 0, 55, 0));
  const r = Diag.buildReport({ state: { model: 'SC-LX87' }, refused: list });
  assert.deepEqual(r.refused, [
    { cmd: 'ZGB', code: 'E02', n: 1, last: '45ZGB', at: '2026-12-13T00:49:28.000Z', state: Diag.refusalState(STANDBY),
      ok: { n: 1, last: '47ZGB', at: '2026-12-13T00:55:00.000Z', state: Diag.refusalState(ON) }, differs: ['power'] },
    { cmd: 'ZGA', code: 'E02', n: 1, last: '0ZGA', at: '2026-12-13T00:49:40.000Z', state: Diag.refusalState(STANDBY), ok: null, differs: [] },
  ]);
  assert.deepEqual(Diag.buildReport({ state: { model: 'SC-LX87' } }).refused, []);
});

test('rapport : une liste abîmée ou trafiquée n\'y entre pas telle quelle', () => {
  const bad = [null, 'x', { cmd: 'ZGB\r\nPF', code: 'E02', n: 1, last: '45ZGB', at: 1, state: {} }, { cmd: 'ZGB', code: 'nope', n: 1, last: '45ZGB', at: 1, state: {} },
    { cmd: 'ZGB', code: 'E02', n: 'many', last: 'x'.repeat(200), at: 'hier', state: { power: 'oui', input: '192.168.1.20', speakers: 13, extra: 'secret' }, ok: { n: 1, last: '45ZGB', at: 2, state: null } }];
  const r = Diag.buildReport({ state: { model: 'SC-LX87' }, refused: bad });
  assert.equal(r.refused.length, 1);
  const e = r.refused[0];
  assert.deepEqual([e.cmd, e.code, e.n, e.last, e.at], ['ZGB', 'E02', 1, null, null]);
  assert.deepEqual(e.state, { power: null, z2: null, z3: null, hdz: null, input: null, z2input: null, mode: null, speakers: 13 });
  assert.ok(!JSON.stringify(r.refused).includes('192.168') && !JSON.stringify(r.refused).includes('secret'));
  assert.equal(Diag.buildReport({ refused: 'x' }).refused.length, 0);
});

test('moteur : un réglage refusé puis accepté le signale, son écho exact faisant foi', async () => {
  let refuse = true;
  const { avr } = make('modern', (c) => (refuse && /^\d+ZGB$/.test(c) ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  avr.gapMs = 40;   // comme en vrai : la réponse de l'ampli arrive avant la commande suivante
  const rejected = [], accepted = [];
  avr.on('rejected', (r) => rejected.push(r)); avr.on('accepted', (r) => accepted.push(r));
  // Réglage jamais refusé : rien à signaler quand il est accepté
  avr.send('47ZGC'); await wait(250);
  assert.deepEqual(accepted, []);
  // Refusé : la relecture qui suit (« ZGB50 ») n'est pas une acceptation
  avr.send('45ZGB'); avr.send('?ZGB');
  await until(() => rejected.length === 1, 1000);
  await wait(250);
  assert.deepEqual(accepted, []);
  // L'ampli accepte ensuite le même réglage : signalé une fois, avec la commande
  refuse = false;
  avr.send('47ZGB');
  await until(() => accepted.length === 1, 1000);
  await wait(250);
  assert.deepEqual(accepted, [{ cmd: '47ZGB' }]);
  avr.disconnect();
});

test('écran : chaque refus et chaque acceptation sont notés avec l\'état du moment, par modèle, et joints au rapport', () => {
  const core = src('public/core.js'), diag = src('public/diag.js'), engine = src('lib/engine.js');
  assert.ok(engine.includes("avr.on('accepted', (r) => emit('accepted', r));"));
  const handler = core.slice(core.indexOf("es.addEventListener('rejected'"));
  // Noté avant tout traitement particulier (mode d'écoute masqué, tonalité de zone 2…) qui quitte le gestionnaire
  assert.ok(handler.indexOf("App.emit('rejected', r)") > 0 && handler.indexOf("App.emit('rejected', r)") < handler.indexOf('return;'));
  assert.ok(core.includes("es.addEventListener('accepted', (e) => App.emit('accepted', JSON.parse(e.data)));"));
  assert.ok(diag.includes("App.on('rejected', (r) => noteRefused(Diag.noteRefusal, r));"));
  assert.ok(diag.includes("App.on('accepted', (r) => noteRefused(Diag.noteAccepted, r));"));
  assert.ok(diag.includes('refused: App.demo ? [] : store.get(`refusals:${App.state?.model || \'\'}`, [])'));
});

test('site : la liste des rapports dit combien de réglages ont été refusés', () => {
  const list = Diag.noteRefusal(Diag.noteRefusal([], { cmd: '45ZGB', code: 'E02' }, STANDBY, 1), { cmd: '0ZGA', code: 'E02' }, STANDBY, 2);
  const r = Diag.buildReport({ state: { model: 'SC-LX87' }, refused: list });
  assert.equal(siteReport.meta(r, 'AAAA-BBBB').refused, 2);
  assert.equal(siteReport.meta(Diag.buildReport({ state: { model: 'SC-LX87' } }), 'AAAA-BBBB').refused, 0);
  assert.equal(siteReport.meta({ ...r, refused: 'x' }, 'AAAA-BBBB').refused, 0);
  assert.ok(src('site/api/report.js').includes("r.refused ? `refused ${r.refused}` : ''"));
});
