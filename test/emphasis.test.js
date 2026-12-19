'use strict';
// Carte « Voix et basses » (ex-« Emphase », 19 décembre) : deux curseurs comme la fenêtre Emphasis d'iControlAV, sans
// jargon. Voix = enceinte centrale montée, et au-delà de +6 dB les autres enceintes baissent un peu (les bruits ne
// restaient pas forts qu'à cause du centre trop timide). Basses = caisson de basses.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { EmphasisCore: E } = require('../public/emphasis');

const CH = ['FL', 'C', 'FR', 'SR', 'SBR', 'SBL', 'SL', 'FHL', 'FHR', 'FWL', 'FWR', 'SW'];
// Réglage MCACC typique : centre et caisson loin de 0 dB ; pas d'enceintes hautes ni larges (null)
const base = [50, 44, 50, 52, 50, 50, 52, null, null, null, null, 46];

test('voix : le centre monte, les autres ne bougent pas jusqu’à +6 dB', () => {
  const l = E.levelsFor(base, CH, { voice: 8, bass: 0 });
  assert.strictEqual(l[CH.indexOf('C')], 52);
  assert.deepStrictEqual(l.filter((_, i) => CH[i] !== 'C'), base.filter((_, i) => CH[i] !== 'C'));
});

test('voix au-delà de +6 dB : les enceintes d’effets baissent, jamais le caisson ni une enceinte absente', () => {
  const l = E.levelsFor(base, CH, { voice: 24, bass: 0 });   // +12 dB
  assert.strictEqual(l[CH.indexOf('C')], 68);
  assert.strictEqual(l[CH.indexOf('FL')], 44, 'avant −3 dB');
  assert.strictEqual(l[CH.indexOf('SL')], 46);
  assert.strictEqual(l[CH.indexOf('SW')], 46, 'caisson inchangé');
  assert.strictEqual(l[CH.indexOf('FHL')], null, 'enceinte absente : rien écrit');
});

test('basses : le caisson seul ; limites de l’ampli respectées (±12 dB)', () => {
  const l = E.levelsFor(base, CH, { voice: 0, bass: 24 });
  assert.strictEqual(l[CH.indexOf('SW')], 70);
  assert.strictEqual(l[CH.indexOf('C')], 44);
  const hi = E.levelsFor([...base.slice(0, 11), 70], CH, { voice: 0, bass: 24 });
  assert.strictEqual(hi[CH.indexOf('SW')], 74, 'plafonné à +12 dB');
  const lo = E.levelsFor([50, 28, ...base.slice(2)], CH, { voice: -12, bass: 0 });
  assert.strictEqual(lo[CH.indexOf('C')], 26, 'plancher −12 dB');
});

test('position des curseurs relue sur l’ampli, et réglage changé ailleurs reconnu', () => {
  const written = E.levelsFor(base, CH, { voice: 20, bass: -4 });
  assert.deepStrictEqual(E.offsets(written, { levels: base, set: written }, CH), { voice: 20, bass: -4 });
  assert.deepStrictEqual(E.offsets(base, null, CH), { voice: 0, bass: 0 }, 'sans réglage retenu : curseurs à 0');
  assert.strictEqual(E.changedElsewhere(written, { levels: base, set: written }), false);
  const moved = [...written]; moved[CH.indexOf('FL')] = 56;   // onglet Enceintes, nouvelle mesure MCACC, façade
  assert.strictEqual(E.changedElsewhere(moved, { levels: base, set: written }), true);
  assert.strictEqual(E.changedElsewhere(moved, null), false);
});

test('mode stéréo : la voix ne passe pas par l’enceinte centrale, un mode Film est proposé', () => {
  const names = { '0001': 'STEREO', '0009': 'STEREO (direct)', '0010': 'STANDARD', '0013': 'PRO LOGIC2 MOVIE', '0006': 'AUTO SURROUND' };
  assert.strictEqual(E.isStereo('0001', names), true);
  assert.strictEqual(E.isStereo('0009', names), true);
  assert.strictEqual(E.isStereo('0013', names), false);
  assert.strictEqual(E.filmMode(['0001', '0006', '0010', '0013'], names), '0013');
  assert.strictEqual(E.filmMode(['0001', '0006', '0010'], names), '0010');
  assert.strictEqual(E.filmMode(['0001'], names), null);
  // eISCP : ses propres noms
  assert.strictEqual(E.filmMode(['5000', '5001'], { 5000: 'Stereo', 5001: 'Dolby Surround' }), '5001');
});

test('carte sans jargon : ni « LFE », ni « tonalité », ni « Dialog Enhancement » dans les titres', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'emphasis.js'), 'utf8');
  assert.match(src, /'Voix et basses'/);
  assert.doesNotMatch(src, /text: 'Emphase'/);
  assert.doesNotMatch(src, /'Graves \(tonalité\)'/);
});
