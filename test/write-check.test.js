'use strict';
// Vérification après écriture d'un réglage (public/core.js, App.set) : elle compare la valeur relue à la valeur
// demandée. Elle ne doit juger que la dernière écriture d'un réglage, une fois celle-ci réellement arrivée à l'ampli.
const test = require('./_together');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createDevice } = require('../lib/fake-device');
const { PARAMS } = require('../lib/protocol');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (fn()) return; await wait(20); }
  throw new Error('timeout: condition non atteinte');
}
// Le vrai core.js (DOM factice) relié au vrai moteur et au récepteur simulé. `rewrite(cmd)` permet de simuler un ampli
// qui transforme une commande (option inconnue ramenée à une autre) ou l'ignore (null).
async function rig({ rewrite = (c) => c, commandDelay = 30 } = {}) {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = rewrite(d.trim()), lines = cmd === null ? [] : dev.handle(cmd);
      setTimeout(() => { if (lines.length) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, 20);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  let cfg = { commandDelay: 30 };
  const engine = createEngine({ avr, store: { getConfig: () => cfg, saveConfig: (c) => { cfg = c; }, loadPresets: () => [], savePresets() {} }, discoverFn: async () => [], identifyFn: async () => null });
  const mem = {}, dummy = new Proxy(function () {}, { get: (t, k) => (k === 'childNodes' ? [] : dummy), set: () => true, apply: () => dummy });
  const ctx = { console, setTimeout, clearTimeout, Date, JSON, Math, Object, Promise, String, Number, Array, RegExp, WeakMap, Set, Error,
    document: { addEventListener() {}, querySelector: () => dummy, querySelectorAll: () => [], createElement: () => dummy, createElementNS: () => dummy, createTextNode: () => dummy },
    localStorage: { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = v; } }, window: { addEventListener() {} }, requestAnimationFrame: (f) => setTimeout(f, 16),
    Diag: require('../public/journal.js'), Zones: require('../public/zones.js'), I18N: { LANGS: {}, lang: 'fr' },
    fetch: async (url, opts) => { const r = await engine.handle(opts.method, url, opts.body ? JSON.parse(opts.body) : {}); return { ok: r.status === 200, statusText: String(r.status), json: async () => r.body }; },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/core.js'), 'utf8') + '\nthis.App = App;', ctx);
  const App = ctx.App; App.render = () => {}; App.meta.params = PARAMS; App.status = 'connected';
  engine.subscribe((ev, d) => {
    if (ev === 'state') App.state = JSON.parse(JSON.stringify(d));
    if (ev === 'config') Object.assign(App.meta, d);
  });
  avr.connect('x', 8102);
  await until(() => avr.state.volume != null && !avr.lowQueue.length && !avr.queue.length);
  await wait(200); App.state = JSON.parse(JSON.stringify(avr.state));
  await engine.handle('POST', '/api/config', { commandDelay }); await wait(50);
  const titles = () => Array.from(App.journal.list(), (e) => e.title);   // tableau de ce contexte, pas de celui du vm
  return { App, avr, titles, value: (code) => avr.state.params[code], close: () => avr.disconnect() };
}

// Curseur « Center Width » (ATP, codes 0 à 7) glissé de quatre crans, une écriture toutes les 140 ms comme ParamRow.
async function drag(r) {
  const start = r.value('ATP'), dir = start <= 3 ? 1 : -1;
  assert.ok(Number.isInteger(start), 'Center Width connu sur ce profil');
  for (let i = 1; i <= 4; i++) { r.App.set('ATP', start + dir * i, false); await wait(140); }
  return start + dir * 4;
}

test('deux options du même réglage choisies coup sur coup : la seconde est appliquée, aucune option n\'est masquée', async () => {
  const r = await rig();
  try {
    assert.equal(r.value('ATH'), 1, 'Dialog Enhancement part de Flat');
    r.App.set('ATH', 0, false);
    await wait(700);
    r.App.set('ATH', 2, false);
    await wait(4500);
    assert.equal(r.value('ATH'), 2, 'l\'ampli reste sur la dernière option choisie');
    assert.deepEqual([...r.App.unsupported('ATH')], []);
    assert.deepEqual(r.titles(), []);
  } finally { r.close(); }
});

test('curseur déplacé (une écriture toutes les 140 ms) : aucun faux « refusé par l\'ampli » au journal', async () => {
  const r = await rig();
  try {
    const last = await drag(r);
    await wait(3000);
    assert.equal(r.value('ATP'), last);
    assert.deepEqual(r.titles(), []);
  } finally { r.close(); }
});

test('curseur déplacé sur un ampli lent (délai entre commandes de 400 ms) : pas de faux refus non plus', async () => {
  const r = await rig({ commandDelay: 400 });
  try {
    const last = await drag(r);
    await wait(5000);
    assert.equal(r.value('ATP'), last);
    assert.deepEqual(r.titles(), []);
  } finally { r.close(); }
});

test('option que le modèle ne connaît pas (ramenée à une autre par l\'ampli) : toujours détectée et masquée', async () => {
  // Comme un VSX-921 : Dialog Enhancement « Up 1 à 4 » ramené à « Off »
  const r = await rig({ rewrite: (c) => (/^0*[2-5]ATH$/.test(c) ? '0ATH' : c) });
  try {
    r.App.set('ATH', 2, false);
    await wait(3500);
    assert.deepEqual([...r.App.unsupported('ATH')], [2, 3, 4, 5]);
    assert.equal(r.value('ATH'), 1, 'le changement non demandé est annulé');
    assert.equal(r.titles().length, 1);
  } finally { r.close(); }
});

test('réglage que l\'ampli laisse inchangé : le refus est signalé une fois', async () => {
  const r = await rig({ rewrite: (c) => (/^\d+ATH$/.test(c) ? null : c) });
  try {
    r.App.set('ATH', 0, false);
    await wait(3000);
    assert.deepEqual([...r.App.unsupported('ATH')], []);
    assert.equal(r.titles().length, 1);
    assert.match(r.titles()[0], /refusé par l'ampli/);
  } finally { r.close(); }
});

// core.js seul, avec un stockage local donné (pas de moteur) : ce que l'appli fait de ce qui est déjà enregistré.
function loadCore(mem) {
  const dummy = new Proxy(function () {}, { get: (t, k) => (k === 'childNodes' ? [] : dummy), set: () => true, apply: () => dummy });
  const ls = { getItem: (k) => mem[k] ?? null, setItem: (k, v) => { mem[k] = String(v); } };
  const localStorage = new Proxy(ls, { ownKeys: () => Object.keys(mem), getOwnPropertyDescriptor: (t, k) => (k in mem ? { enumerable: true, configurable: true, value: mem[k] } : undefined) });
  const ctx = { console, setTimeout, clearTimeout, Date, JSON, Math, Object, Promise, String, Number, Array, RegExp, WeakMap, Set, Error,
    document: { addEventListener() {}, querySelector: () => dummy, querySelectorAll: () => [], createElement: () => dummy, createElementNS: () => dummy, createTextNode: () => dummy },
    localStorage, window: { addEventListener() {}, scrollTo() {} }, requestAnimationFrame: (f) => setTimeout(f, 16), Sections: { adopt() {} },
    Diag: require('../public/journal.js'), Zones: require('../public/zones.js'), I18N: { LANGS: {}, lang: 'fr' }, fetch: async () => ({ ok: true, json: async () => ({}) }) };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/core.js'), 'utf8') + '\nthis.App = App; this.FIRST_RUN = FIRST_RUN;', ctx);
  return ctx;
}

test('options masquées à tort par les versions précédentes : réaffichées une seule fois, les modes d\'écoute restent masqués', () => {
  const mem = { 'pr:unsup:VSX-1021': '{"ATH":[0,2,3,4,5],"ATL":[0,2],"SR":[12]}', 'pr:unsup:VSX-921': '{"ATM":[1]}' };
  loadCore(mem);
  assert.deepEqual(JSON.parse(mem['pr:unsup:VSX-1021']), { SR: [12] });
  assert.deepEqual(JSON.parse(mem['pr:unsup:VSX-921']), {});
  // Détection faite ensuite par la version corrigée : conservée aux lancements suivants
  mem['pr:unsup:VSX-921'] = '{"ATH":[2,3,4,5]}';
  loadCore(mem);
  assert.deepEqual(JSON.parse(mem['pr:unsup:VSX-921']), { ATH: [2, 3, 4, 5] });
});

test('ce nettoyage ne fausse pas la détection du tout premier lancement', () => {
  assert.equal(loadCore({}).FIRST_RUN, true);
  assert.equal(loadCore({ 'pr:lang': '"fr"' }).FIRST_RUN, false);
});

test('réglage enregistré avec délai : la valeur envoyée est celle du dernier geste, et « busy » dure jusqu\'à l\'enregistrement', async () => {
  const ctx = loadCore({});
  const saved = [];
  const p = vm.runInContext('pendingSave', ctx)((v) => new Promise((r) => setTimeout(() => { saved.push(v); r(); }, 40)), 60);
  assert.equal(p.busy, false);
  p.push(100); p.push(120);
  assert.equal(p.busy, true);
  await wait(80);
  assert.equal(p.busy, true, 'enregistrement en cours : l\'état reçu ne doit pas encore déplacer le curseur');
  await wait(80);
  assert.deepEqual(saved, [120]);
  assert.equal(p.busy, false);
});

test('écran qui n\'existe plus pour le récepteur connecté (profil changé, ampli à commandes réduites) : retour à l\'accueil', () => {
  const ctx = loadCore({});
  const App = ctx.App, el = { classList: { toggle() {} } };
  App.register('home', { el });
  App.register('sound', { el, available: (s) => !s.limited });
  App.state = { limited: false }; App.show('sound');
  App.renderTop();
  assert.equal(App.current, 'sound');
  App.state = { limited: true };
  App.renderTop();
  assert.equal(App.current, 'home');
});
