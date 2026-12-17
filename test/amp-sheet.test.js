'use strict';
// Fiche de l'ampli (en-tête cliquable), vérification de compatibilité par paquets qui s'arrête et reprend, accueil au lancement.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Diag = require('../public/journal');
const { createEngine } = require('../lib/engine');
const { Avr } = require('../lib/avr');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function memStore() {
  const mem = {};
  return { mem, get: (k, d) => (k in mem ? mem[k] : d), set: (k, v) => { mem[k] = v; } };
}
function runner(store, net, extra = {}) {
  const probed = [], finished = [];
  const r = Diag.createCheckRunner({
    store, chunk: 20, settle: async () => {},
    ready: () => (net.up ? 'VSX-921' : null),
    probe: async (q) => { probed.push(q.length); return net.onProbe ? net.onProbe(q) : { complete: true }; },
    failedOf: (part) => part.filter((q) => q.endsWith('X')),
    onFinish: async (run) => { finished.push(run); },
    ...extra,
  });
  return { r, probed, finished };
}
const queue = (n) => Array.from({ length: n }, (_, i) => `?Q${i}${i % 10 === 0 ? 'X' : ''}`);

test('vérification : par paquets, relevé enregistré après chaque paquet, résultat à la fin', async () => {
  const store = memStore(), net = { up: true };
  const { r, probed, finished } = runner(store, net);
  assert.equal(await r.start({ model: 'VSX-921', version: 1, mode: 'full', queue: queue(45) }), true);
  assert.deepEqual(probed, [20, 20, 5]);
  assert.equal(finished.length, 1);
  assert.deepEqual([finished[0].asked.length, finished[0].failed], [45, ['?Q0X', '?Q10X', '?Q20X', '?Q30X', '?Q40X']]);
  assert.equal(store.get('checkRun', 'x'), null, 'plus rien en cours');
});

test('coupure (téléphone en veille) : le paquet perdu est refait à la reprise, rien n\'est compté deux fois', async () => {
  const store = memStore(), net = { up: true, n: 0 };
  net.onProbe = () => { net.n++; if (net.n === 2) { net.up = false; return { complete: false }; } return { complete: true }; };
  const { r, finished } = runner(store, net);
  assert.equal(await r.start({ model: 'VSX-921', version: 1, mode: 'full', queue: queue(45) }), false);
  const saved = store.get('checkRun');
  assert.deepEqual([saved.asked.length, saved.queue.length, saved.stopped], [20, 25, false]);
  assert.equal(await r.resume({ auto: true }), false, 'toujours pas connecté');
  net.up = true;
  assert.equal(await r.resume({ auto: true }), true);
  assert.equal(finished[0].asked.length, 45);
  assert.equal(new Set(finished[0].asked).size, 45);
});

test('arrêt demandé : en pause ; pas de reprise automatique, seulement sur demande', async () => {
  const store = memStore(), net = { up: true, n: 0 };
  let r;
  net.onProbe = () => { if (++net.n === 1) r.stop(); return { complete: true }; };
  const made = runner(store, net); r = made.r;
  assert.equal(await r.start({ model: 'VSX-921', version: 1, mode: 'full', queue: queue(45) }), false);
  assert.deepEqual([store.get('checkRun').stopped, store.get('checkRun').asked.length], [true, 20]);
  assert.equal(await r.resume({ auto: true }), false);
  assert.equal(await r.resume(), true);
  assert.equal(made.finished.length, 1);
});

test('autre ampli connecté : la vérification en pause attend le sien ; abandon possible', async () => {
  const store = memStore(), net = { up: true };
  store.set('checkRun', { model: 'SC-LX87', version: 1, mode: 'full', queue: ['?P'], asked: [], failed: [], startedAt: 1, stopped: false });
  const { r, probed } = runner(store, net);
  assert.equal(await r.resume(), false);
  assert.equal(probed.length, 0);
  r.cancel();
  assert.equal(store.get('checkRun', 'x'), null);
});

test('moteur : liste complète des questions de la lecture (toutes acceptées par /api/probe)', () => {
  const avr = new Avr({ createSocket: () => { throw new Error('pas de réseau'); } });
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [],
    store: { getConfig: () => ({}), saveConfig: () => {}, loadPresets: () => [], savePresets: () => {} } });
  const all = engine.snapshot().fullQueries;
  assert.ok(all.length > 150 && all.includes('?P') && all.includes('?RGB01') && all.includes('?RGC'), String(all.length));
  assert.ok(all.every((q) => /^\?[A-Z0-9_]{1,16}$/.test(q)), all.find((q) => !/^\?[A-Z0-9_]{1,16}$/.test(q)));
  assert.equal(new Set(all).size, all.length);
});

test('écran : l\'appli s\'ouvre sur l\'accueil ; l\'en-tête ouvre la fiche de l\'ampli', () => {
  const boot = src('public/boot.js');
  assert.match(boot, /App\.show\('home'\);/);
  assert.doesNotMatch(boot, /store\.get\('view'/);
  assert.match(src('public/index.html'), /<div class="top-left" id="topInfo" role="button" tabindex="0"/);
  const diag = src('public/diag.js');
  assert.match(diag, /\$\('#topInfo'\)\.onclick = \(\) => ampDialog\(\);/);
  for (const t of ['Adresse MAC', 'Dernière vérification', 'Proposer une évolution', 'Tout fonctionne', 'Arrêter', 'Reprendre']) assert.ok(diag.includes(`'${t}'`), t);
});

test('demande d\'évolution : le texte part avec la fiche de l\'ampli, marqué comme demande', () => {
  const p = Diag.buildRequest({ state: { model: 'VSX-921', firmware: '1.0' }, note: 'Ajouter un minuteur\nmerci' });
  assert.deepEqual([p.kind, p.request, p.note, p.receiver.model, p.receiver.host, p.trace.length], ['profile', true, 'Ajouter un minuteur\nmerci', 'VSX-921', null, 0]);
  assert.match(src('site/api/report.js'), /r\.request \? 'idea  ' :/);
});

test('vérification : paquets de 5 par défaut (avancement fin, au plus 4 questions refaites après une coupure)', async () => {
  const store = memStore(), net = { up: true };
  const probed = [];
  const r = Diag.createCheckRunner({ store, settle: async () => {}, ready: () => 'VSX-921', probe: async (q) => { probed.push(q.length); return { complete: true }; },
    failedOf: () => [], onFinish: async () => {} });
  await r.start({ model: 'VSX-921', version: 1, mode: 'full', queue: queue(12) });
  assert.deepEqual(probed, [5, 5, 2]);
  void net;
});

test('vérification interrompue : reprise d\'elle-même dès que l\'ampli est de nouveau là, même si l\'appli dormait', () => {
  const diag = src('public/diag.js');
  assert.match(diag, /setInterval\(resumeCheckIfDue, 4000\);/);
  assert.match(diag, /document\.addEventListener\('visibilitychange', \(\) => setTimeout\(resumeCheckIfDue, 2500\)\);/);
});

test('Android : lecture gardée copiée dans le stockage natif (écrit tout de suite) et sauvée au passage en arrière-plan', () => {
  const entry = src('mobile/native/entry.js');
  assert.match(entry, /plugin\?\.saveCache\?\.\(/);
  assert.match(entry, /await plugin\?\.loadCache\?\.\(\)/);
  assert.match(entry, /if \(document\.hidden\) \{ engine\.flushCache\(\);/);
  const java = src('mobile/android/app/src/main/java/fr/pioneerremote/app/PioneerNetPlugin.java');
  assert.match(java, /public void saveCache\(PluginCall call\)[^]*?\.commit\(\);/);
  assert.match(java, /public void loadCache\(PluginCall call\)/);
});

test('moteur : sauvegarde immédiate de la lecture en cours à la demande', async () => {
  const saved = [];
  const avr = new Avr({ createSocket: () => { throw new Error('pas de réseau'); } });
  let config = { host: 'x', port: 23 };
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; saved.push(c); }, loadPresets: () => [], savePresets: () => {} } });
  avr.host = 'x'; avr.refreshing = true; avr.quickRead = false; avr.readDone = false; avr.lowQueue = ['?RGB01', '?RGB02']; avr.state.input = '25';
  engine.flushCache();
  assert.deepEqual([config.cache.host, config.cache.state.input, config.cache.remaining.includes('?RGB02')], ['x', '25', true]);
  avr.disconnect();
});

// Relevé par la contre-expertise de Neon : la copie native du téléphone n'était refaite qu'à une nouvelle lecture (at).
// Un réglage changé ensuite n'y allait pas, et un arrêt brutal de la WebView le perdait.
test('moteur : lecture gardée mise à jour, révision suivante (la copie native du téléphone la suit)', () => {
  const avr = new Avr({ createSocket: () => { throw new Error('pas de réseau'); } });
  let config = { host: 'x', port: 23, cache: { v: 4, host: 'x', port: 23, eiscp: false, model: 'VSX-923', at: 1000, state: { model: 'VSX-923', input: '25' } } };
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  avr.host = 'x'; avr.readDone = true; avr.status = 'connected'; avr.state.model = 'VSX-923'; avr.state.input = '19';
  engine.flushCache();
  assert.deepEqual([config.cache.at, config.cache.rev, config.cache.state.input], [1000, 1, '19']);
  avr.state.input = '04';
  engine.flushCache();
  assert.deepEqual([config.cache.at, config.cache.rev, config.cache.state.input], [1000, 2, '04']);
  avr.status = 'disconnected'; avr.disconnect();
});

test('Android : copie native refaite à chaque révision de la lecture gardée, et reprise au lancement si plus récente', () => {
  const entry = src('mobile/native/entry.js');
  assert.match(entry, /const tag = c\?\.cache\?\.at \? `\$\{c\.cache\.at\}\.\$\{c\.cache\.rev \|\| 0\}`/);
  assert.match(entry, /\(a\.at \|\| 0\) === \(b\?\.at \|\| 0\) && \(a\.rev \|\| 0\) > \(b\?\.rev \|\| 0\)/);
});
