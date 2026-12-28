'use strict';
// Retour du 27 décembre (VSX-921) : à l'allumage de l'ampli, l'écran de connexion changeait de texte toutes les deux
// secondes. Une seule ligne d'état tant que l'appli réessaie, y compris quand l'ampli revient à une autre adresse.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'boot.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };

function rig(list) {
  const els = {}, handlers = {}, shown = [];
  const $ = (id) => (els[id] ||= { hidden: true, textContent: '' });
  let now = 1000;
  const ctx = vm.createContext({ $, lastTarget: null, retrying: true, lostHost: null, clearTimeout() {}, Date: { now: () => now },
    store: { get: () => list }, App: { demo: false, on: (e, f) => { handlers[e] = f; } },
    setConnState: (p) => shown.push(`${p.title} ${p.sub}`) });
  vm.runInContext(cut('let waitShown = false', "connWhy.onclick = () =>") + cut('function noteLost(host)', '// Appareil trouvé')
    + ';this.api = { showWait, calm, noteLost, recentOf, wake: () => { wakeAt = Date.now(); }, lost: () => lostHost };', ctx);
  return { ...ctx.api, shown, move: (from, to) => handlers.relocated({ from, to }), later: (ms) => { now += ms; } };
}
const known = [{ host: 'old', model: 'VSX-921', name: 'Salon' }];

test('attente calme pendant une minute pour un ampli déjà utilisé, puis le diagnostic ; jamais pour une adresse inconnue', () => {
  const r = rig(known);
  r.showWait('old');
  assert.equal(r.calm('old'), true);
  r.later(59000); r.showWait('old');
  assert.equal(r.calm('old'), true);
  r.later(2000);
  assert.equal(r.calm('old'), false, 'réafficher ne repousse pas la limite');
  r.wake();
  assert.equal(r.calm('old'), true, 'allumage demandé : une nouvelle minute');
  assert.equal(r.calm('typed'), false);
  assert.equal(new Set(r.shown).size, 1, 'un seul texte');
});

// Vu sur le vrai réseau le 28 décembre : la recherche s'arrêtait, mais une dernière progression rouvrait la barre
test('progression reçue après la fin de la recherche : la barre ne revient pas', () => {
  const els = {}, handlers = [];
  const $ = (id) => (els[id] ||= { hidden: true, style: {}, classList: { add() {}, remove() {} } });
  const ctx = vm.createContext({ $, scanning: true, plog() {}, App: { on: (e, f) => { if (e === 'progress') handlers.push(f); } } });
  vm.runInContext(cut("App.on('progress', (p) => {", "const foundEl = $('#found')"), ctx);
  handlers[0]({ phase: 'scan', done: 10, total: 100 });
  assert.equal(els['#progressWrap'].hidden, false);
  els['#progressWrap'].hidden = true; ctx.scanning = false;
  handlers[0]({ phase: 'scan', done: 80, total: 100 });
  assert.equal(els['#progressWrap'].hidden, true);
});

// Vu le 28 décembre : la tentative de connexion suivante effaçait le résultat, la recherche finissait sans rien dire
test('résultat d\'une recherche sans récepteur : il reste affiché pendant les nouvelles tentatives', () => {
  const said = [];
  const ctx = vm.createContext({ setMsg: (t) => said.push(t), scanSaid: true });
  const line = cut("  if (d.status === 'disconnected' && d.error) {\n", '    const p = Diag.connectionProblem').split('\n').slice(1).join('\n');
  vm.runInContext(line, ctx);
  assert.deepEqual(said, []);
  ctx.scanSaid = false; vm.runInContext(line, ctx);
  assert.deepEqual(said, ['']);
  assert.match(cut('async function discover() {', 'for (const [b] of scanBtns) b.onclick'), /scanSaid = false[\s\S]*scanSaid = true/);
});

test('pendant une recherche, un seul bouton pour arrêter', () => {
  const els = {}, $ = (id) => (els[id] ||= { hidden: true });
  const ctx = vm.createContext({ $, lastTarget: { host: 'x' }, retrying: true, waitShown: false, scanning: true, recentOf: () => null, waking: () => false, App: { demo: false } });
  vm.runInContext(cut('function canWake(mac)', '// Ampli déjà utilisé, retrouvé') + ';this.sync = syncConnButtons;', ctx);
  ctx.sync(); assert.equal(els['#btnStop'].hidden, true);
  ctx.scanning = false; ctx.sync(); assert.equal(els['#btnStop'].hidden, false);
});

test('« relocated » du moteur arrive bien à l\'écran de connexion', () => {
  const core = fs.readFileSync(path.join(__dirname, '..', 'public', 'core.js'), 'utf8');
  assert.match(core, /addEventListener\('relocated'.*App\.emit\('relocated', d\)/);
});

test('ampli qui démarre à une nouvelle adresse : même attente, même nom, et l\'ancienne adresse reste celle à remplacer', () => {
  const r = rig(known);
  r.showWait('old'); r.noteLost('old');
  r.later(20000); r.move('old', 'new');
  assert.equal(r.calm('new'), true);
  r.showWait('new'); r.noteLost('new');
  assert.equal(new Set(r.shown).size, 1, r.shown.join(' / '));
  assert.equal(r.lost(), 'old');
  r.move('new', 'third'); r.noteLost('third');
  assert.equal(r.recentOf('third').host, 'old', 'deux changements de suite');
  r.later(41000);
  assert.equal(r.calm('third'), false, 'la minute court depuis le début');
});

// Vu sur le vrai VSX-921 le 28 décembre : il ne donne pas sa MAC (« 000000000000 »), « Allumer le récepteur » ne faisait
// rien. Le bouton n'apparaît que si le paquet d'allumage peut partir.
test('« Allumer le récepteur » : seulement si sa MAC est connue, sinon « Réessayer » reste proposé hors attente', () => {
  const els = {}, $ = (id) => (els[id] ||= { hidden: true });
  const ctx = vm.createContext({ $, lastTarget: { host: 'x' }, retrying: true, waitShown: false, scanning: false, waking: () => false, App: { demo: false }, entry: null });
  vm.runInContext(cut('function canWake(mac)', '// Ampli déjà utilisé, retrouvé') + ';recentOf = () => entry; this.sync = syncConnButtons;', ctx);
  const wake = (mac) => { ctx.entry = { host: 'x', mac }; ctx.sync(); return !els['#btnWake'].hidden; };
  assert.equal(wake('0009B0123456'), true);
  assert.equal(els['#btnReconnect'].hidden, true);
  assert.equal(wake('00:09:B0:12:34:56'), true);
  for (const mac of [undefined, null, '', '000000000000', 'FFFFFFFFFFFF']) assert.equal(wake(mac), false, String(mac));
  assert.equal(els['#btnReconnect'].hidden, false);
});
