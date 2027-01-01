'use strict';
// Numéro exact de version dans les rapports. Toutes les mises à jour de la bêta s'appellent « 1.5.6 » : un rapport ne
// disait pas laquelle l'avait envoyé, ni sous laquelle un réglage avait été refusé. Les refus notés sous une ancienne
// version restent joints aux rapports suivants : un défaut corrigé semblait revenir (« Center Width », 1er janvier 2027).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Diag = require('../public/journal');
const siteReport = require('../site/api/report');
const { load } = require('./_dom');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const ON = { power: true, input: '04' };
const report = (o = {}) => Diag.buildReport({ app: { version: '1.5.6' }, platform: 'play', state: { model: 'VSX-922' }, ...o });

test('rapport : le numéro de version Android y figure ; absent ou abîmé, il vaut null', () => {
  assert.equal(report({ build: 105069 }).build, 105069);
  for (const bad of [undefined, null, 0, -1, 1.5, '105069', 'x', NaN, 1e12]) assert.equal(report({ build: bad }).build, null, String(bad));
  assert.equal(Diag.buildProfile({ app: { version: '1.5.6' }, build: 105069, state: { model: 'VSX-922' } }).build, 105069);
});

test('version notée avec un refus : X.Y.Z, suivie du numéro Android quand il est connu', () => {
  assert.equal(Diag.versionTag('1.5.6', 105069), '1.5.6+105069');
  assert.equal(Diag.versionTag('1.5.6', null), '1.5.6');
  assert.equal(Diag.versionTag(undefined, 105069), null);
});

test('refus et acceptation : chacun garde la version qui l\'a vu en dernier, et le refus celle qui l\'a vu en premier', () => {
  let l = Diag.noteRefusal([], { cmd: '5ATP', code: 'E06' }, ON, 1000, '1.5.6+105068');
  assert.deepEqual([l[0].v0, l[0].v], ['1.5.6+105068', '1.5.6+105068']);
  l = Diag.noteRefusal(l, { cmd: '6ATP', code: 'E06' }, ON, 2000, '1.5.6+105069');
  assert.deepEqual([l.length, l[0].n, l[0].v0, l[0].v], [1, 2, '1.5.6+105068', '1.5.6+105069']);
  l = Diag.noteAccepted(l, { cmd: '05ATP' }, ON, 3000, '1.5.6+105070');
  assert.equal(l[0].ok.v, '1.5.6+105070');
  const r = report({ refused: l }).refused[0];
  assert.deepEqual([r.v0, r.v, r.ok.v], ['1.5.6+105068', '1.5.6+105069', '1.5.6+105070']);
});

test('refus noté avant cette mise à jour : la première version reste inconnue, on ne la devine pas', () => {
  const old = Diag.noteRefusal([], { cmd: '5ATP', code: 'E06' }, ON, 1000);
  assert.ok(!('v' in report({ refused: old }).refused[0]), 'sans version notée, rien n\'est annoncé');
  const l = Diag.noteRefusal(old, { cmd: '5ATP', code: 'E06' }, ON, 2000, '1.5.6+105069');
  const r = report({ refused: l }).refused[0];
  assert.equal(r.v, '1.5.6+105069');
  assert.ok(!('v0' in r));
});

test('une version trafiquée dans le stockage n\'entre pas dans le rapport', () => {
  const l = Diag.noteRefusal([], { cmd: '5ATP', code: 'E06' }, ON, 1000, '192.168.1.20\nsecret');
  const r = report({ refused: l }).refused[0];
  assert.ok(!('v' in r) && !('v0' in r));
});

test('ticket et mail : la version exacte est lisible, et rien ne change sans elle', () => {
  const r = report({ build: 105069 }), web = report();
  assert.match(Diag.reportBody(r), /App: v1\.5\.6 \(play, build 105069\)/);
  assert.match(Diag.reportBody(web), /App: v1\.5\.6 \(play\)/);
  assert.match(decodeURIComponent(Diag.ticketUrl(r, { repo: 'a/b' }).replace(/\+/g, ' ')), /App: v1\.5\.6 \(play, build 105069\)/);
});

test('site : la liste des rapports porte le numéro, relu', () => {
  assert.equal(siteReport.meta(report({ build: 105069 }), 'AAAA-BBBB').build, 105069);
  assert.equal(siteReport.meta({ ...report(), build: 'x\ny' }, 'AAAA-BBBB').build, null);
});

test('chaîne complète : Android donne son versionCode, l\'écran le joint au rapport et à chaque refus', () => {
  const java = src('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java');
  assert.match(java, /@PluginMethod\s+public void appBuild\(PluginCall call\)/);
  assert.match(java, /getLongVersionCode\(\)/);
  assert.match(src('mobile/native/entry.js'), /appBuild: \(\) =>/);
});

test('écran : le numéro donné par Android arrive dans le rapport et sur chaque refus noté', async () => {
  const window = { addEventListener() {}, dispatchEvent() {}, scrollTo() {}, PIONEER_NATIVE: { native: true, appBuild: async () => 105069, testLab: async () => false } };
  function EventSource() { this.addEventListener = () => {}; }
  const L = load(['core.js', 'diag.js'], { extra: { window, EventSource } });
  await new Promise((r) => setTimeout(r, 30));
  L.run("App.state = { model: 'VSX-922', power: true, params: {}, z2: {}, z3: {}, hdz: {}, tuner: {}, video: {}, names: {} }; App.emit('rejected', { cmd: '5ATP', code: 'E06' });");
  const r = JSON.parse(L.run('JSON.stringify(collectReport())'));
  assert.equal(r.build, 105069);
  assert.equal(r.refused[0].v, r.version + '+105069');
});
