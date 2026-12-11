'use strict';
// Ampli trouvé en veille à la connexion : il ne répond alors qu'à « ?P ». Une fois allumé, tout ce qui n'a pas pu
// être lu l'est, et les accusés « R » reçus en veille ne le font pas passer pour un ampli à commandes réduites.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };

// asleep(cmd) : réponse de l'ampli en veille à tout ce qui n'est ni « ?P » ni l'allumage
function make(t, profile, asleep) {
  const dev = createDevice({ demo: true, profile });
  dev.state.power = false;
  const written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      const lines = dev.state.power || cmd === '?P' || cmd === 'PO' || cmd === '' ? dev.handle(cmd) : asleep(cmd);
      setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 3);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.helloMs = 30; avr.followMs = 60;
  t.after(() => avr.disconnect());
  return { avr, dev, written };
}
const idle = (avr) => until(() => avr.status === 'connected' && avr.state.power != null && !avr.lowQueue.length && !avr.timer && !avr.refreshing);

test('ampli en veille qui accuse tout par « R » : pas pris pour un ampli à commandes réduites ; allumé, tout est relu', async (t) => {
  const { avr } = make(t, 'fy11', () => ['R']);
  avr.connect('x', 23); await idle(avr);
  assert.equal(avr.state.power, false);
  assert.ok(!avr.state.limited, 'pas « commandes réduites »');
  avr.send('PO');
  await until(() => avr.state.power === true && avr.state.model && avr.state.levels && avr.state.eq && avr.state.params.ATH !== undefined && avr.state.z2.power != null && avr.state.mode);
  assert.ok(!avr.state.limited);
});

test('ampli en veille qui ne répond qu\'à « ?P » : allumé (télécommande ou appli), niveaux, réglages et modèle sont lus', async (t) => {
  const { avr, dev, written } = make(t, 'fy11', () => []);
  avr.connect('x', 23);
  await until(() => avr.state.power === false && written.length > 8);   // la lecture est en cours, sans aucune réponse
  assert.equal(avr.state.levels, null);
  dev.state.power = true; avr.sock.emit('data', 'PWR0\r\n');   // allumé à la télécommande : l'ampli l'annonce
  await until(() => avr.state.model && avr.state.levels && avr.state.params.ATH !== undefined && avr.state.volume != null);
  await until(() => !avr.lowQueue.length && !avr.refreshing);
  const asked = written.filter((c) => c === '?RGD').length;
  assert.ok(asked <= 2, `modèle demandé ${asked} fois : la lecture en cours est reprise du début, pas doublée`);
});

test('ampli à commandes réduites trouvé en veille : reconnu comme tel une fois allumé', async (t) => {
  const { avr } = make(t, 'limited', () => ['R']);
  avr.connect('x', 23); await idle(avr);
  // Rythme proche du vrai (80 ms) : les « R » des 2 s qui suivent une commande de l'utilisateur ne comptent pas ; à 5 ms
  // par question, toute la lecture tiendrait dans ces 2 s (cas des minuteries précises de Linux)
  avr.gapMs = 20;
  avr.send('PO');
  await until(() => avr.state.power === true && avr.state.limited === true && avr.state.volume != null);
});

test('ampli allumé à la connexion, mis en veille puis rallumé : pas de relecture complète, seulement le suivi habituel', async (t) => {
  const { avr, dev, written } = make(t, 'fy11', () => []);
  dev.state.power = true;
  avr.connect('x', 23); await idle(avr);
  await until(() => !!avr.state.model);
  avr.send('PF'); await until(() => avr.state.power === false);
  const n = written.length;
  avr.send('PO'); await until(() => avr.state.power === true);
  await wait(400);
  assert.ok(written.length - n < 30, `${written.length - n} commandes après le rallumage`);
});
