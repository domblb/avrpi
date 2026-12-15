'use strict';
// Rapport du 13 décembre 2026 (SC-LX87, appli 1.5.4) : l'ampli répond E02 à toute commande de tonalité de la zone 2
// (ZGA, ZGB, ZGC). L'appli renvoyait chaque consigne quatre fois (97 écritures refusées en deux minutes et demie) puis notait deux erreurs
// au journal à chaque essai, sans rien dire sous le réglage. Cause la plus probable, lue dans le manuel de l'ampli
// (page 106) : sa configuration d'enceintes « 7.1ch + ZONE 2 » (SSF13 dans tous ses rapports), dans laquelle la tonalité
// de la zone 2 n'est pas appliquée. La zone principale était aussi en veille : rien ne permet d'en faire la cause.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const Zones = require('../public/zones');
const { PARAMS } = require('../lib/protocol');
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

test('tonalité de zone 2 refusée (E02) : signalée tout de suite, la consigne ne repart pas', async () => {
  const { avr, written } = make('modern', (c) => (/ZG[ABC]$/.test(c) && !c.startsWith('?') ? ['E02'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('45ZGB');
  await until(() => rejected.length === 1, 400);
  avr.send('0ZGA');
  await until(() => rejected.length === 2, 400);
  await wait(700);
  assert.deepEqual(rejected, [{ cmd: '45ZGB', code: 'E02' }, { cmd: '0ZGA', code: 'E02' }]);
  assert.equal(written.filter((c) => c === '45ZGB').length, 1);
  assert.equal(written.filter((c) => c === '0ZGA').length, 1);
  avr.disconnect();
});

test('refus de tonalité de zone 2 : reconnu, sans confondre avec une valeur hors limites ni un autre réglage', () => {
  for (const cmd of ['45ZGB', '53ZGC', '0ZGA', '1ZGA']) assert.equal(Zones.toneRefused({ cmd, code: 'E02' }), true, cmd);
  assert.equal(Zones.toneRefused({ cmd: '12ZGB', code: 'E06' }), false, 'hors limites : reste au journal');
  assert.equal(Zones.toneRefused({ cmd: '45ZV', code: 'E02' }), false);
  assert.equal(Zones.toneRefused({ cmd: '?ZGB', code: 'E02' }), false);
  assert.equal(Zones.toneRefused(null), false);
});

const META = { params: { SSF: JSON.parse(JSON.stringify(PARAMS.SSF)) } };
const GENERIC = "L'ampli refuse ce réglage pour l'instant.";

test('configuration d\'enceintes sans tonalité de zone 2 : celles que nomme le manuel du SC-LX87, pour ce modèle', () => {
  const fam = PARAMS.SSF.byModel.find((b) => new RegExp(b.re).test('SC-LX87'));
  assert.deepEqual(fam.noZone2Tone.codes, [13, 21]);
  assert.deepEqual(fam.noZone2Tone.codes.map((c) => fam.options[c]), ['7.1ch + ZONE2', 'Multi-ZONE Music']);
  // Lu dans le manuel du SC-LX87 seulement : pas étendu aux autres modèles de la famille sans l'avoir vérifié
  assert.ok(new RegExp(fam.noZone2Tone.re).test('SC-LX87') && !new RegExp(fam.noZone2Tone.re).test('SC-LX57'));
});

test('note sous le réglage : la cause donnée par le manuel quand la configuration d\'enceintes est en jeu', () => {
  const s = { model: 'SC-LX87', power: false, params: { SSF: 13 }, z2: { power: true, tone: true, bass: 10, treble: 2 } };
  const seen = Zones.toneSnapshot(s);
  assert.equal(Zones.toneNote(null, s, META), null);
  assert.equal(Zones.toneNote(seen, s, META), "L'ampli refuse ce réglage. D'après son manuel, la tonalité de la zone 2 n'est pas appliquée avec la configuration d'enceintes « 7.1ch + ZONE2 ».");
  // La veille de la zone principale n'y change rien : même phrase, aucun conseil sur ce point
  const on = { ...s, power: true };
  assert.equal(Zones.toneNote(Zones.toneSnapshot(on), on, META), Zones.toneNote(seen, s, META));
  // Autre configuration, autre modèle, ou configuration pas encore lue : la phrase générale
  const other = { ...s, params: { SSF: 14 } };
  assert.equal(Zones.toneNote(Zones.toneSnapshot(other), other, META), GENERIC);
  const vsx = { ...s, model: 'VSX-1021' };
  assert.equal(Zones.toneNote(Zones.toneSnapshot(vsx), vsx, META), GENERIC);
  const sibling = { ...s, model: 'SC-LX57' };
  assert.equal(Zones.toneNote(Zones.toneSnapshot(sibling), sibling, META), GENERIC, 'manuel non vérifié pour ce modèle');
  const unread = { ...s, params: {} };
  assert.equal(Zones.toneNote(Zones.toneSnapshot(unread), unread, META), GENERIC);
  assert.equal(Zones.toneNote(seen, s, {}), GENERIC, 'définitions pas encore reçues');
});

test('note sous le réglage : elle disparaît dès que quelque chose a changé sur l\'ampli', () => {
  const s = { model: 'SC-LX87', power: false, params: { SSF: 13 }, z2: { power: true, tone: true, bass: 10, treble: 2 } };
  const seen = Zones.toneSnapshot(s);
  assert.equal(Zones.toneNote(seen, { ...s, params: { SSF: 14 } }, META), null, 'configuration d\'enceintes changée');
  assert.equal(Zones.toneNote(seen, { ...s, power: true }, META), null, 'zone principale rallumée');
  assert.equal(Zones.toneNote(seen, { ...s, z2: { ...s.z2, bass: 4 } }, META), null, 'réglage enfin accepté');
  assert.equal(Zones.toneNote(seen, { ...s, z2: { ...s.z2, tone: false } }, META), null);
});

test('écran : le refus est dit sous la tonalité de la zone 2, pas au journal', () => {
  const core = src('public/core.js'), home = src('public/view-home.js');
  const handler = core.slice(core.indexOf("es.addEventListener('rejected'"));
  assert.ok(handler.indexOf('Zones.toneRefused(r)') > 0 && handler.indexOf('Zones.toneRefused(r)') < handler.indexOf('App.problem(Diag.rejectedEntry'), 'reconnu avant l\'entrée de journal');
  assert.ok(home.includes('Zones.toneNote(App.z2ToneRefused, s, App.meta)'));
});

test('les deux phrases sont traduites dans les douze langues, et aucun conseil non vérifié ne reste', () => {
  const catalog = JSON.parse(src('i18n/catalog.json'));
  const texts = [GENERIC, "L'ampli refuse ce réglage. D'après son manuel, la tonalité de la zone 2 n'est pas appliquée avec la configuration d'enceintes « {} »."];
  const dropped = "L'ampli refuse ce réglage pour l'instant. Essaie avec la zone principale allumée.";
  assert.ok(!(dropped in catalog));
  for (const text of texts) assert.ok(text in catalog, text);
  for (const lang of ['en', 'de', 'es', 'it', 'ja', 'ko', 'nl', 'pl', 'pt', 'ru', 'tr', 'zh']) {
    const dict = JSON.parse(src('i18n/' + lang + '.json'));
    assert.ok(!(dropped in dict), lang);
    for (const text of texts) assert.ok(dict[text], lang + ' : ' + text);
    assert.ok(dict[texts[1]].includes('{}'), lang + ' : nom de la configuration repris');
  }
});
