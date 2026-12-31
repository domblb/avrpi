'use strict';
// Rapports du 30 et du 31 décembre 2026.
// SC-LX87 (V5NK-DVVG, WKBV-AEF5, VP8F-AEPF) : le même rapport envoyé trois fois en 22 secondes. Après un envoi réussi, le
// bouton « Envoyer à l'auteur » redevenait actif et seule une petite ligne grise disait que c'était fait.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { load, tick } = require('./_dom');
const { newState } = require('../lib/protocol');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');

// Fenêtre d'envoi ; answer : ce que répond le site à chaque envoi
function reportWindow(answer) {
  const posts = [];
  const L = load(['core.js', 'diag.js'], { extra: { fetch: async (url, o) => {
    if (o?.method !== 'POST' || !/report/.test(String(url))) return { ok: true, status: 200, json: async () => ({}) };
    posts.push(JSON.parse(o.body)); return answer(posts.length);
  } } });
  const App = L.run('App');
  App.status = 'connected'; App.host = '192.0.2.10'; App.state = Object.assign(newState(), { model: 'SC-LX87', power: true });
  L.run('reportDialog()');
  const els = () => L.dlg.kids.flatMap((k) => L.all(k));
  const box = els().find((e) => e._.tag === 'input' && e._.a.type === 'checkbox'); box.checked = false;
  els().find((e) => e._.tag === 'textarea').value = 'essai';
  const texts = () => els().filter((e) => e._.p.hidden !== true).map((e) => e._.p.textContent).filter((x) => typeof x === 'string');
  const settle = async (done) => { for (let i = 0; i < 50 && !done(); i++) await tick(10); };
  return { L, posts, texts, settle, send: () => L.dlgFind("Envoyer à l'auteur") };
}
const accepted = (n) => ({ ok: true, status: 200, json: async () => ({ id: `ABCD-EF0${n}` }) });

test('rapport envoyé : la fenêtre ne montre plus que la confirmation et le code, sans bouton pour le renvoyer', async () => {
  const w = reportWindow(accepted);
  w.send().fire('click');
  await w.settle(() => w.texts().includes('Rapport bien reçu'));
  const t = w.texts();
  assert.ok(t.includes('Rapport bien reçu'), t.join(' | '));
  assert.ok(t.includes('ABCD-EF01'));
  assert.ok(t.includes('Fermer'));
  assert.equal(w.send(), null, 'plus de bouton d\'envoi');
  assert.equal(w.posts.length, 1);
});

test('rapport en cours d\'envoi : le bouton le dit', async () => {
  let release; const gate = new Promise((r) => { release = r; });
  const w = reportWindow(async (n) => { await gate; return accepted(n); });
  const b = w.send(); b.fire('click');
  await w.settle(() => b._.p.textContent !== "Envoyer à l'auteur");
  assert.equal(b._.p.textContent, 'Envoi en cours…');
  release();
  await w.settle(() => w.texts().includes('Rapport bien reçu'));
});

test('site injoignable : la fenêtre dit que le rapport est gardé et partira seul, sans proposer de recommencer', async () => {
  const w = reportWindow(async () => { throw new Error('offline'); });
  w.send().fire('click');
  await w.settle(() => w.texts().includes('Rapport gardé, pas encore envoyé'));
  assert.ok(w.texts().includes('Rapport gardé, pas encore envoyé'), w.texts().join(' | '));
  assert.equal(w.send(), null);
  assert.equal(w.L.run('outbox.list().length'), 1);
});

test('rapport refusé par le site : le formulaire reste, avec le message, et peut être renvoyé', async () => {
  const w = reportWindow(async () => ({ ok: false, status: 400, json: async () => ({}) }));
  w.send().fire('click');
  await w.settle(() => w.texts().some((x) => /refusé ce rapport/.test(x)));
  assert.ok(w.texts().some((x) => /refusé ce rapport/.test(x)));
  assert.equal(w.send()._.p.textContent, "Envoyer à l'auteur");
});

test('ticket ouvert puis « Envoyer à l\'auteur » : le rapport déjà reçu ne repart pas', async () => {
  const w = reportWindow(accepted);
  w.L.ctx.window.PIONEER_NATIVE = { native: true, openUrl() {} };
  w.L.dlgFind('Ouvrir un ticket GitHub').fire('click');
  await w.settle(() => w.texts().some((x) => /Ticket GitHub ouvert/.test(x)));
  assert.equal(w.posts.length, 1);
  w.send().fire('click');
  await w.settle(() => w.texts().includes('Rapport bien reçu'));
  assert.ok(w.texts().includes('ABCD-EF01'));
  assert.equal(w.posts.length, 1);
});

// Même personne : « i » refermé d'un second appui, il restait jaune. Sur un écran tactile, « :hover » reste après l'appui.
test('bouton « i » : la couleur de survol est réservée aux appareils qui ont un pointeur', () => {
  const bare = css.split('\n').filter((l) => /\.info-btn:hover/.test(l) && !/@media \(hover:hover\)/.test(l));
  assert.deepEqual(bare, []);
  assert.match(css, /\.info-btn\.on \{[^}]*var\(--accent\)/);
});

// SC-LX87 (FHEZ-A2GE) : zone principale en veille, zone 2 en marche ; onze réglages vidéo de suite refusés (E02)
test('écran Vidéo : réglages grisés tant que la zone principale est en veille', () => {
  const L = load(['core.js', 'curves.js', 'view-sound.js']), App = L.run('App'), v = App.views.video;
  App.meta.videoHelp = {};
  const at = (power) => { App.state = Object.assign(newState(), { model: 'SC-LX87', power, levelsMode: 'CLV', video: { B: '1', L: '50' } }); v.update(App.state);
    return L.all(v.el).filter((e) => e._.tag === 'button' || e._.a.type === 'range').map((e) => e._.p.disabled === true); };
  const off = at(false); assert.ok(off.length >= 3); assert.ok(off.every(Boolean), 'en veille');
  assert.ok(at(true).every((x) => !x), 'rallumé');
});

// VSX-527 (QRTJ-H4H2) : ampli choisi dans la liste pendant que la recherche tourne encore, première connexion refusée
test('ampli choisi pendant la recherche : sa place peut être prise par elle, un refus n\'est pas un échec', async () => {
  const avr = new Avr({ createSocket: () => new EventEmitter() }), calls = []; let end;
  avr.connect = (...a) => calls.push(a);
  const engine = createEngine({ avr, identifyFn: async () => null, diagnoseFn: null, discoverFn: () => new Promise((r) => { end = () => r([]); }),
    store: { getConfig: () => ({}), saveConfig() {}, loadPresets: () => [], savePresets() {} } });
  const search = engine.handle('POST', '/api/discover', {}); await tick(20);
  await engine.handle('POST', '/api/connect', { host: '192.0.2.10', port: 8102 });
  end?.(); await search;
  await engine.handle('POST', '/api/connect', { host: '192.0.2.10', port: 8102 });
  assert.deepEqual(calls.map((c) => c[3].justAsked), [true, false]);
});
