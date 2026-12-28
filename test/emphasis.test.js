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

test('voix : centre déjà presque au maximum (VSX-921, +11 dB), les autres enceintes baissent de ce qui manque', () => {
  const high = [60, 72, 35, 37, 43, 45, 36, null, null, null, null, 33];
  const l = E.levelsFor(high, CH, { voice: 12, bass: 0 });   // +6 dB demandés, +1 dB possible
  assert.strictEqual(l[CH.indexOf('C')], 74);
  assert.strictEqual(l[CH.indexOf('FL')], 50, 'avant : −5 dB');
  assert.strictEqual(l[CH.indexOf('FR')], 26, 'pas sous le minimum de l’ampli');
  assert.strictEqual(l[CH.indexOf('SW')], 26, 'le caisson suit, borné lui aussi');
  assert.strictEqual(E.overflow(high, CH, 12), 10);
  assert.strictEqual(E.overflow(base, CH, 12), 0);
  // La position du curseur ne se lit plus sur le centre : elle est retenue
  const kept = { levels: high, set: l, off: { voice: 12, bass: 0 } };
  assert.deepStrictEqual(E.offsets(l, kept, CH), { voice: 12, bass: 0 });
  assert.deepStrictEqual(E.offsets(high, kept, CH), { voice: 0, bass: 0 }, 'origine remise : curseurs à 0');
});

test('course des curseurs : jamais une valeur que l’ampli ne peut pas prendre', () => {
  assert.deepStrictEqual(E.range('voice', base, CH), { min: -12, max: 24 });
  assert.deepStrictEqual(E.range('bass', base, CH), { min: -12, max: 24 });
  const at = (c, sw) => { const l = [...base]; l[1] = c; l[11] = sw; return l; };
  assert.deepStrictEqual(E.range('voice', at(26, 50), CH), { min: 0, max: 24 }, 'centre à −12 dB : rien à baisser');
  assert.deepStrictEqual(E.range('voice', at(74, 50), CH), { min: -12, max: 24 });
  assert.deepStrictEqual(E.range('bass', at(50, 70), CH), { min: -12, max: 4 });
  assert.deepStrictEqual(E.range('bass', at(50, 33), CH), { min: -7, max: 24 });
  assert.deepStrictEqual(E.range('bass', null, CH), { min: -12, max: 24 });
});

test('enceinte réglée ailleurs : son origine suit, « Réglage d’origine » rend toujours le centre d’avant', () => {
  const written = E.levelsFor(base, CH, { voice: 8, bass: 0 }), kept = { levels: base, set: written, off: { voice: 8, bass: 0 } };
  const moved = [...written]; moved[0] = 56;   // avant gauche +3 dB dans l'onglet Enceintes
  const b = E.rebase(moved, kept, CH);
  assert.strictEqual(b.levels[0], 56);
  assert.strictEqual(b.levels[1], 44, 'centre : origine gardée, pas celle déjà montée');
  assert.deepStrictEqual(E.offsets(moved, b, CH), { voice: 8, bass: 0 });
  assert.strictEqual(E.changedElsewhere(moved, b), false);
  assert.strictEqual(E.rebase(written, kept, CH), kept, 'rien n’a changé');
  const sub = [...written]; sub[11] = 40;   // caisson réglé à la main : son nouveau 0, la voix garde sa position
  const s = E.rebase(sub, kept, CH);
  assert.deepStrictEqual([s.levels[11], s.levels[1], E.offsets(sub, s, CH)], [40, 44, { voice: 8, bass: 0 }]);
  const mid = [...written]; mid[1] = 47;
  const c = E.rebase(mid, kept, CH);
  assert.deepStrictEqual([c.levels[1], E.offsets(mid, c, CH)], [47, { voice: 0, bass: 0 }]);
  assert.strictEqual(E.rebase([48, 48, 48, ...written.slice(3)], kept, CH), null, 'préréglage ou nouvelle mesure : nouvelle origine');
});

test('mode d’écoute : enceinte centrale muette, ou toutes les enceintes identiques', () => {
  const names = { '0001': 'STEREO', '0006': 'AUTO SURROUND', '0008': 'PURE DIRECT', '0013': 'PRO LOGIC2 MOVIE', '0112': 'EXTENDED STEREO', 5000: 'ALL CH STEREO', 5001: 'DIRECT' };
  const out = (...on) => CH.map((c) => on.includes(c));
  const path = (mode, output) => E.voicePath(mode, names, output, CH);
  assert.strictEqual(path('0008', out('FL', 'FR')), 'silent', 'Pure Direct, source stéréo');
  assert.strictEqual(path('0006', out('FL', 'FR')), 'silent', 'Auto Surround, source stéréo');
  assert.strictEqual(path('0006', out('FL', 'C', 'FR', 'SL', 'SR')), null, 'Auto Surround, film multicanal');
  assert.strictEqual(path('0013', out('FL', 'C', 'FR')), null);
  assert.strictEqual(path('0112', out('FL', 'C', 'FR')), 'all');
  assert.strictEqual(path('5000', undefined), 'all');
  assert.strictEqual(path('0001', undefined), 'silent', 'sorties inconnues : le nom suffit');
  assert.strictEqual(path('5001', undefined), null, 'on ne sait pas : rien n’est affirmé');
  assert.strictEqual(path('0013', out()), null, 'aucun son : rien n’est affirmé');
});

test('carte sans jargon : ni « LFE », ni « tonalité », ni « Dialog Enhancement » dans les titres', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'emphasis.js'), 'utf8');
  assert.match(src, /'Voix et basses'/);
  assert.doesNotMatch(src, /text: 'Emphase'/);
  assert.doesNotMatch(src, /'Graves \(tonalité\)'/);
});
