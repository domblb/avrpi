'use strict';
// Accessibilité et retours visibles : boutons utilisables au lecteur d'écran, copie confirmée, libellés, arrière-plan inerte.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
function loadCore({ clipboard, execCopy } = {}) {
  const dummy = new Proxy(function () {}, { get: (t, k) => (k === 'childNodes' ? [] : dummy), set: () => true, apply: () => dummy });
  const copied = [];
  const document = { addEventListener() {}, body: dummy, querySelector: () => dummy, querySelectorAll: () => [], createElementNS: () => dummy, createTextNode: () => dummy,
    createElement: (tag) => (tag === 'textarea' ? { style: {}, value: '', select() {}, remove() {}, setAttribute() {} } : dummy),
    execCommand: (c) => { if (c === 'copy' && execCopy) { copied.push('exec'); return true; } return false; } };
  const ctx = { console, setTimeout, clearTimeout, setInterval, clearInterval, Date, JSON, Math, Object, Promise, String, Number, Array, RegExp, WeakMap, Set, Error, document,
    navigator: clipboard ? { clipboard } : {},
    localStorage: { getItem: () => null, setItem() {} }, window: { addEventListener() {}, scrollTo() {} }, requestAnimationFrame: (f) => setTimeout(f, 16), Sections: { adopt() {} },
    Diag: require('../public/journal.js'), Zones: require('../public/zones.js'), I18N: { LANGS: {}, lang: 'fr' }, fetch: async () => ({ ok: true, json: async () => ({}) }) };
  vm.createContext(ctx);
  vm.runInContext(read('core.js') + '\nthis.App = App; this.holdRepeat = typeof holdRepeat === "function" ? holdRepeat : null; this.copyText = typeof copyText === "function" ? copyText : null;', ctx);
  return { ...ctx, copied };
}
function fakeBtn() {
  const on = {};
  return { on, addEventListener(type, fn) { (on[type] ||= []).push(fn); }, fire(type, ev = {}) { for (const fn of on[type] || []) fn({ preventDefault() {}, ...ev }); } };
}

test('bouton à répétition : un appui du lecteur d\'écran (clic sans doigt) envoie la commande, une fois', () => {
  const { App, holdRepeat } = loadCore();
  assert.equal(typeof holdRepeat, 'function');
  const sent = []; App.cmd = (n) => { sent.push(n); return Promise.resolve(); };
  const btn = fakeBtn(); holdRepeat(btn, 'volumeUp');
  btn.fire('click');
  assert.deepEqual(sent, ['volumeUp']);
});

test('bouton à répétition : au doigt ou au clavier, le clic qui suit ne double pas la commande', () => {
  const { App, holdRepeat } = loadCore();
  const sent = []; App.cmd = (n) => { sent.push(n); return Promise.resolve(); };
  const btn = fakeBtn(); holdRepeat(btn, 'volumeUp');
  btn.fire('pointerdown', { button: 0 }); btn.fire('pointerup'); btn.fire('click');
  assert.deepEqual(sent, ['volumeUp'], 'doigt');
  btn.fire('keydown', { key: ' ' }); btn.fire('keyup', { key: ' ' }); btn.fire('click');
  assert.deepEqual(sent, ['volumeUp', 'volumeUp'], 'clavier');
});

test('copie : confirmée par un message ; sans presse-papiers moderne (adresse http du réseau local), l\'ancienne méthode', async () => {
  const seen = [];
  let a = loadCore({ clipboard: { writeText: async (t) => { seen.push(t); } } });
  assert.equal(typeof a.copyText, 'function');
  let toasts = []; a.App.toast = (m, err) => toasts.push([m, !!err]);
  assert.equal(await a.copyText('ABC-123', 'Code copié'), true);
  assert.deepEqual([seen, toasts], [['ABC-123'], [['Code copié', false]]]);

  a = loadCore({ execCopy: true }); toasts = []; a.App.toast = (m, err) => toasts.push([m, !!err]);
  assert.equal(await a.copyText('ABC-123', 'Code copié'), true);
  assert.deepEqual([a.copied, toasts], [['exec'], [['Code copié', false]]]);

  // Presse-papiers refusé (WebView sans la permission, page sans le focus) : l'ancienne méthode prend le relais
  a = loadCore({ clipboard: { writeText: async () => { throw new Error('refusé'); } }, execCopy: true }); toasts = []; a.App.toast = (m, err) => toasts.push([m, !!err]);
  assert.equal(await a.copyText('ABC-123', 'Code copié'), true);
  assert.deepEqual([a.copied, toasts], [['exec'], [['Code copié', false]]]);

  a = loadCore({ clipboard: { writeText: async () => { throw new Error('refusé'); } } }); toasts = []; a.App.toast = (m, err) => toasts.push([m, !!err]);
  assert.equal(await a.copyText('ABC-123', 'Code copié'), false);
  assert.deepEqual(toasts, [['Copie impossible : sélectionne le texte et copie-le à la main', true]]);
});

test('écrans : boutons « Copier » confirmés, commandes nommées, plan des enceintes lisible, arrière-plan inerte', () => {
  const more = read('view-more.js'), spk = read('view-speakers.js'), css = read('style.css');
  for (const f of ['diag.js', 'guided-ui.js']) { assert.match(read(f), /copyText\(id, 'Code copié'\)/, f); assert.doesNotMatch(read(f), /navigator\.clipboard/, f); }
  assert.match(more, /copyText\(area\.value, 'Sauvegarde copiée'\)/);
  assert.match(more, /const maxIn = h\('input', \{[^}]*'aria-label'/, 'curseur de la limite de volume');
  assert.match(more, /input = h\('input', \{[^}]*'aria-label'/, 'saisie du terminal');
  assert.match(read('view-sound.js'), /const toneSw = h\('input', \{[^}]*'aria-label'/, 'interrupteur de tonalité');
  assert.doesNotMatch(spk, /role: 'img'/, 'un dessin « image » cache ses boutons au lecteur d\'écran');
  assert.match(spk, /h\('tr', \{ tabindex: 0,/, 'lignes du tableau atteignables au clavier');
  assert.match(read('boot.js'), /\.inert = !on;/, 'sous l\'écran de connexion, l\'appli n\'est plus atteignable');
  assert.match(css, /\.info-btn::after \{[^}]*top:-\d+px; right:-\d+px/, 'cible tactile agrandie autour des petits boutons « i » et « ? »');
  assert.doesNotMatch(read('view-home.js'), /^function holdRepeat/m, 'une seule définition, dans core.js');
});
