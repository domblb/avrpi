'use strict';
// Rapports du 21 décembre 2026 (appli 1.5.5).
// VSX-1028 : tonalité refusée (« 1TO » → E02, « NOT AVAILABLE ») pendant qu'on glisse la courbe : 105 « 1TO » écrits. Chaque
// consigne remplaçait la relance de la précédente et partait aussitôt ; le refus n'était jamais dit à l'interface.
// SC-LX87 : même chose avec l'égaliseur (59 refus, une ligne de journal chacun).
// VSX-1028 : la HDZone n'a ni volume ni sourdine (« ?HZV » et « ?HZM » → E04), l'appli en montrait les touches ; le volume de
// la zone 2 (« 61ZV ») reste sans aucune réponse, sans que rien ne le dise.
// VSX-935 (eISCP) : mode « 5031SR » refusé (LMD N/A), renvoyé quatre fois.
// SC-LX87 : l'utilisateur essaie les modes un par un ; « Détecter les disponibles » le fait, l'appli ne le disait pas.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const Diag = require('../public/journal');
const { load, tick } = require('./_dom');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };
const NA = 'FL024E4F5420415641494C41424C4520';

function make(t, intercept = () => null) {
  const dev = createDevice({ demo: true, profile: 'mid' }), written = [], rejected = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      const lines = intercept(cmd) || dev.handle(cmd);
      if (lines.length) setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 3);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.retryMs = 20;
  avr.on('rejected', (r) => rejected.push(r));
  t.after(() => avr.disconnect());
  const ready = async () => { avr.connect('h', 23); await until(() => avr.status === 'connected' && avr.state.model && avr.state.power != null && !avr.lowQueue.length && !avr.timer && !avr.refreshing); written.length = 0; };
  return { avr, dev, written, rejected, ready };
}

test('tonalité refusée pendant un glissement : quelques écritures, et le refus est dit', async (t) => {
  const { avr, written, rejected, ready } = make(t, (c) => (/^\dTO$|^\d\d(BA|TR)$/.test(c) ? ['E02', NA] : null));
  await ready();
  for (let i = 0; i < 40; i++) { avr.send('1TO'); avr.send(`0${i % 7}TR`); await wait(25); }
  await until(() => rejected.some((r) => /TO$/.test(r.cmd)) && rejected.some((r) => /TR$/.test(r.cmd)));
  assert.ok(written.filter((c) => c === '1TO').length <= 8, `1TO × ${written.filter((c) => c === '1TO').length}`);
  assert.ok(written.filter((c) => /TR$/.test(c)).length <= 8);
});

test('tonalité refusée un instant puis acceptée : la dernière valeur voulue est celle qui part', async (t) => {
  let busy = true;
  const { avr, written, ready } = make(t, (c) => (busy && /^\d\dBA$/.test(c) ? ['E02'] : null));
  await ready();
  avr.send('02BA'); await wait(60); avr.send('03BA'); avr.send('04BA'); busy = false;
  await until(() => written.includes('04BA'));
  await wait(700);
  assert.equal(written.filter((c) => /BA$/.test(c)).at(-1), '04BA');
  assert.ok(!written.includes('03BA'));
});

test('volume de zone sans aucune réponse alors que l\'ampli parle : dit une fois après les relances', async (t) => {
  const { avr, dev, written, rejected, ready } = make(t, (c) => (/^\d\dZV$/.test(c) ? [] : null));
  await ready();
  avr.send('APO'); await until(() => avr.state.z2.power === true && !avr.lowQueue.length && !avr.timer);
  avr.lostMs = 80; written.length = 0;
  avr.send('61ZV');
  const talk = setInterval(() => { try { avr.send('?P', { low: true }); } catch { /* fermé */ } }, 20);
  t.after(() => clearInterval(talk));
  await until(() => rejected.length);
  assert.deepEqual(rejected.map((r) => [r.cmd, r.code]), [['61ZV', 'silent']]);
  assert.equal(written.filter((c) => c === '61ZV').length, 3);
  void dev;
});

test('volume de zone confirmé par l\'ampli : rien n\'est signalé', async (t) => {
  const { avr, rejected, ready } = make(t);
  await ready();
  avr.send('APO'); await until(() => avr.state.z2.power === true && !avr.timer);
  avr.lostMs = 60;
  avr.send('45ZV'); await wait(500);
  assert.deepEqual(rejected, []);
});

test('mode refusé par un ampli eISCP (N/A) : pas renvoyé, sauf juste après l\'allumage', () => {
  const run = (poweredAt) => {
    const avr = new Avr({ createSocket: () => new EventEmitter() }), out = [];
    avr.proto = 'eiscp'; avr.state.power = true; avr.poweredAt = poweredAt; avr._pump = () => {};
    avr.on('rejected', (r) => out.push(r.cmd));
    avr.last = { cmd: '5031SR', tries: 0, user: true, at: Date.now(), prevAt: 0 };
    avr._onError({ error: '02' });
    return { out, again: avr.queue.length };
  };
  assert.deepEqual(run(0), { out: ['5031SR'], again: 0 });
  assert.deepEqual(run(Date.now() - 1000), { out: [], again: 1 });
});

test('rapport : un volume resté sans réponse y figure', () => {
  const list = Diag.noteRefusal([], { cmd: '61ZV', code: 'silent' }, { power: true });
  assert.equal(Diag.buildReport({ refused: list }).refused[0].code, 'silent');
});

function screen(files = ['core.js'], state = '') {
  const handlers = {};
  function EventSource() { this.addEventListener = (type, f) => { handlers[type] = f; }; }
  const L = load(files, { extra: { EventSource, Option: function (text, value) { this.text = text; this.value = value; } } });
  const toasts = [];
  L.run(`App.status = 'connected'; App.state = { model: 'VSX-1028', power: true, input: '05', mode: '0112', tone: false, params: { SSA: 0 }, names: {}, z2: {}, z3: {}, hdz: {} }; ${state}`);
  L.ctx.__toast = (m) => toasts.push(m);
  L.run('App.toast = __toast; App.render = () => {}; connectSSE();');
  return { L, App: L.run('App'), toasts, fire: (cmd, code = 'E02') => handlers.rejected({ data: JSON.stringify({ cmd, code }) }) };
}
const sent = (L, name) => L.calls.filter((c) => c.body?.name === name).length;

test('après un refus de tonalité, plus rien ne part tant que le mode et la source sont les mêmes', async () => {
  const { L, App, fire, toasts } = screen();
  fire('1TO'); fire('03TR'); fire('04TR');
  assert.equal(App.soundHeld('tone'), true);
  assert.equal(App.soundHeld('eq'), false);
  assert.equal(await App.toneFirst(), false);
  await tick();
  assert.equal(sent(L, 'toneOn'), 0);
  assert.equal(toasts.length, 1);
  App.state.mode = '0001';
  assert.equal(App.soundHeld('tone'), false);
  await App.toneFirst();
  assert.equal(sent(L, 'toneOn'), 1);
});

test('égaliseur refusé à chaque cran : une seule ligne de journal, un seul message', () => {
  const { App, fire, toasts } = screen();
  for (let i = 0; i < 20; i++) fire(`00505050505050505050${40 + i}ATB`);
  assert.equal(App.soundHeld('eq'), true);
  assert.equal(App.journal.list().length, 1);
  assert.equal(App.journal.list()[0].n, 20);
  assert.equal(toasts.length, 1);
});

test('volume de zone sans réponse : dit à l\'écran avec le nom de la zone', () => {
  const { App, fire, toasts } = screen();
  fire('61ZV', 'silent'); fire('62ZV', 'silent');
  assert.deepEqual(toasts, ['Le volume de « Zone 2 » ne répond pas']);
  assert.equal(App.journal.list().length, 1);
});

test('HDZone sans volume ni sourdine : ses touches ne sont pas montrées ; elles reviennent dès que l\'ampli les donne', () => {
  const { L } = screen(['core.js', 'view-home.js']);
  const card = L.run("globalThis.__c = ZoneQuickCard(Zones.def('hdz')); __c.el");
  const row = L.find(card, (d) => d.a.class === 'vol-btns');
  const show = (hdz) => { L.ctx.__s = { hdz, names: {} }; L.run('App.state = { ...App.state, ...__s }; __c.update(App.state)'); return row._.p.hidden; };
  assert.equal(show({ power: true, volume: null, mute: null, input: '25' }), true);
  assert.equal(show({ power: true, volume: 40, mute: false, input: '25' }), false);
  // Zone 2 : volume pas encore lu, « − » et « + » restent utilisables
  const z2 = L.run("globalThis.__z = ZoneQuickCard(Zones.def('z2')); __z.el");
  L.run("App.state = { ...App.state, z2: { power: true, volume: null, mute: null } }; __z.update(App.state)");
  assert.equal(L.find(z2, (d) => d.a.class === 'vol-btns')._.p.hidden, false);
});

test('mode refusé : « Détecter les disponibles » est proposé, sauf si l\'ampli n\'a rien à détecter ou pendant la détection', () => {
  const { App, fire, toasts } = screen(['core.js'], "App.modeName = () => 'STANDARD';");
  App.canDetectModes = () => true;
  fire('0022SR');
  assert.deepEqual(toasts, ['Le mode « STANDARD » n\'est pas disponible pour l\'instant']);
  assert.match(App.journal.list()[0].advice, /Détecter les disponibles/);
  assert.ok(App.modeRefused);
  App.detectingModes = true; fire('0044SR');
  assert.equal(App.journal.list().length, 1);
  App.detectingModes = false; App.canDetectModes = () => false; fire('5031SR');
  assert.equal(App.journal.list()[0].title, "« Mode d'écoute » indisponible pour l'instant");
});
