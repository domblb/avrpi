'use strict';
// Écran : bandeaux (un seul conseil à la fois), bandeau de mise à jour, message bref lisible fenêtre ouverte,
// confirmation avant d'éteindre un ampli qu'on ne pourra pas rallumer, onglet « Plus ».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Diag = require('../public/journal');
const Apk = require('../public/update-apk');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
// Cœur de l'appli avec un document minimal : #toast, corps de page, fenêtre ouverte ou non
function loadCore() {
  const dummy = new Proxy(function () {}, { get: (t, k) => (k === 'childNodes' ? [] : dummy), set: () => true, apply: () => dummy });
  const node = (name) => ({ name, parentNode: null, className: '', textContent: '', children: [], classList: { toggle() {} }, on: {},
    addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }, fire(type) { for (const fn of this.on[type] || []) fn({}); },
    append(c) { if (c.parentNode) c.parentNode.children = c.parentNode.children.filter((x) => x !== c); c.parentNode = this; this.children.push(c); } });
  const body = node('body'), toast = node('toast'), dialog = node('dialog');
  body.append(toast);
  const dom = { body, toast, dialog, open: false };
  const document = { addEventListener() {}, body, querySelectorAll: () => [], createElement: () => dummy, createElementNS: () => dummy, createTextNode: () => dummy,
    querySelector: (s) => (s === '#toast' ? (toast.parentNode ? toast : null) : s === 'dialog[open]' ? (dom.open ? dialog : null) : dummy) };
  const ctx = { console, setTimeout, clearTimeout, Date, JSON, Math, Object, Promise, String, Number, Array, RegExp, WeakMap, Set, Error, document,
    localStorage: { getItem: () => null, setItem() {} }, window: { addEventListener() {}, scrollTo() {} }, requestAnimationFrame: (f) => setTimeout(f, 16), Sections: { adopt() {} },
    Diag, Zones: require('../public/zones.js'), I18N: { LANGS: {}, lang: 'fr' }, fetch: async () => ({ ok: true, json: async () => ({}) }) };
  vm.createContext(ctx);
  vm.runInContext(read('core.js') + '\nthis.App = App;', ctx);
  return { ctx, App: ctx.App, dom };
}

test('bandeaux : l\'état (démo, veille) toujours, et un seul conseil à la fois, le plus utile d\'abord', () => {
  assert.deepEqual(Diag.banners({}), []);
  assert.deepEqual(Diag.banners({ demo: true, standby: true }), ['demo', 'standby']);
  assert.deepEqual(Diag.banners({ netStandby: true, discover: true, playTest: true }), ['netStandby']);
  assert.deepEqual(Diag.banners({ standby: true, update: true, limited: true, netStandby: true, discover: true, playTest: true }), ['standby', 'update']);
  assert.deepEqual(Diag.banners({ discover: true, playTest: true }), ['discover']);
  assert.deepEqual(Diag.banners({ playTest: true }), ['playTest']);
  assert.deepEqual(Diag.banners({ limited: true, netStandby: true }), ['limited']);
  // Message « où en est l'appli » : montré une fois, après une mise à jour éventuelle, avant les conseils liés à l'ampli
  assert.deepEqual(Diag.banners({ news: true, limited: true, discover: true, playTest: true }), ['news']);
  assert.deepEqual(Diag.banners({ update: true, news: true }), ['update']);
  assert.deepEqual(Diag.banners({ demo: true, news: true }), ['demo', 'news']);
});

test('mise à jour proposée : lien direct sur Android seulement, page de la version sur ordinateur, rien si déjà à jour ou ignorée', () => {
  const at = { current: '1.5.2', repo: 'domblb/avrpi', apk: Apk }, latest = { version: '1.5.3', url: 'https://play.google.com/store/apps/details?id=x' };
  assert.deepEqual(Diag.updateOffer(latest, { ...at, native: true }), { version: '1.5.3', label: 'Mettre à jour', url: latest.url });
  assert.deepEqual(Diag.updateOffer({ version: '1.5.3' }, { ...at, native: true }),
    { version: '1.5.3', label: "Télécharger l'APK", url: 'https://github.com/domblb/avrpi/releases/download/v1.5.3/AVRpi-1.5.3.apk' });
  assert.deepEqual(Diag.updateOffer(latest, { ...at, native: false }),
    { version: '1.5.3', label: 'Voir la version', url: 'https://github.com/domblb/avrpi/releases/tag/v1.5.3' }, 'le lien de la boutique Android ne sert à rien sur ordinateur');
  assert.equal(Diag.updateOffer({ version: '1.5.2' }, { ...at, native: true }), null);
  assert.equal(Diag.updateOffer({ version: '1.10.0' }, { ...at, current: '1.9.9', native: true }).version, '1.10.0');
  assert.equal(Diag.updateOffer(latest, { ...at, native: true, hidden: '1.5.3' }), null);
  assert.equal(Diag.updateOffer({ version: '<b>' }, { ...at, native: true }), null);
  assert.equal(Diag.updateOffer({ version: '1.5.3', url: 'javascript:alert(1)' }, { ...at, native: true }).url, 'https://github.com/domblb/avrpi/releases/download/v1.5.3/AVRpi-1.5.3.apk');
});

test('liens reçus du site : seuls les hôtes attendus sont ouverts, même si le site était détourné', () => {
  const at = { current: '1.5.2', repo: 'domblb/avrpi', native: true, apk: Apk }, apk = 'https://github.com/domblb/avrpi/releases/download/v1.5.3/AVRpi-1.5.3.apk';
  assert.equal(Diag.updateOffer({ version: '1.5.3', url: 'https://evil.example/app.apk' }, at).url, apk);
  assert.equal(Diag.updateOffer({ version: '1.5.3', url: 'https://github.com/someone-else/avrpi/releases' }, at).url, apk);
  assert.equal(Diag.updateOffer({ version: '1.5.3', url: 'https://github.com/domblb/avrpi/releases/tag/v1.5.3' }, at).url, 'https://github.com/domblb/avrpi/releases/tag/v1.5.3');
  const ok = (u, kind) => assert.equal(Diag.trustedLink(u, kind, 'domblb/avrpi'), u, u), no = (u, kind) => assert.equal(Diag.trustedLink(u, kind, 'domblb/avrpi'), null, String(u));
  ok('https://play.google.com/apps/testing/fr.pioneerremote.app', 'playTest');
  ok('https://groups.google.com/g/avrpi-testers', 'playTest');
  ok('https://ko-fi.com/pioneerremote', 'support');
  ok('https://github.com/sponsors/domblb', 'support');
  no('https://play.google.com.evil.example/x', 'playTest');
  no('https://evil.example/?https://play.google.com/', 'playTest');
  no('https://play.google.com@evil.example/', 'playTest');
  no('http://play.google.com/x', 'playTest');
  no('https://evil.example/donate', 'support');
  no('https://ko-fi.com/pioneerremote', 'inconnu');
  no(undefined, 'support'); no('pas une adresse', 'support');
  const diag = read('diag.js');
  assert.match(diag, /Diag\.trustedLink\(playTest\?\.url, 'playTest'/);
  assert.match(diag, /Diag\.trustedLink\(s\?\.url, 'support'/);
});

test('message bref : placé dans la fenêtre ouverte (sinon il reste sous son voile), et jamais perdu quand elle se vide', () => {
  const { App, dom } = loadCore();
  App.toast('Bonjour');
  assert.equal(dom.toast.parentNode, dom.body);
  assert.equal(dom.toast.textContent, 'Bonjour');
  dom.open = true;
  App.toast('Coche au moins un réglage');
  assert.equal(dom.toast.parentNode, dom.dialog);
  // La fenêtre est vidée puis fermée : l'élément du message n'est plus dans la page
  dom.dialog.children = []; dom.toast.parentNode = null; dom.open = false;
  App.toast('Enregistré');
  assert.equal(dom.toast.parentNode, dom.body);
  assert.equal(dom.toast.textContent, 'Enregistré');
});

test('message bref : la fenêtre se ferme pendant qu\'il est affiché, il retourne dans la page', () => {
  const { App, dom } = loadCore();
  dom.open = true;
  App.toast('Preset enregistré');
  assert.equal(dom.toast.parentNode, dom.dialog);
  dom.open = false; dom.dialog.fire('close');
  assert.equal(dom.toast.parentNode, dom.body, 'sinon il disparaît avec la fenêtre');
  assert.equal(dom.toast.textContent, 'Preset enregistré');
});

test('extinction : confirmation quand la veille réseau est coupée (l\'appli ne pourra plus rallumer l\'ampli)', async () => {
  const { ctx, App } = loadCore();
  const sent = []; let asked = 0, answer = false;
  App.cmd = (n) => { sent.push(n); return Promise.resolve(); };
  ctx.confirmDialog = async () => { asked++; return answer; };
  App.state = { power: true, params: { STJ: 0 } };
  await App.togglePower();
  assert.deepEqual([asked, sent], [1, []], 'refusé : rien n\'est envoyé');
  answer = true; await App.togglePower();
  assert.deepEqual([asked, sent], [2, ['powerOff']]);
  App.state = { power: true, params: { STJ: 1 } };
  await App.togglePower();
  assert.deepEqual([asked, sent], [2, ['powerOff', 'powerOff']], 'veille réseau active : pas de question');
  App.state = { power: false, params: { STJ: 0 } };
  await App.togglePower();
  assert.deepEqual([asked, sent], [2, ['powerOff', 'powerOff', 'powerOn']], 'allumer : jamais de question');
});

test('changement d\'écran annoncé (l\'onglet « Plus » se marque actif pour les écrans qu\'il contient)', () => {
  const { App } = loadCore();
  const seen = [];
  App.on('view', (id) => seen.push(id));
  App.register('zone2', { el: { classList: { toggle() {} } } });
  App.show('zone2');
  assert.deepEqual(seen, ['zone2']);
});

test('écran : câblage des bandeaux, du bouton marche/arrêt, du panneau « Plus »', () => {
  const boot = read('boot.js'), diag = read('diag.js'), css = read('style.css');
  assert.match(boot, /Diag\.banners\(/);
  assert.equal((boot.match(/App\.togglePower\(\)/g) || []).length, 2, 'bouton et raccourci clavier');
  assert.doesNotMatch(boot, /App\.cmd\(App\.state\?\.power \? 'powerOff'/);
  assert.match(boot, /App\.on\('view'/);
  assert.match(diag, /Diag\.updateOffer\(/);
  const sheet = css.split('\n').find((l) => l.startsWith('.sheet {'));
  assert.match(sheet, /top:0/, 'le voile couvre tout l\'écran : un appui hors du panneau le ferme au lieu de traverser');
});
