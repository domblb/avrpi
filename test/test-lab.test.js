'use strict';
// Robots de Google (Firebase Test Lab) : à chaque envoi sur Google Play, ils installent et lancent l'appli. Le 21 décembre
// 2026 ils ont compté pour 21 lancements « play:1.5.6 ». Sur ces appareils, rien n'est envoyé au site ; l'appli reste entière.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Diag = require('../public/journal');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const site = (testLab) => { const urls = []; return { urls, get: Diag.createSiteFetch({ testLab, fetch: async (u) => { urls.push(u); return { ok: true }; } }) }; };

test('robot Test Lab : aucune requête au site, ni comptage ni rapport, et rien ne reste en attente', async () => {
  let asked = 0;
  const { urls, get } = site(async () => { asked++; return true; });
  const mem = {}, store = { get: (k, d) => mem[k] ?? d, set: (k, v) => { mem[k] = v; } };
  await assert.rejects(Diag.launchPing(store, true, (q) => get(`links?${q}`)));
  await Diag.ampPing(store, { model: 'VSX-TESTLAB' }, (q) => get(`links?${q}`));
  const outbox = Diag.createOutbox({ store, send: () => get('reports') });
  assert.deepEqual(await outbox.submit({ a: 1 }), { refused: true });
  assert.equal(outbox.list().length, 0);
  assert.deepEqual(urls, []);
  assert.equal(asked, 1, 'demandé une fois à Android');
});

test('téléphone ordinaire, navigateur, ou greffon qui ne sait pas répondre : tout part comme avant', async () => {
  for (const t of [async () => false, undefined, async () => { throw new Error('unimplemented'); }]) {
    const { urls, get } = site(t);
    assert.equal((await get('links')).ok, true);
    assert.deepEqual(urls, ['links']);
  }
});

test('toute requête au site passe par ce filtre, et Android sait répondre', () => {
  for (const f of ['public/diag.js', 'public/boot.js']) assert.doesNotMatch(src(f), /[^.\w]fetch\(\s*(`\$\{)?APP_INFO\.(links|reports)/, f);
  assert.match(src('mobile/native/entry.js'), /testLab: \(\) =>/);
  assert.match(src('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java'), /Settings\.System\.getString\([^;]*"firebase\.test\.lab"\)/);
});
