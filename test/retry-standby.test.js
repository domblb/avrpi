'use strict';
// Correctif 1.5.6 : veille confirmée contre redémarrage réseau, recherche d'adresse, reprises E02 inutiles.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');

function classic(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const sent = [], changes = [], infos = [], rejected = [], stored = { host: 'sim', port: 23 };
  let scans = 0;
  class Socket extends EventEmitter {
    setEncoding() {} setTimeout() {} destroy() {}
    write(d) { if (d.trim()) sent.push(d.trim()); }
  }
  const avr = new Avr({ createSocket: () => new Socket() });
  createEngine({ avr, discoverFn: async () => { scans++; return []; }, store: { getConfig: () => stored, saveConfig: (v) => Object.assign(stored, v), loadPresets: () => [] } });
  avr.refresh = () => {}; avr.gapMs = 10;
  avr.on('status', (s) => changes.push(s)); avr.on('linkInfo', (i) => infos.push(i)); avr.on('rejected', (r) => rejected.push(r));
  avr.connect('sim', 23); const sock = avr.sock; sock.emit('connect');
  const data = (s) => sock.emit('data', s + '\r');
  const advance = (ms) => { for (let i = 0; i < ms; i += 10) t.mock.timers.tick(10); };
  const drop = (err) => { if (err) sock.emit('error', new Error(err)); sock.emit('close'); };
  t.after(() => avr.disconnect());
  return { avr, sent, changes, infos, rejected, data, advance, drop, scans: () => scans };
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

test('allumage puis veille confirmée : la coupure est la veille, pas un redémarrage', (t) => {
  const r = classic(t);
  r.data('PWR1'); r.avr.send('PO'); r.advance(200); r.data('PWR0');
  r.advance(2000); r.avr.send('PF'); r.advance(100); r.data('PWR1'); r.advance(1000);
  r.drop('offline');
  const last = r.changes.at(-1);
  assert.equal(last.standbyDrop, true); assert.ok(!last.rebooting);
});

test('allumage puis coupure ampli allumé : toujours annoncé comme redémarrage', (t) => {
  const r = classic(t);
  r.data('PWR1'); r.avr.send('PO'); r.advance(200); r.data('PWR0'); r.advance(1000);
  r.drop('offline');
  const last = r.changes.at(-1);
  assert.equal(last.rebooting, true); assert.ok(!last.standbyDrop);
});

test('veille confirmée : aucune recherche de nouvelle adresse ; panne ordinaire : recherche lancée', async (t) => {
  const r = classic(t);
  r.data('PWR0'); r.data('STJ0'); r.advance(200); r.data('PWR1');
  r.drop('offline'); await flush();
  assert.ok(r.changes.at(-1).standbyDrop); assert.equal(r.scans(), 0);
});

test('panne ampli allumé : la recherche de nouvelle adresse reste lancée', async (t) => {
  const r = classic(t);
  r.data('PWR0'); r.advance(200);
  r.drop('offline'); await flush();
  assert.equal(r.scans(), 1);
});

test('fermeture propre après veille : annoncée comme veille réseau, aussi à l\'écran', (t) => {
  const r = classic(t);
  r.data('PWR0'); r.advance(100); r.data('PWR1'); r.advance(100);
  r.drop(null);
  const last = r.changes.at(-1);
  assert.equal(last.standbyDrop, true); assert.ok(!last.error);
  const boot = fs.readFileSync(path.join(__dirname, '..', 'public', 'boot.js'), 'utf8');
  assert.match(boot, /d\.status === 'disconnected' && \(d\.error \|\| d\.standbyDrop\) && d\.host/);
});

test('Basic connu via SSA2 : réglage audio refusé E02 sans reprise, refus dit et journalisé', (t) => {
  const r = classic(t);
  r.data('PWR0'); r.data('SSA2');
  r.avr.send('1TO');
  for (let i = 0; i < 5; i++) { r.advance(30); r.data('E02'); r.advance(500 * (i + 1)); }
  assert.deepEqual(r.sent, ['1TO']);
  assert.deepEqual(r.rejected, [{ cmd: '1TO', code: 'E02' }]);
  assert.ok(r.infos.includes('retryDropped=basic code=TO'));
  assert.ok(r.infos.every((i) => !/sim/.test(i)), 'rien d\'identifiant au journal');
});

test('mode Expert : le réglage audio refusé E02 est repris comme avant', (t) => {
  const r = classic(t);
  r.data('PWR0'); r.data('SSA0');
  r.avr.send('1TO'); r.advance(30); r.data('E02'); r.advance(600);
  assert.deepEqual(r.sent, ['1TO', '1TO']);
});

test('Basic : l\'entrée et le mode de fonctionnement ne sont pas concernés', (t) => {
  const r = classic(t);
  r.data('PWR0'); r.data('SSA2');
  r.avr.send('01FN'); r.advance(30); r.data('E02'); r.advance(600);
  r.avr.send('0SSA'); r.advance(30); r.data('E02'); r.advance(600);
  assert.deepEqual(r.sent, ['01FN', '01FN', '0SSA', '0SSA']);
});

test('zone principale passée en veille avant la reprise : consigne abandonnée et journalisée', (t) => {
  const r = classic(t);
  r.data('PWR0'); r.avr.send('01FN'); r.advance(20); r.data('E02');
  r.advance(150); r.data('PWR1'); r.advance(500);
  assert.deepEqual(r.sent, ['01FN']);
  assert.ok(r.infos.includes('retryDropped=standby code=FN'));
  assert.deepEqual(r.rejected, []);
});

test('zone 2 allumée, zone principale en veille : sa consigne est reprise', (t) => {
  const r = classic(t);
  r.data('PWR1'); r.data('APR0');
  r.avr.send('04ZS'); r.advance(20); r.data('E02'); r.advance(600);
  assert.deepEqual(r.sent, ['04ZS', '04ZS']);
});

test('zone 2 éteinte, zone principale en veille : sa consigne n\'est pas reprise', (t) => {
  const r = classic(t);
  r.data('PWR1'); r.data('APR1');
  r.avr.send('04ZS'); r.advance(20); r.data('E02'); r.advance(600);
  assert.deepEqual(r.sent, ['04ZS']);
});

test('allumage tout juste demandé : la consigne refusée pendant le démarrage est reprise', (t) => {
  const r = classic(t);
  r.data('PWR1'); r.avr.send('PO'); r.advance(150);
  r.avr.send('04FN'); r.advance(30); r.data('E02'); r.advance(600);
  assert.deepEqual(r.sent.filter((c) => c === '04FN'), ['04FN', '04FN']);
});

test('journal : relance remplacée par une demande plus récente, bilan de la liaison à sa fermeture', (t) => {
  const r = classic(t);
  r.data('PWR0');
  r.avr.send('101VL'); r.advance(20); r.data('E02');
  r.avr.send('VD'); r.advance(600);
  assert.deepEqual(r.sent.filter((c) => c === '101VL'), ['101VL'], 'la consigne remplacée ne repart pas');
  assert.ok(r.infos.includes('retryDropped=superseded code=VL'), r.infos.join(' | '));
  r.drop('offline');
  assert.ok(r.infos.includes('linkStats sent=2 retried=0 dropped=1 refused=0'), r.infos.join(' | '));
  assert.ok(r.infos.every((i) => !/sim/.test(i)), 'rien d\'identifiant au journal');
});

// Relevés par la relecture de Neon
test('relance après silence en attente dans la file : remplacée par un « − » demandé entre-temps', (t) => {
  const r = classic(t);
  r.data('PWR0');
  r.avr.send('121VL'); r.advance(1190);
  r.avr.send('?FL', { low: true }); r.advance(20);   // la relance arrive pendant que « ?FL » attend sa réponse
  r.avr.send('VD'); r.advance(1500);
  assert.deepEqual(r.sent.filter((c) => c === '121VL' || c === 'VD'), ['121VL', 'VD']);
});

test('relance après refus en attente, limite abaissée : la consigne part ramenée au plafond', (t) => {
  const r = classic(t);
  r.data('PWR0');
  r.avr.send('151VL'); r.advance(20); r.data('B00');
  r.avr.capVolume('volume', 125); r.advance(600);
  assert.deepEqual(r.sent.filter((c) => /VL$/.test(c)), ['151VL', '125VL']);
});

test('zone 2 tout juste allumée, zone principale en veille : sa consigne refusée est reprise', (t) => {
  const r = classic(t);
  r.data('PWR1'); r.data('APR1');
  r.avr.send('APO'); r.advance(20);
  r.avr.send('04ZS'); r.advance(20); r.data('E02'); r.advance(600);
  assert.deepEqual(r.sent.filter((c) => c === '04ZS'), ['04ZS', '04ZS']);
});

test('zone 2 éteinte après un refus, juste après son allumage : sa consigne n\'est pas reprise', (t) => {
  const r = classic(t);
  r.data('PWR0'); r.data('APR0');
  r.avr.send('APO'); r.advance(20);
  r.avr.send('04ZS'); r.advance(20); r.data('E02');
  r.avr.send('APF'); r.advance(20); r.data('APR1'); r.advance(600);
  assert.deepEqual(r.sent.filter((c) => c === '04ZS'), ['04ZS']);
});
