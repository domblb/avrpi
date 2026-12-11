'use strict';
// Gestes tactiles : une zone graphique ne retient le doigt que s'il part d'une commande (ailleurs la page défile), un
// curseur sensible ne saute pas à l'endroit d'un simple appui, le graphique des courbes ne se modifie qu'en saisissant un point.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
function loadCore() {
  const dummy = new Proxy(function () {}, { get: (t, k) => (k === 'childNodes' ? [] : dummy), set: () => true, apply: () => dummy });
  const ctx = { console, setTimeout, clearTimeout, Date, JSON, Math, Object, Promise, String, Number, Array, RegExp, WeakMap, Set, Error,
    document: { querySelector: () => dummy, querySelectorAll: () => [], createElement: () => dummy, createElementNS: () => dummy, createTextNode: () => dummy },
    localStorage: { getItem: () => null, setItem() {} }, window: { addEventListener() {}, scrollTo() {} }, requestAnimationFrame: (f) => setTimeout(f, 16), Sections: { adopt() {} },
    Diag: require('../public/journal.js'), Zones: require('../public/zones.js'), I18N: { LANGS: {}, lang: 'fr' }, fetch: async () => ({ ok: true, json: async () => ({}) }) };
  vm.createContext(ctx);
  vm.runInContext(read('core.js') + '\nthis.grabOnly = typeof grabOnly === "function" ? grabOnly : null; this.grabThumb = typeof grabThumb === "function" ? grabThumb : null;', ctx);
  return ctx;
}
// Élément factice : écouteurs par type, style, géométrie
function fakeEl(over = {}) {
  const on = {};
  return { style: {}, on, addEventListener(type, fn, opt) { (on[type] ||= []).push({ fn, opt }); }, fire(type, ev) { for (const l of on[type] || []) l.fn(ev); }, ...over };
}

test('zone graphique : le doigt n\'est retenu que s\'il part d\'une commande, sinon la page défile', () => {
  const { grabOnly } = loadCore();
  assert.equal(typeof grabOnly, 'function');
  const el = fakeEl();
  grabOnly(el, (p) => p.clientX < 50);
  assert.equal(el.style.touchAction, 'pan-y');
  assert.equal(el.on.touchstart[0].opt.passive, false, 'sinon le défilement ne peut pas être retenu');
  const touch = (x, n = 1) => { const ev = { prevented: false, touches: Array(n).fill({ clientX: x, clientY: 0 }), preventDefault() { this.prevented = true; } }; el.fire('touchstart', ev); return ev.prevented; };
  assert.equal(touch(10), true, 'sur la commande : le geste lui appartient');
  assert.equal(touch(200), false, 'ailleurs : la page défile');
  assert.equal(touch(10, 2), false, 'à deux doigts (zoom) : laissé au navigateur');
});

test('curseur sensible : un appui sur la piste ne le fait pas sauter, il faut saisir son bouton ; le clavier reste libre', () => {
  const { grabThumb } = loadCore();
  assert.equal(typeof grabThumb, 'function');
  const input = fakeEl({ min: '0', max: '81', value: '20', getBoundingClientRect: () => ({ left: 100, width: 300 }) });
  const stray = grabThumb(input);
  const thumbX = 100 + 12 + (20 / 81) * (300 - 24);
  // Appui tout à droite de la piste : le navigateur a déjà placé le curseur au maximum
  input.fire('pointerdown', { clientX: 395 }); input.value = '81';
  assert.equal(stray(), true);
  assert.equal(input.value, '20', 'valeur remise');
  input.value = '70'; assert.equal(stray(), true, 'le reste du même geste est ignoré aussi');
  assert.equal(input.value, '20');
  input.fire('pointerup', {});
  // Bouton saisi : le geste est accepté
  input.fire('pointerdown', { clientX: thumbX + 6 }); input.value = '25';
  assert.equal(stray(), false);
  assert.equal(input.value, '25');
  input.fire('pointerup', {});
  // Clavier (aucun appui) : accepté
  input.value = '26'; assert.equal(stray(), false);
});

test('courbes : seul un appui sur un point de la courbe active commence une modification', () => {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(read('curves.js') + '\nthis.curveHit = typeof curveHit === "function" ? curveHit : null;', ctx);
  assert.equal(typeof ctx.curveHit, 'function');
  const handles = [[60, 120], [100, 110], [140, 135]];
  assert.equal(ctx.curveHit(102, 118, handles), true, 'sur une poignée');
  assert.equal(ctx.curveHit(100, 138, handles), true, 'à portée de doigt');
  assert.equal(ctx.curveHit(100, 200, handles), false, 'dans le vide du graphique');
  assert.equal(ctx.curveHit(300, 110, handles), false);
  assert.equal(ctx.curveHit(100, 110, []), false, 'aucune courbe modifiable');
});

test('aucune zone graphique ne bloque plus le défilement de toute sa surface', () => {
  const css = read('style.css');
  for (const sel of ['.dial', '.room']) {
    const rule = css.split('\n').find((l) => l.startsWith(sel + ' {'));
    assert.ok(rule, sel);
    assert.doesNotMatch(rule, /touch-action:\s*none/, sel);
  }
  assert.doesNotMatch(read('curves.js'), /touch-action:\s*none/);
  assert.match(read('view-home.js'), /grabOnly\(svg,/);
  assert.match(read('view-speakers.js'), /grabOnly\(svg,/);
  assert.match(read('curves.js'), /grabOnly\(cv,/);
});

test('volume d\'une zone et limite de sécurité : protégés contre l\'appui sur la piste', () => {
  assert.match(read('view-home.js'), /grabThumb\(vol\)/);
  assert.match(read('view-more.js'), /grabThumb\(maxIn\)/);
});
