'use strict';
// Questions par modèle, pilotées par le site : la consigne de vérification peut viser un modèle précis (« SC-LX87 : relis
// tel réglage »). Seuls les amplis de ce modèle les posent, une fois par version de la consigne du modèle, et leur
// rapport le dit. Toujours des questions de lecture, jamais une commande qui agit sur l'ampli.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Diag = require('../public/journal');
const siteReport = require('../site/api/report');
const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const MODELS = { 'SC-LX87': { version: 2, queries: ['?SSF', '?ZGA'] }, 'VSX-5*': { version: 1, queries: ['?FN'] } };

test('consigne : les questions par modèle sont validées comme les autres (lecture seule, tailles bornées)', () => {
  const instr = Diag.checkInstruction({ version: 3, ask: true, queries: ['?ABC'], models: {
    'SC-LX87': { version: 2, queries: ['?SSF', 'PF', '45ZGB', '?ZGA', '?ZGA', '?x', 7] },
    'VSX-5*': { version: 1, queries: ['?FN'] },
    ['x'.repeat(60)]: { version: 1, queries: ['?P'] }, '(a+)+$': { version: 1, queries: ['?P'] }, '*': { version: 1, queries: ['?P'] },
    'SC-2023': { version: 0, queries: ['?P'] }, 'VSX-921': 'oui', 'VSX-924': { version: 1, queries: [] },
  } });
  assert.deepEqual(instr, { version: 3, ask: true, queries: ['?ABC'], models: MODELS });
  // Sans question par modèle : la consigne garde exactement sa forme d'avant
  assert.deepEqual(Diag.checkInstruction({ version: 3, ask: true, queries: ['?ABC'] }), { version: 3, ask: true, queries: ['?ABC'] });
  assert.deepEqual(Diag.checkInstruction({ version: 3, ask: true, queries: ['?ABC'], models: 'x' }), { version: 3, ask: true, queries: ['?ABC'] });
  // Au plus 40 modèles et 60 questions par modèle
  const big = Diag.checkInstruction({ version: 1, ask: true, models: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`VSX-${1000 + i}`, { version: 1, queries: Array.from({ length: 90 }, (_, k) => `?Q${k}`) }])) });
  assert.equal(Object.keys(big.models).length, 40);
  assert.equal(big.models['VSX-1000'].queries.length, 60);
});

test('modèle visé : le nom exact d\'abord, sinon le début de nom le plus long', () => {
  const instr = { version: 1, ask: true, queries: [], models: { ...MODELS, 'VSX-52*': { version: 4, queries: ['?V'] } } };
  assert.deepEqual(Diag.checkTarget(instr, 'SC-LX87'), MODELS['SC-LX87']);
  assert.deepEqual(Diag.checkTarget(instr, 'VSX-528'), { version: 4, queries: ['?V'] });
  assert.deepEqual(Diag.checkTarget(instr, 'VSX-531'), MODELS['VSX-5*']);
  assert.equal(Diag.checkTarget(instr, 'SC-LX88'), null);
  assert.equal(Diag.checkTarget(instr, null), null);
  assert.equal(Diag.checkTarget({ version: 1, ask: true, queries: [] }, 'SC-LX87'), null);
});

test('plan : les questions du modèle partent une fois par version de sa consigne, même si tout le reste est à jour', () => {
  const instr = { version: 2, ask: true, queries: ['?NEW'], models: MODELS }, app = '1.5.5', appQueries = ['?P', '?V'];
  const upToDate = { version: 2, app, asked: ['?P', '?V', '?NEW', '?SSF'], failed: [] };
  assert.deepEqual(Diag.checkPlan(instr, upToDate, { app, appQueries, model: 'SC-LX87' }), { mode: 'delta', queries: ['?SSF', '?ZGA'], targeted: 2 });
  assert.deepEqual(Diag.checkPlan(instr, { ...upToDate, targeted: 1 }, { app, appQueries, model: 'SC-LX87' }), { mode: 'delta', queries: ['?SSF', '?ZGA'], targeted: 2 });
  assert.deepEqual(Diag.checkPlan(instr, { ...upToDate, targeted: 2 }, { app, appQueries, model: 'SC-LX87' }), { mode: 'none', queries: [] }, 'déjà posées');
  // Un autre modèle n'est pas concerné ; sans modèle connu non plus
  assert.deepEqual(Diag.checkPlan(instr, upToDate, { app, appQueries, model: 'SC-LX88' }), { mode: 'none', queries: [] });
  assert.deepEqual(Diag.checkPlan(instr, upToDate, { app, appQueries }), { mode: 'none', queries: [] });
  // Accord jamais demandé par le site : rien, même pour ce modèle
  assert.deepEqual(Diag.checkPlan({ ...instr, ask: false }, upToDate, { app, appQueries, model: 'SC-LX87' }), { mode: 'none', queries: [] });
});

test('plan : première vérification ou différence générale, les questions du modèle s\'y ajoutent', () => {
  const instr = { version: 2, ask: true, queries: ['?NEW'], models: MODELS }, app = '1.5.5', appQueries = ['?P', '?V', '?ZZ'];
  assert.deepEqual(Diag.checkPlan(instr, null, { app, appQueries, model: 'SC-LX87' }), { mode: 'full', queries: ['?SSF', '?ZGA'], targeted: 2 });
  assert.deepEqual(Diag.checkPlan(instr, null, { app, appQueries, model: 'SC-LX88' }), { mode: 'full', queries: [] });
  const old = { version: 1, app: '1.5.4', asked: ['?P', '?V', '?OLD'], failed: ['?OLD'] };
  assert.deepEqual(Diag.checkPlan(instr, old, { app, appQueries, model: 'SC-LX87' }), { mode: 'delta', queries: ['?NEW', '?OLD', '?SSF', '?ZGA', '?ZZ'], targeted: 2 });
  assert.deepEqual(Diag.checkPlan(instr, old, { app, appQueries, model: 'SC-LX88' }), { mode: 'delta', queries: ['?NEW', '?OLD', '?ZZ'] });
});

test('relevé local : la version de la consigne du modèle est retenue, et gardée par les vérifications suivantes', () => {
  const prev = { version: 2, app: '1.5.5', at: 1, asked: ['?P'], failed: [] };
  const done = Diag.checkRecord(prev, { instr: { version: 2 }, app: '1.5.5', asked: ['?SSF', '?ZGA'], failed: [], targeted: 2, now: 5 });
  assert.deepEqual(done, { version: 2, app: '1.5.5', at: 5, asked: ['?P', '?SSF', '?ZGA'], failed: [], targeted: 2 });
  assert.deepEqual(Diag.checkRecord(done, { instr: { version: 3 }, app: '1.5.5', asked: ['?NEW'], failed: [], now: 9 }),
    { version: 3, app: '1.5.5', at: 9, asked: ['?P', '?SSF', '?ZGA', '?NEW'], failed: [], targeted: 2 });
});

test('vérification en cours : la version visée suit le relevé jusqu\'à la fin, coupure comprise', async () => {
  const mem = {}, store = { get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } };
  let up = true; const finished = [];
  const runner = Diag.createCheckRunner({ store, probe: async () => ({ complete: up }), ready: () => 'SC-LX87', failedOf: () => [], onFinish: async (r) => { finished.push(r); }, settle: async () => {}, chunk: 1 });
  up = false;
  assert.equal(await runner.start({ model: 'SC-LX87', version: 2, mode: 'delta', queue: ['?SSF', '?ZGA'], targeted: 2 }), false);
  assert.equal(mem.checkRun.targeted, 2);
  up = true;
  assert.equal(await runner.resume({ auto: true }), true);
  assert.equal(finished.length, 1);
  assert.deepEqual([finished[0].targeted, finished[0].asked], [2, ['?SSF', '?ZGA']]);
});

test('rapport : il dit qu\'il répond aux questions du modèle, et le site l\'affiche dans sa liste', () => {
  const r = Diag.buildReport({ state: { model: 'SC-LX87' }, check: { version: 2, mode: 'delta', asked: 2, failed: [], targeted: 2 } });
  assert.deepEqual(r.check, { version: 2, mode: 'delta', asked: 2, failed: [], targeted: 2 });
  assert.deepEqual(Diag.buildReport({ state: { model: 'SC-LX87' }, check: { version: 2, mode: 'delta', asked: 2, failed: [], targeted: 'x' } }).check, { version: 2, mode: 'delta', asked: 2, failed: [] });
  assert.equal(siteReport.meta(r, 'AAAA-BBBB').check.targeted, 2);
  assert.equal(siteReport.meta(Diag.buildReport({ state: { model: 'SC-LX87' }, check: { version: 2, mode: 'full', asked: 235, failed: [] } }), 'AAAA-BBBB').check.targeted, 0);
  assert.ok(src('site/api/report.js').includes("${r.check.targeted ? ` model v${r.check.targeted}` : ''}"));
});

test('écran : le modèle connecté entre dans le plan, l\'accord est redemandé pour une nouvelle consigne du modèle', () => {
  const diag = src('public/diag.js');
  assert.equal(diag.split("appQueries: App.meta.fullQueries || [], model }").length, 3, 'vérification automatique et « Vérifier maintenant »');
  assert.ok(diag.includes("[...(App.meta.fullQueries || []), ...instr.queries, ...plan.queries]"), 'première vérification : questions du modèle comprises');
  assert.ok(diag.includes("checkRunner.start({ model, version: instr.version, mode: plan.mode, queue, targeted: plan.targeted })"));
  assert.ok(diag.includes("${plan.targeted ? `:t${plan.targeted}` : ''}"), 'clé « déjà demandé » propre à la consigne du modèle');
  assert.ok(diag.includes('targeted: r.targeted'));
});

test('site : la consigne publiée reste lisible par l\'appli, questions par modèle comprises', () => {
  const links = JSON.parse(src('site/api/_links.json'));
  const instr = Diag.checkInstruction(links.check);
  assert.ok(instr);
  // Ce que le site publie n'est pas réduit par la validation de l'appli : rien d'invalide n'y est écrit
  assert.deepEqual(instr.models || {}, links.check.models || {});
});
