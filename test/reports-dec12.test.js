'use strict';
// Rapports du 12 décembre 2026 : nom de l'ampli affiché avec sa longueur et ses guillemets (SC-2023, SC-LX58, SC-LX87,
// VSX-924) et extinction renvoyée quatre fois après avoir pourtant réussi (SC-2023, dernier renvoi 170 ms après la
// remise en marche).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { parseLine } = require('../lib/protocol');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };

// Récepteur simulé en mémoire ; intercept(cmd) peut remplacer la réponse (null = comportement normal).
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

test('nom de l\'ampli : « SSO07"SC-2023" » se lit SC-2023, sans la longueur ni les guillemets', () => {
  assert.deepEqual(parseLine('SSO07"SC-2023"'), { path: 'friendlyName', value: 'SC-2023' });
  assert.deepEqual(parseLine('SSO12"Home Cinema "'), { path: 'friendlyName', value: 'Home Cinema' });
  assert.deepEqual(parseLine('SSO"Salon"'), { path: 'friendlyName', value: 'Salon' });
  // Forme sans guillemets : gardée telle quelle, chiffres compris
  assert.deepEqual(parseLine('SSOSalon de Dom'), { path: 'friendlyName', value: 'Salon de Dom' });
  assert.deepEqual(parseLine('SSO07 Salon'), { path: 'friendlyName', value: '07 Salon' });
});

test('extinction confirmée par PWR1 : un E02 qui suit n\'est pas pris pour un refus, PF ne repart pas', async () => {
  // Relevé sur un SC-2023 : « PF » → PWR1 puis E02 ; l'appli renvoyait PF à 0,5 s, 1 s, 1,5 s et 2 s, puis notait un refus
  const { avr, written } = make('fy11', (c) => (c === 'PF' ? (written.filter((w) => w === 'PF').length === 1 ? ['PWR1', 'E02'] : ['E02']) : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('PF');
  await until(() => avr.state.power === false);
  await wait(800);
  assert.equal(written.filter((c) => c === 'PF').length, 1);
  assert.deepEqual(rejected, []);
  avr.disconnect();
});

test('PF refusé pour l\'instant, puis PO : l\'extinction en attente de renvoi est abandonnée', async () => {
  const { avr, written } = make('fy11', (c) => (c === 'PF' ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  avr.send('PF');
  await until(() => written.includes('PF'));
  await wait(100);
  avr.send('PO');
  await until(() => written.includes('PO'));
  await wait(900);
  assert.equal(written.filter((c) => c === 'PF').length, 1, 'PF ne doit pas repartir après PO');
  avr.disconnect();
});

test('PF refusé pour l\'instant, sans contre-ordre : toujours renvoyé (comportement gardé)', async () => {
  let busy = 2;
  const { avr, dev, written } = make('fy11', (c) => (c === 'PF' && busy-- > 0 ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  avr.send('PF');
  await until(() => dev.state.power === false, 6000);
  assert.equal(written.filter((c) => c === 'PF').length, 3);
  avr.disconnect();
});

test('sourdine : MF occupé (B00), puis MO : le contre-ordre annule aussi le renvoi en attente', async () => {
  const { avr, written } = make('fy11', (c) => (c === 'MF' ? ['B00'] : null));
  avr.connect('x', 23); await synced(avr);
  avr.send('MF');
  await until(() => written.includes('MF'));
  await wait(100);
  avr.send('MO');
  await until(() => written.includes('MO'));
  await wait(900);
  assert.equal(written.filter((c) => c === 'MF').length, 1, 'MF ne doit pas repartir après MO');
  avr.disconnect();
});

test('SC-2023 et VSX-830 : confirmés par leurs propriétaires (découverte guidée, 7 et 6 « oui », aucun « non »)', () => {
  const Guided = require('../public/guided.js');
  assert.equal(Guided.isConfirmed('SC-2023'), true);
  assert.equal(Guided.isConfirmed('VSX-830'), true);
  // Les amplis à commandes réduites restent invités à la découverte guidée
  assert.equal(Guided.isConfirmed('VSX-527'), false);
  assert.equal(Guided.isConfirmed('VSX-528'), false);
  const page = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'site', 'index.html'), 'utf8');
  const tier = (title) => { const at = page.indexOf(`</span>${title}</h3>`); assert.ok(at > 0, title); return /<p class="tier-models">([^<]*)<\/p>/.exec(page.slice(at))[1].split(', '); };
  for (const m of ['SC-2023', 'VSX-830']) { assert.ok(tier('Confirmed by users').includes(m), m); assert.ok(!tier('Supported by the protocol').includes(m), m); }
  for (const m of ['VSX-527', 'VSX-528']) { assert.ok(tier('Basic control').includes(m), m); assert.ok(!tier('Basic control, to be confirmed').includes(m), m); }
});
