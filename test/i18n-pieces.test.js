'use strict';
// Textes assemblés par morceaux : le traducteur ne connaît que des phrases entières, donc un morceau collé à une valeur
// reste en français dans toutes les autres langues. Ici on fait passer par le traducteur ce que les écrans affichent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Diag = require('../public/journal');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
// Traducteur de l'appli, chargé avec le dictionnaire d'une langue
async function translator(lang, dict = JSON.parse(read(`i18n/${lang}.json`))) {
  const ctx = { document: { documentElement: {}, title: '', createTreeWalker: () => ({ nextNode: () => null }) }, window: { dispatchEvent() {} },
    CustomEvent: class {}, NodeFilter: { SHOW_TEXT: 4, SHOW_ELEMENT: 1 }, localStorage: { getItem: () => null, setItem() {} }, navigator: { languages: ['fr'] }, WeakMap, Map, RegExp, Promise, JSON, String, Object };
  vm.createContext(ctx);
  vm.runInContext(read('public/i18n.js') + '\nthis.I18N = I18N;', ctx);
  ctx.I18N.register(lang, dict);
  await ctx.I18N.set(lang, false);
  return ctx.I18N.t;
}
const FRENCH = /\b(reste|indisponible|actuels|origine|disponible|cette|appliqué|commandes|envoyées|annoncé|réseau|balayage|trouvé)\b/i;

test('phrases à valeur : traduites en entier, sans morceau resté en français', async () => {
  const t = await translator('en');
  const samples = [
    "« PQLS » refusé par l'ampli (reste sur 1) : indisponible avec la source ou le mode d'écoute actuels",
    "« PQLS » refusé par l'ampli : indisponible avec la source ou le mode d'écoute actuels",
    "n°05 · d'origine : DVD",
    'SR0010 · non disponible avec cette source',
    '« Film » appliqué · commandes envoyées : 1',
    Diag.foundBy('ssdp'), Diag.foundBy('verified'),
  ];
  for (const s of samples) {
    const out = t(s);
    assert.notEqual(out, s, `non traduit : ${s}`);
    assert.doesNotMatch(out, FRENCH, `${s} -> ${out}`);
  }
  assert.equal(Diag.foundBy('autre'), 'autre', 'origine inconnue : affichée telle quelle');
});

test('« Plus » : l\'onglet veut dire « davantage », pas le mode PLUS du caisson', async () => {
  const want = { en: 'More', de: 'Mehr', nl: 'Meer', pl: 'Więcej', ru: 'Ещё', ja: 'その他', it: 'Altro' };
  for (const [lang, word] of Object.entries(want)) assert.equal((await translator(lang))('Plus'), word, lang);
  assert.match(read('public/view-install.js'), /1: 'PLUS'/, 'le réglage du caisson porte le nom que lui donne l\'ampli');
});

test('état d\'une sortie : « inactive » traduit dans chaque langue (accordé avec « sortie »)', async () => {
  const want = { de: 'inaktiv', es: 'inactiva', ru: 'неактивен', ja: '無効' };
  for (const [lang, word] of Object.entries(want)) assert.equal((await translator(lang))('inactive'), word, lang);
});

test('écrans : plus de morceau collé à une valeur, ni de virgule décimale française', () => {
  const install = read('public/view-install.js'), sound = read('public/view-sound.js'), more = read('public/view-more.js'), core = read('public/core.js');
  assert.doesNotMatch(install, /` · d'origine : \$\{/);
  assert.doesNotMatch(install, /\$\{App\.meta\.channelNames\[c\] \|\| c\} \$\{v > 0/, 'niveaux MCACC : le nom du canal est un texte à part, traduit seul');
  assert.doesNotMatch(sound, /\? ' · non disponible avec cette source'/);
  assert.doesNotMatch(more, /commandes\)`/, '« 1 commandes » : la phrase ne dépend plus du nombre');
  assert.doesNotMatch(core, /\(reste sur \$\{o\}\)` : ''\}/);
  assert.doesNotMatch(read('public/view-home.js'), /\d,\d [kM]Hz/, 'comme les dB : point décimal, celui qu\'affiche l\'ampli');
  assert.match(read('public/boot.js'), /Diag\.foundBy\(d\.source\)/);
});
