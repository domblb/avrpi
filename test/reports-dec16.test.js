'use strict';
// Rapports du 15 et du 16 décembre 2026 (appli 1.5.5).
// - VSX-923 en mode de fonctionnement « Basic » (« SSA2 ») : il refuse graves, tonalité, niveaux (« E02 ») en
//   affichant « Basic Mode Now ». L'appli renvoyait chaque consigne jusqu'à quatre fois (« SW_62CLV » cinq fois),
//   le journal montrait « 1TO » au lieu d'un nom, et rien ne disait comment sortir de ce mode.
// - SC-LX57 éteint par son téléviseur (CEC) : une entrée choisie ampli en veille était renvoyée quatre fois.
// - VSX-1122 (« Standby works as well but Receiver Turns Off Network after some time ») : sa veille réseau ne se
//   lit pas (« ?STJ » sans réponse), le bandeau ne pouvait donc rien dire ; une minute après « éteindre », l'ampli
//   quittait le réseau et l'appli n'affichait qu'un « aucun appareil ne répond ».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { PARAMS, parseLine } = require('../lib/protocol');
const Diag = require('../public/journal');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };
const hex = (s) => Buffer.from(s, 'latin1').toString('hex').toUpperCase();
const BASIC_MODE = `FL02${hex('Basic Mode Now')}`;
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

// Liaison vers un récepteur simulé. intercept(cmd) remplace la réponse ; down : les connexions suivantes échouent.
function make(t, { profile = 'mid', intercept = () => null } = {}) {
  const dev = createDevice({ demo: true, profile });
  const written = [], net = { down: false, sock: null };
  class Sock extends EventEmitter {
    constructor() {
      super();
      setTimeout(() => {
        if (net.down) { this.emit('error', new Error('connect EHOSTUNREACH')); this.emit('close'); return; }
        net.sock = this; this.emit('connect');
      }, 5);
    }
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
  return { avr, dev, written, net };
}
const synced = (avr) => until(() => avr.status === 'connected' && avr.state.model && avr.state.power != null && !avr.lowQueue.length && !avr.timer && !avr.refreshing);

/* --- VSX-923 en mode « Basic » --- */
test('E02 avec « Basic Mode Now » sur l\'afficheur : refus dit aussitôt, la consigne ne repart pas', async (t) => {
  const refuse = new Set(['SW_62CLV', '1TO']);
  const { avr, written } = make(t, { intercept: (c) => (refuse.has(c) ? (c === '1TO' ? [BASIC_MODE, 'E02'] : ['E02', BASIC_MODE]) : null) });
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('SW_62CLV');
  await until(() => rejected.length === 1, 1500);
  avr.send('1TO');
  await until(() => rejected.length === 2, 1500);
  await wait(1200);
  assert.deepEqual(rejected, [{ cmd: 'SW_62CLV', code: 'E02' }, { cmd: '1TO', code: 'E02' }]);
  assert.equal(written.filter((c) => c === 'SW_62CLV').length, 1);
  assert.equal(written.filter((c) => c === '1TO').length, 1);
});

test('mode de fonctionnement (SSA) : lu et réglable dans Gestion de l\'ampli, Expert ou Basic', () => {
  assert.deepEqual(parseLine('SSA2'), { path: 'params.SSA', value: 2 });
  assert.deepEqual(parseLine('SSA0'), { path: 'params.SSA', value: 0 });
  const def = PARAMS.SSA;
  assert.equal(def.group, 'gestion');
  assert.equal(def.label, 'Mode de fonctionnement');
  assert.deepEqual(def.options, { 0: 'Expert', 2: 'Basic' });
  assert.ok(!def.readOnly && !def.writeOnly && !def.risky);
  assert.match(def.help, /Basic/);
});

test('réglage refusé en mode Basic : le journal le dit et indique comment en sortir', () => {
  const core = src('public/core.js');
  assert.match(core, /r\.code === 'E02' && \(App\.state\?\.params\?\.SSA === 2 \|\| \/BASIC MODE\/i\.test/);
  assert.match(core, /title: 'Le récepteur est en mode de fonctionnement Basic'/);
});

test('journal : « 1TO » refusé s\'appelle « Tonalité »', () => {
  assert.deepEqual(Diag.rejectedWhat({ cmd: '1TO', code: 'E02' }), { label: 'Tonalité' });
  assert.deepEqual(Diag.rejectedWhat({ cmd: '0TO', code: 'E02' }), { label: 'Tonalité' });
});

/* --- SC-LX57 en veille --- */
test('E02 ampli en veille : la consigne ne repart pas ; juste après « allumer », elle repart', async (t) => {
  let fresh = 1;
  const { avr, written } = make(t, { intercept: (c) => (c === '01FN' ? ['E02'] : c === '04FN' && fresh-- > 0 ? ['E02'] : null) });
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('PF');
  await until(() => avr.state.power === false, 1500);
  await wait(50);
  avr.send('01FN');
  await until(() => rejected.length === 1, 1500);
  await wait(1200);
  assert.deepEqual(rejected, [{ cmd: '01FN', code: 'E02' }]);
  assert.equal(written.filter((c) => c === '01FN').length, 1);
  // Allumage demandé : l'ampli peut refuser un instant, la consigne est reposée comme avant
  avr.send('PO');
  avr.send('04FN');
  await until(() => written.filter((c) => c === '04FN').length === 2, 2500);
  assert.equal(rejected.length, 1);
});

/* --- VSX-1122 : réseau coupé en veille --- */
test('ampli mis en veille qui quitte le réseau : la coupure est annoncée comme sa veille réseau', async (t) => {
  const { avr, net } = make(t, { profile: 'fy11' });
  const seen = [];
  avr.on('status', (s) => seen.push(s));
  avr.connect('x', 23); await synced(avr);
  assert.equal(avr.state.params.STJ, undefined, 'veille réseau illisible sur ce modèle');
  avr.send('PF');
  await until(() => avr.state.power === false, 1500);
  net.down = true; net.sock.destroy();
  await until(() => seen.filter((s) => s.status === 'disconnected' && s.error).length >= 2, 3000);
  const lost = seen.filter((s) => s.status === 'disconnected' && s.error);
  assert.ok(lost.length && lost.every((s) => s.standbyDrop), 'chaque échec le dit');
  net.down = false;
  await until(() => avr.status === 'connected', 3000);
  assert.ok(!avr.standbyDrop, 'oublié une fois reconnecté');
});

test('coupure sans mise en veille, ou veille réseau active : pas ce message', async (t) => {
  const a = make(t, { profile: 'fy11' });
  const seenA = []; a.avr.on('status', (s) => seenA.push(s));
  a.avr.connect('x', 23); await synced(a.avr);
  a.net.down = true; a.net.sock.destroy();
  await until(() => seenA.filter((s) => s.status === 'disconnected').length >= 2, 3000);
  assert.ok(seenA.every((s) => !s.standbyDrop), 'ampli allumé');

  const b = make(t, { profile: 'mid' });
  const seenB = []; b.avr.on('status', (s) => seenB.push(s));
  b.avr.connect('x', 23); await synced(b.avr);
  assert.equal(b.avr.state.params.STJ, 1);
  b.avr.send('PF');
  await until(() => b.avr.state.power === false, 1500);
  b.net.down = true; b.net.sock.destroy();
  await until(() => seenB.filter((s) => s.status === 'disconnected').length >= 2, 3000);
  assert.ok(seenB.every((s) => !s.standbyDrop), 'veille réseau active : la cause est ailleurs');
});

test('écran : réseau coupé en veille, ni alerte ni diagnostic, mais où activer la veille réseau', () => {
  const boot = src('public/boot.js');
  assert.match(boot, /if \(d\.standbyDrop\) \{ setConnState\(\{ title: 'Le récepteur a coupé son réseau en veille'/);
  assert.match(boot, /Network Standby/);
});
