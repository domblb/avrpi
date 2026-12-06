'use strict';
// Amplis à jeu de commandes réduit (diagnostic d'un VSX-828) : ils accusent réception (« R ») de tout ce qu'ils ne
// connaissent pas. L'appli les reconnaît, écourte la lecture initiale et règle le volume pas à pas.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');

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
const BASIC = ['?P', '?V', '?M', '?F', '?AP', '?ZV', '?ZS', '?Z2M', '?RGD'];

test('commandes réduites : reconnu aux accusés « R », la lecture initiale s\'arrête là', async () => {
  const { avr, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  const s = avr.state;
  assert.equal(s.limited, true);
  assert.equal(s.model, 'VSX-828');
  assert.deepEqual([s.power, s.volume, s.mute, s.input], [true, 91, false, '02']);
  assert.deepEqual([s.z2.power, s.z2.volume, s.z2.input], [false, 0, '02'], 'la zone 2 répond');
  assert.equal(s.mode, null, 'pas de mode d\'écoute : l\'ampli ne le dit pas');
  assert.equal(s.tuner.freq, null);
  assert.ok(written.length < 25, `lecture écourtée (${written.length} questions au lieu de plus de 200)`);
  assert.ok(!written.some((c) => c.startsWith('?RGB')), 'les noms d\'entrées ne sont pas demandés');
  avr.disconnect();
});

test('commandes réduites : une relecture ne pose que les questions connues, le diagnostic complet pose tout', async () => {
  const { avr, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  written.length = 0;
  avr.refresh(); await synced(avr);
  assert.deepEqual(written, BASIC, 'reconnexion : neuf questions');
  written.length = 0;
  avr.refresh({ full: true }); await synced(avr);
  assert.ok(written.length > 200, 'diagnostic complet : toutes les questions, pour le rapport');
  assert.equal(avr.state.limited, true);
  avr.disconnect();
});

test('commandes réduites : volume absolu accusé sans effet, réglage pas à pas', async () => {
  const { avr, dev, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  written.length = 0;
  // VSX-828 : connu pour refuser le volume absolu, les pas partent tout de suite
  avr.send('095VL');
  await until(() => dev.state.volume === 95);
  assert.ok(avr.isStepOnly());
  assert.deepEqual(written, ['VU', 'VU']);
  // Autre modèle du même genre, inconnu : la consigne part, revient avec un simple « R », et l'appli passe aux pas
  avr.state.model = 'VSX-999'; written.length = 0;
  assert.equal(avr.isStepOnly(), false);
  avr.send('097VL');
  await until(() => dev.state.volume === 97);
  assert.ok(avr.isStepOnly());
  assert.deepEqual(written, ['097VL', 'VU']);
  avr.disconnect();
});

test('commandes réduites : pas de questions de suivi après un changement d\'entrée', async () => {
  const { avr, dev, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  written.length = 0;
  avr.send('04FN');
  await until(() => dev.state.input === '04');
  await wait(1800);
  assert.deepEqual(written, ['04FN']);
  avr.disconnect();
});

test('ampli complet : jamais pris pour un ampli à commandes réduites', async () => {
  // Des touches de télécommande pressées pendant la lecture répondent « R » : sans conséquence
  const keys = make('fy11', (c) => (c === 'CUP' ? ['R'] : null));
  keys.avr.connect('x', 8102);
  await until(() => keys.avr.status === 'connected');
  for (let i = 0; i < 6; i++) keys.avr.send('CUP');
  await synced(keys.avr);
  assert.equal(keys.avr.state.limited, false);
  assert.ok(keys.avr.state.names['26'], 'la lecture est allée au bout');
  keys.avr.disconnect();
  // Un ampli qui dit son mode d'écoute reste complet, même si quelques questions reçoivent « R »
  const odd = make('fy11', (c) => (/^\?(BP|YV|ZT|Z3M|ZEP|HZV)$/.test(c) ? ['R'] : null));
  odd.avr.connect('x', 8102); await synced(odd.avr);
  assert.equal(odd.avr.state.limited, false);
  assert.equal(odd.avr.state.mode, '0010');
  odd.avr.disconnect();
});

test('allumage depuis la veille : un retour chariot seul réveille l\'ampli avant « PO »', async () => {
  const { avr, dev, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  avr.send('PF');
  await until(() => avr.state.power === false);
  await until(() => !avr.timer);
  written.length = 0;
  avr.send('PO');
  await until(() => avr.state.power === true && dev.state.power === true);
  assert.deepEqual(written.slice(0, 2), ['', 'PO']);
  // Ampli déjà allumé : pas de réveil
  await until(() => !avr.timer);
  written.length = 0;
  avr.send('PO');
  await until(() => written.length >= 1);
  assert.equal(written[0], 'PO');
  avr.disconnect();
});
