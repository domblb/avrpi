'use strict';
// Rapports du 16 et du 17 décembre 2026 (appli 1.5.3 à 1.5.5).
// - VSX-923 (préréglage appliqué pendant la première lecture) : l'ampli répond à « ?ILV » par un bloc factice (tout à
//   0 dB) puis donne ses vrais niveaux par enceinte (« CLV »). « ?ILV » étant posée avant les questions par enceinte,
//   l'appli se croyait sur un ampli à bloc ILV ; le préréglage est parti en « 5357…ILV », refusé (« E04 ») : niveaux du
//   préréglage perdus, et le journal montrait le code brut.
// - Le même préréglage portait « Effect » à 00 (valeur que l'ampli donne quand le réglage ne s'applique pas, hors de la
//   plage 10 à 90) : « 00ATT » refusé « E06 », et le journal accusait le modèle (« valeur hors limites »).
// - VSX-2021 (découverte guidée, étape « Veille et allumage ») : éteint, il quitte le réseau en quelques secondes ;
//   « PO » ne lui parvient plus, la liaison tombe, et l'appli annonçait « Le récepteur redémarre son réseau » (elle
//   allait attendre un retour qui ne viendra pas) au lieu de dire qu'il a coupé son réseau en veille.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createDevice } = require('../lib/fake-device');
const { QUERIES } = require('../lib/protocol');
const { buildCommands } = require('../lib/presets-core');
const Diag = require('../public/journal');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };

/* --- Niveaux : bloc ILV factice d'un ampli à niveaux par enceinte --- */
test('lecture complète : les niveaux par enceinte sont demandés avant le bloc ILV', () => {
  const ilv = QUERIES.indexOf('?ILV');
  const clv = QUERIES.filter((q) => /^\?[A-Z_]{3}CLV$/.test(q)).map((q) => QUERIES.indexOf(q));
  assert.ok(ilv >= 0 && clv.length >= 12);
  assert.ok(clv.every((i) => i < ilv), 'chaque « ?…CLV » part avant « ?ILV »');
});

test('ampli à niveaux par enceinte qui répond aussi « ?ILV » (bloc factice) : jamais pris pour un ampli à bloc ILV', async (t) => {
  const dev = createDevice({ demo: true, profile: 'mid' });
  const fake = 'ILV' + '50'.repeat(17);
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) {
      const cmd = d.trim();
      const lines = cmd === '?ILV' ? [fake] : dev.handle(cmd);
      setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 3);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5;
  t.after(() => avr.disconnect());
  const modes = new Set();
  avr.on('state', (s) => { if (s.levelsMode) modes.add(s.levelsMode); });
  avr.connect('x', 23);
  await until(() => avr.status === 'connected' && avr.state.model && !avr.lowQueue.length && !avr.refreshing && !avr.timer);
  assert.equal(avr.state.levelsMode, 'CLV');
  assert.deepEqual([...modes], ['CLV'], 'un préréglage appliqué pendant la lecture serait parti en bloc ILV');
});

test('refus d\'un bloc de niveaux ou de l\'égaliseur : le journal nomme le réglage, pas le code brut', () => {
  assert.deepEqual(Diag.rejectedWhat({ cmd: '535750474750505050505050505050505050ILV', code: 'E04' }), { label: 'Niveaux des enceintes' });
  assert.deepEqual(Diag.rejectedWhat({ cmd: '0062605957545558606250ATB', code: 'E02' }), { label: 'Égaliseur' });
});

/* --- Préréglage : valeur hors de la plage du réglage --- */
test('préréglage : une valeur hors de la plage d\'un réglage (Effect à 00) n\'est pas écrite, les autres le sont', () => {
  const cmds = buildCommands({ params: { ATT: 0, ATP: 3, ATR: 50, ATE: 97, ATW: 1, ATM: 9, IS: 7 } });
  assert.ok(!cmds.includes('00ATT'), cmds.join(' '));
  assert.ok(!cmds.some((c) => /ATM$/.test(c)), 'LFE Attenuator : code 9 inconnu');
  assert.ok(!cmds.some((c) => /IS$/.test(c)), 'Phase Control : code 7 inconnu');
  // Center Width sur deux chiffres depuis les rapports du 18 décembre (voir reports-dec18.test.js)
  for (const c of ['03ATP', '50ATR', '97ATE', '1ATW']) assert.ok(cmds.includes(c), `${c} : ${cmds.join(' ')}`);
  assert.ok(buildCommands({ params: { ATT: 9 } }).includes('09ATT'), 'Effect 90 reste écrit');
});

/* --- VSX-2021 : réseau coupé en veille, « allumer » jamais reçu --- */
function classic(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const changes = [], stored = { host: 'sim', port: 23 };
  class Socket extends EventEmitter {
    setEncoding() {} setTimeout() {} destroy() {}
    write() {}
  }
  const avr = new Avr({ createSocket: () => new Socket() });
  createEngine({ avr, discoverFn: async () => [], store: { getConfig: () => stored, saveConfig: (v) => Object.assign(stored, v), loadPresets: () => [] } });
  avr.refresh = () => {}; avr.gapMs = 10;
  avr.on('status', (s) => changes.push(s));
  avr.connect('sim', 23); const sock = avr.sock; sock.emit('connect');
  const data = (s) => sock.emit('data', s + '\r');
  const advance = (ms) => { for (let i = 0; i < ms; i += 10) t.mock.timers.tick(10); };
  const drop = (err) => { if (err) sock.emit('error', new Error(err)); sock.emit('close'); };
  t.after(() => avr.disconnect());
  return { avr, changes, data, advance, drop };
}

test('éteint puis « allumer » resté sans réponse, liaison tombée : veille réseau coupée, pas un redémarrage', (t) => {
  const r = classic(t);
  r.data('PWR0'); r.advance(500);
  r.avr.send('PF'); r.advance(100); r.data('PWR1');
  r.advance(5000);
  r.avr.send('PO'); r.advance(10000);   // aucune réponse : l'ampli a quitté le réseau
  r.drop('offline');
  const last = r.changes.at(-1);
  assert.equal(last.standbyDrop, true, JSON.stringify(last));
  assert.ok(!last.rebooting, JSON.stringify(last));
});

test('« allumer » entendu (PWR0) puis liaison tombée : toujours un redémarrage du réseau', (t) => {
  const r = classic(t);
  r.data('PWR0'); r.advance(500);
  r.avr.send('PF'); r.advance(100); r.data('PWR1');
  r.advance(5000);
  r.avr.send('PO'); r.advance(200); r.data('PWR0'); r.advance(2000);
  r.drop('offline');
  const last = r.changes.at(-1);
  assert.equal(last.rebooting, true, JSON.stringify(last));
  assert.ok(!last.standbyDrop);
});
