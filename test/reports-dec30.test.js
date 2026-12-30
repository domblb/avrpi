'use strict';
// Rapports du 30 décembre 2026.
// SC-91 (RMM4-PKAH, 1.5.6, « Get connection error each time app is minimized ») : Android coupe le réseau d'une appli
// cachée. L'appli continuait d'essayer, lançait même une recherche sur le réseau, et au bout de trente secondes notait
// une panne qui n'en était pas une : alerte au retour, à chaque fois.
// SC-91 (MM3F-KQTC) : en mode Direct, l'ampli refuse « Dynamic Range » (E02) et affiche « STREAM DIRECT ».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { createBackground } = require('../mobile/native/background');
const Diag = require('../public/journal');
const { SoundNowCore } = require('../public/soundnow');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(5); } };

// Ampli simulé : les prises aboutissent tant que « net » est vrai, comme pour une appli visible
function make(t) {
  const socks = [], net = { up: true }, dev = createDevice({ demo: true, profile: 'fy11' });
  class Sock extends EventEmitter {
    constructor() { super(); socks.push(this); setTimeout(() => { if (this.dead) return; if (net.up) this.emit('connect'); else this.fail('failed to connect after 5000ms'); }, 2); }
    setEncoding() {} setTimeout() {}
    write(d) { const l = dev.handle(d.trim()); if (l.length) setTimeout(() => { if (!this.dead) this.emit('data', l.map((x) => x + '\r\n').join('')); }, 2); }
    fail(m) { if (this.dead) return; this.emit('error', new Error(m)); this.destroy(); }
    destroy() { if (this.dead) return; this.dead = true; setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.helloMs = 15; avr.retryMs = 20; avr.stableMs = 30;
  t.after(() => avr.disconnect());
  return { avr, socks, net };
}

test('appli cachée : la liaison coupée par Android n\'est pas retentée, elle reprend au retour', async (t) => {
  const { avr, socks, net } = make(t), bg = createBackground({ avr, isDemo: () => false });
  avr.connect('x', 23);
  await until(() => avr.heard); await wait(50);
  const model = avr.state.model;
  bg.hidden(); net.up = false;
  socks[0].fail('Software caused connection abort');
  await wait(200);
  assert.equal(socks.length, 1, 'aucune tentative appli cachée');
  assert.equal(avr.wanted, false);
  assert.equal(avr.state.model, model, 'ce qui a été lu est gardé');
  net.up = true; bg.visible();
  await until(() => avr.status === 'connected', 500);
  assert.equal(socks.length, 2);
});

test('appli visible : une coupure est toujours retentée', async (t) => {
  const { avr, socks } = make(t), bg = createBackground({ avr, isDemo: () => false });
  avr.connect('x', 23);
  await until(() => avr.heard); await wait(50);
  bg.hidden(); bg.visible();
  socks[0].fail('Software caused connection abort');
  await until(() => socks.length === 2 && avr.status === 'connected', 1000);
});

test('appli cachée pendant le redémarrage réseau de l\'ampli : l\'attente du redémarrage est gardée', async () => {
  const avr = Object.assign(new EventEmitter(), { host: 'x', port: 23, wanted: true, calls: [], release() { this.calls.push('release'); }, reopen() { this.calls.push('reopen'); }, wake() { this.calls.push('wake'); } });
  const bg = createBackground({ avr, isDemo: () => false, delay: 1000 });
  bg.hidden();
  avr.emit('status', { status: 'disconnected', error: 'closed', rebooting: true }); await wait(10);
  assert.deepEqual(avr.calls, []);
  avr.emit('status', { status: 'disconnected', error: 'abort' }); await wait(10);
  assert.deepEqual(avr.calls, ['release']);
  bg.visible();
  assert.deepEqual(avr.calls, ['release', 'reopen', 'wake']);
});

test('appli cachée : la coupure ne laisse pas d\'alerte, une vraie panne après le retour en laisse une', () => {
  let t = 1000, away = false;
  const journal = Diag.createJournal({ now: () => t }), outage = Diag.createOutage({ journal, now: () => t, away: () => away });
  const err = 'failed to connect to /10.0.0.87 (port 23) after 5000ms';
  outage.fail('timeout', '10.0.0.87');   // juste avant de cacher l'appli
  away = true;
  for (let i = 0; i < 5; i++) { t += 12000; outage.fail(err, '10.0.0.87'); }
  assert.equal(journal.list().length, 0);
  away = false; t += 5000; outage.fail(err, '10.0.0.87');
  assert.equal(journal.list().length, 0, 'le temps passé cachée ne compte pas');
  t += 31000; outage.fail(err, '10.0.0.87');
  assert.deepEqual([journal.list().length, journal.unread], [1, 1]);
});

test('appli cachée sans aucun échec entre-temps : une coupure d\'avant ne compte pas au retour', () => {
  let t = 1000;
  const journal = Diag.createJournal({ now: () => t }), outage = Diag.createOutage({ journal, now: () => t });
  outage.fail('timeout', 'x'); outage.pause();
  t += 45000; outage.fail('timeout', 'x');
  assert.equal(journal.list().length, 0);
});

test('écran de connexion : le suivi des coupures sait quand l\'appli est cachée', () => {
  const boot = fs.readFileSync(path.join(__dirname, '..', 'public', 'boot.js'), 'utf8');
  assert.match(boot, /createOutage\(\{[^}]*away: \(\) => document\.hidden/);
  assert.match(boot, /if \(document\.hidden\) outage\.pause\(\)/);
});

test('mode Direct : « Dynamic Range » est annoncé sans effet, avec un mode qui l\'accepte', () => {
  const at = (mode) => SoundNowCore.effect('ATL', { power: true, mode, audio: null });
  for (const m of ['0007', '0008']) { const e = at(m); assert.equal(e.state, 'blocked'); assert.equal(e.want[0], '0006'); }
  assert.equal(at('0006').state, 'unknown', 'ailleurs, il dépend de la source : rien n\'est affirmé');
});
