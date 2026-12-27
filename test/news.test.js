'use strict';
// Fenêtre « Nouveautés » : montrée une fois après une mise à jour, corrections du modèle de l'utilisateur d'abord.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const News = require('../public/news.js');
const { load } = require('./_dom');

function app({ seen, amp, model = null, demo = false } = {}) {
  const L = load(['core.js', 'news-ui.js'], { extra: { News } });
  if (seen !== undefined) L.run(`store.set('newsBuild', ${seen})`);
  if (amp) L.run(`store.set('ampSeen', ${JSON.stringify(amp)})`);
  L.run(`App.demo = ${demo}; App.state = ${model ? JSON.stringify({ model }) : 'null'};`);
  const texts = () => L.dlg.kids.flatMap((k) => L.all(k)).map((e) => e._ && e._.p.textContent).filter((x) => typeof x === 'string');
  return { L, texts, offer: (fresh = false) => L.run(`offerWhatsNew(${fresh})`), stored: () => L.run("store.get('newsBuild', null)") };
}
const LAST = News.latest(), EXT = '« Extended Stereo » apparaît sous son vrai nom et utilise le code de ton ampli.';

test('données : codes croissants, un seul texte vide de date au plus (le dernier), modèles nommés', () => {
  const ids = News.UPDATES.map((u) => u.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b)); assert.equal(new Set(ids).size, ids.length);
  assert.ok(News.UPDATES.slice(0, -1).every((u) => /^\d{4}-\d\d-\d\d$/.test(u.date)));
  for (const u of News.UPDATES) for (const [m, t] of u.fixes) { assert.ok(m.length && m.every((x) => /^[A-Z]{2,3}-[A-Z]*\d+$/.test(x)), t); }
});

test('un modèle et ses variantes retrouvent leurs corrections, pas un modèle au nom proche', () => {
  assert.ok(News.fixesFor('VSX-830-K').some((f) => f.text === EXT));
  assert.deepEqual(News.fixesFor('VSX-8300'), []); assert.deepEqual(News.fixesFor(''), []);
});

test('installation neuve : rien n\'est montré, la suite se compte à partir de là', () => {
  const a = app(); assert.equal(a.offer(true), false);
  assert.equal(a.L.dlg.open, false); assert.equal(a.stored(), LAST);
});

test('mise à jour depuis une version inconnue : tout depuis la 1.5.5, une seule fois', () => {
  const a = app({ amp: { 'SC-LX59': '2026-12-20', 'VSX-830': '2026-12-27' } });
  assert.equal(a.offer(), true); assert.equal(a.L.dlg.open, true);
  const t = a.texts();
  assert.ok(t.includes(`Ce qui a changé depuis la version ${News.SINCE}.`));
  assert.ok(t.includes('VSX-830 (ton ampli)'), 'dernier ampli utilisé');
  assert.ok(t.includes(EXT)); assert.ok(t.includes(News.UPDATES[0].features[0]));
  a.L.dlg.close(); assert.equal(a.offer(), false, 'pas une deuxième fois'); assert.equal(a.stored(), LAST);
});

test('mise à jour depuis une version connue : seulement ce qui est plus récent, et « Tout voir »', () => {
  const a = app({ seen: News.UPDATES[News.UPDATES.length - 2].id, model: 'VSX-830' });
  a.offer();
  assert.ok(a.texts().includes(EXT)); assert.ok(!a.texts().includes(News.UPDATES[0].features[0]));
  a.L.dlgFind('Tout voir').fire('click');
  assert.ok(a.texts().includes(News.UPDATES[0].features[0]));
});

test('modèle sans correction propre : la fenêtre le dit ; en démo, le modèle simulé ne compte pas', () => {
  const a = app({ model: 'VSX-1021' }); a.offer();
  assert.ok(a.texts().includes('Pas de correction propre à ce modèle. Ce qui suit le concerne aussi.'));
  const b = app({ model: 'VSX-930', demo: true }); b.offer();
  assert.ok(b.texts().includes('Choisis ton modèle'));
});

test('une autre fenêtre est ouverte : les nouveautés attendent le lancement suivant', () => {
  const a = app(); a.L.dlg.open = true;
  assert.equal(a.offer(), false); assert.equal(a.stored(), null);
});

test('BETA.md et README.md : tableau par modèle à jour (node i18n/news-md.js)', () => {
  const { FILES, render } = require('../i18n/news-md.js');
  for (const f of FILES) {
    const text = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    assert.ok(render(text) === text, `${f} : relancer node i18n/news-md.js`);
  }
});
