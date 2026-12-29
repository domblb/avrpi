'use strict';
// Faux DOM minimal pour faire tourner les scripts de public/ dans Node (tests de comportement de l'interface) : chaque
// élément retient ses écouteurs, ses enfants, ses attributs et ses propriétés ; tout le reste est absorbé par « dummy ».
// La fenêtre <dialog id="dlg"> suit la norme HTML sur un point qui compte : close() ne déclenche pas « close » tout de
// suite, l'événement est mis en file (tâche suivante).
const fs = require('node:fs'), vm = require('node:vm');
const path = require('node:path');
const PUB = path.join(__dirname, '..', 'public') + path.sep;
function load(files, { asyncClose = true, extra = {} } = {}) {
  const dummy = new Proxy(function () {}, { get: (t, k) => (k === 'childNodes' ? [] : k === Symbol.toPrimitive ? () => '' : dummy), set: () => true, apply: () => dummy });
  // style : ce qui y est écrit est gardé (lisible par « _.p.style »), le reste est sans effet
  const styleOf = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : dummy), set: (t, k, v) => { t[k] = v; return true; } });
  const mk = (tag) => { const d = { tag, on: {}, kids: [], p: { style: styleOf() }, a: {} };
    const fire = (type, ev = {}) => { for (const f of d.on[type] || []) f({ type, currentTarget: dummy, target: dummy, preventDefault() {}, stopPropagation() {}, ...ev }); };
    return new Proxy(function () {}, { get: (t, k) => (k === '_' ? d : k === 'nodeType' ? 1 : k === 'fire' ? fire : k === 'addEventListener' ? (e, f) => { (d.on[e] ||= []).push(f); }
      : k === 'dispatchEvent' ? (ev) => fire(ev.type) : k === 'append' ? (...x) => { d.kids.push(...x); } : k === 'setAttribute' ? (n, v) => { d.a[n] = v; }
      : k === 'getBoundingClientRect' ? () => ({ left: 0, top: 0, width: 600, height: 270 }) : k === 'clientWidth' ? 600 : k === 'clientHeight' ? 270
      : k in d.p ? d.p[k] : dummy), set: (t, k, v) => { if (k === 'innerHTML') d.kids = []; d.p[k] = v; return true; } }); };
  const dlg = { open: false, onclose: null, dataset: {}, kids: [], set innerHTML(v) { this.kids = []; }, append(...x) { this.kids.push(...x); }, addEventListener() {}, querySelectorAll: () => [],
    showModal() { this.open = true; }, close() { if (!this.open) return; this.open = false; const f = () => this.onclose?.({}); if (asyncClose) setTimeout(f, 0); else f(); } };
  const calls = [], mem = {}, docOn = {}, winOn = {};
  // Écouteurs du document retenus (raccourcis clavier) : fireDoc(type, événement) les appelle
  const document = { body: dummy, documentElement: dummy, activeElement: null, hidden: false, addEventListener(e, f) { (docOn[e] ||= []).push(f); }, querySelectorAll: () => [], createElement: mk, createElementNS: (ns, tag) => mk(tag), createTextNode: (s) => ({ nodeType: 3, data: s }),
    querySelector: (s) => (s === '#dlg' ? dlg : s === 'dialog[open]' ? (dlg.open ? dlg : null) : dummy) };
  // Minuteries détachées : celles que l'interface laisse tourner (nouvel essai du site, etc.) ne retiennent pas le test
  const later = (f, ms, ...a) => { const t = setTimeout(f, ms, ...a); t.unref?.(); return t; };
  const ctx = { console, setTimeout: later, clearTimeout, setInterval: () => 0, Date, JSON, Math, Object, Promise, String, Number, Array, RegExp, WeakMap, Set, Map, Error, URL, document,
    Event: function (type) { this.type = type; }, ResizeObserver: function () { this.observe = () => {}; }, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    navigator: { userAgent: 'x' }, localStorage: { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } },
    window: { addEventListener(e, f) { (winOn[e] ||= []).push(f); }, dispatchEvent() {}, scrollTo() {}, devicePixelRatio: 1 }, requestAnimationFrame: (f) => later(f, 16), Sections: { adopt() {} },
    Diag: require(PUB + 'journal.js'), Zones: require(PUB + 'zones.js'), Guided: require(PUB + 'guided.js'), Scenes: { SCENES: [], plan: () => [] }, ApkUpdate: require(PUB + 'update-apk.js'),
    APP_INFO: require(PUB + 'version.js').APP_INFO, guidedDialog() {}, matchMedia: () => ({ matches: false }), I18N: { LANGS: {}, lang: 'fr', t: (s) => s, set() {} },
    fetch: async (path, o) => { calls.push({ path: String(path), body: o && o.body ? JSON.parse(o.body) : null }); return { ok: true, status: 200, json: async () => ({}) }; }, ...extra };
  vm.createContext(ctx);
  // Les écrans Son et Enceintes s'appuient sur soundnow.js, chargé avant eux comme dans index.html
  const at = files.findIndex((f) => f === 'view-sound.js' || f === 'view-speakers.js');
  if (at >= 0 && !files.includes('soundnow.js')) files = [...files.slice(0, at), 'soundnow.js', ...files.slice(at)];
  for (const f of files) vm.runInContext(fs.readFileSync(PUB + f, 'utf8'), ctx, { filename: f });
  // recherche dans un arbre d'elements
  const all = (root, out = []) => { const d = root && root._; if (!d) return out; out.push(root); for (const k of d.kids) all(k, out); return out; };
  const find = (roots, test) => { for (const r of (Array.isArray(roots) ? roots : [roots])) for (const e of all(r)) if (test(e._)) return e; return null; };
  const fireDoc = (type, ev = {}) => { for (const f of docOn[type] || []) f({ type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...ev }); };
  const fireWin = (type, ev = {}) => { for (const f of winOn[type] || []) f({ type, ...ev }); };
  return { ctx, dlg, calls, mem, all, find, fireDoc, fireWin, run: (code) => vm.runInContext(code, ctx), dlgFind: (text) => find(dlg.kids, (d) => d.p.textContent === text) };
}
module.exports = { load, tick: (ms = 30) => new Promise((r) => setTimeout(r, ms)) };
