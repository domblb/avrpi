'use strict';
// Revue d'ergonomie du 14 décembre 2026 (lot B, mise en page sur téléphone) : la part de logique JavaScript des corrections.
// Le reste (tailles, marges, cibles tactiles) a été mesuré dans un vrai Chrome, le faux DOM ne calcule aucune mise en page.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load } = require('./_dom');

const narrow = (matches) => ({ matchMedia: () => ({ matches, addEventListener() {} }) });
const has = (L, root, pred) => L.all(root).some((e) => pred(e._));

// ---------- 2. Accueil : sur téléphone, l'entrée vient juste après le volume ----------

function home(matches) {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-home.js'], { extra: narrow(matches) });
  const view = L.run('App').views.home, grid = view.el._.kids[0];
  const card = (stack) => ({
    dial: stack._.kids.findIndex((k) => has(L, k, (d) => d.a.class === 'dial')),
    input: stack._.kids.findIndex((k) => has(L, k, (d) => d.tag === 'h2' && d.p.textContent === 'Entrée')),
    presets: stack._.kids.findIndex((k) => has(L, k, (d) => d.tag === 'h2' && d.p.textContent === 'Presets')),
    mode: stack._.kids.findIndex((k) => has(L, k, (d) => d.tag === 'h2' && d.p.textContent === 'Mode d\'écoute')),
    zone: stack._.kids.findIndex((k) => k._.a['data-zone'] === 'z2'),
  });
  return { L, grid, card };
}

test('B2 accueil (téléphone) : volume, entrée, presets, zones puis emphase, dans une seule colonne', () => {
  const { grid, card } = home(true);
  const one = grid._.kids[0], i = card(one);
  assert.equal(i.dial, 0, 'le volume en premier');
  assert.equal(i.input, 1, 'l\'entrée juste après le volume');
  assert.ok(i.presets > i.input && i.zone > i.presets, `ordre ${JSON.stringify(i)}`);
  assert.ok(i.mode > i.presets, 'le mode d\'écoute reste là, après les presets');
  assert.equal(one._.kids.length, 9, 'rien n\'est retiré (cadran, entrée, lecture, presets, mode, 3 zones, emphase)');
});

test('B2 accueil (ordinateur) : les deux colonnes ne changent pas', () => {
  const { grid, card } = home(false);
  const [left, right] = grid._.kids, l = card(left), r = card(right);
  assert.equal(l.dial, 0); assert.equal(l.zone, 1, 'zones sous le cadran');
  assert.equal(r.presets, 0); assert.equal(r.input, 1); assert.equal(r.mode, 3, 'presets, entrée, lecture, mode à droite');
});

// ---------- 7. Modes d'écoute : familles repliées sur téléphone, sauf celle du mode en cours ----------

function sound(matches, mode = '0010') {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-sound.js'], { extra: narrow(matches) });
  L.run(`App.status = 'connected'; App.meta.modes = { '0001': 'STEREO', '0010': 'STANDARD', '0013': 'PRO LOGIC II MOVIE', '0101': 'ACTION', '0151': 'AUTO LEVEL CONTROL' };
    App.state = { model: 'X', mode: '${mode}', input: '19', audio: null, params: {}, names: {}, levels: null, eq: null, tone: null, bass: null, treble: null, inputLevels: {} };`);
  const App = L.run('App'), view = App.views.sound;
  const search = L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Filtrer les modes'); search.value = '';
  view.update(App.state);
  const fams = () => L.all(view.el).filter((e) => e._.tag === 'details').map((e) => ({ name: L.find(e, (d) => d.tag === 'summary')._.p.textContent, open: 'open' in e._.a }));
  return { L, App, view, search, fams };
}

test('B7 modes (téléphone) : seule la famille du mode en cours est ouverte', () => {
  const { fams } = sound(true);
  const f = fams();
  assert.equal(f.length, 4);
  assert.deepEqual(f.filter((x) => x.open).map((x) => x.name), ['Standard, Dolby, DTS, Neo (2)'], JSON.stringify(f));
});

test('B7 modes (téléphone) : une recherche ouvre les familles qui correspondent', () => {
  const { L, view, search, fams, App } = sound(true);
  search.value = 'o'; L.find(view.el, (d) => d.tag === 'input').fire('input');
  view.update(App.state);
  assert.ok(fams().length >= 2 && fams().every((x) => x.open), JSON.stringify(fams()));
});

test('B7 modes (ordinateur) : les quatre familles ouvertes par défaut le restent', () => {
  const { fams } = sound(false, '0001');
  assert.ok(fams().every((x) => x.open), JSON.stringify(fams()));
});

// ---------- 4. Plan des enceintes : la plus proche du doigt gagne, dans un rayon fait pour un doigt ----------

test('B4 plan : un appui choisit l\'enceinte la plus proche, dans le rayon donné', () => {
  const L = load(['core.js', 'view-speakers.js']);
  const pick = (x, y, r) => L.run(`spkPick(${x}, ${y}, [{ c: 'FL', x: 150, y: 110, r: 22 }, { c: 'FHL', x: 220, y: 160, r: 17 }, { puck: true, x: 300, y: 285, r: 13 }], ${r})?.c ?? (spkPick(${x}, ${y}, [{ puck: true, x: 300, y: 285, r: 13 }], ${r}) ? 'puck' : null)`);
  // Plan dessiné à 294 px de large (téléphone de 360 px) : 30 px à l'écran valent 61 unités du plan
  assert.equal(pick(150 + 45, 110 + 30, 61), 'FHL', 'à 54 unités de FL et 32 de FHL : FHL');
  assert.equal(pick(150 - 50, 110 + 30, 61), 'FL', 'à 58 unités de FL, hors de son disque (22) : FL quand même');
  assert.equal(pick(300 + 40, 285 + 40, 61), 'puck', 'le point d\'écoute se saisit à 56 unités');
  assert.equal(pick(150 - 70, 110, 61), null, 'trop loin de tout : rien');
  // Ordinateur : rayon plus petit que le disque, le disque garde sa taille
  assert.equal(pick(150 + 21, 110, 10), 'FL');
});

// ---------- 10. Courbes 3D : un graphe utile à 360 px, le même qu'avant sur ordinateur ----------

test('B10 courbes : à 294 et 346 px de large, le graphe occupe au moins 60 % de la toile et les dix poignées se séparent', () => {
  const L = load(['core.js', 'curves.js']);
  for (const w of [294, 346]) {
    const g = L.run(`curveGeo(${w}, 270)`);
    assert.ok((g.x1 - g.x0) / w >= 0.6, `${w} px : graphe de ${g.x1 - g.x0} px`);
    assert.ok(g.x1 + 3 * g.dx <= w, 'la couche du fond tient dans la toile');
    const lg = (f) => Math.log(f / 20) / Math.log(1000), xs = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map((f) => g.x0 + lg(f) * (g.x1 - g.x0));
    assert.ok(Math.min(...xs.slice(1).map((x, i) => x - xs[i])) > 12, 'poignées de 10 px séparées');
  }
  // Ordinateur : la géométrie d'avant (perspective 26 × 14, 150 px à droite pour les noms des couches)
  assert.deepEqual(JSON.parse(JSON.stringify(L.run('curveGeo(600, 270)'))), { w: 600, h: 270, narrow: false, dx: 26, dy: 14, x0: 34, x1: 450, y0: 54, y1: 244, yc: 149 });
});

// ---------- 13. Courbes 3D : couleurs des couches lues dans le thème ----------

test('B13 courbes : les couleurs des couches viennent des jetons du thème', () => {
  const T = { '--curve-x': '#111111', '--curve-tone': '#222222', '--curve-eq': '#333333', '--fg': '#444444' };
  const L = load(['core.js', 'curves.js'], { extra: { getComputedStyle: () => ({ getPropertyValue: (k) => T[k] || '' }) } });
  L.run(`App.status = 'connected'; App.meta.params = {}; App.state = { model: 'X', params: {}, eq: null, tone: false };`);
  const card = L.run('CurvesCard()'), cv = L.find(card.el, (d) => d.tag === 'canvas');
  const drawn = [];
  const ctx = new Proxy({ fillText(t) { drawn.push([t, this.fillStyle]); }, measureText: (t) => ({ width: String(t).length * 6 }) }, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
  cv.getContext = () => ctx;
  card.update(L.run('App.state'));
  const col = (t) => drawn.find(([x]) => x === t)?.[1];
  assert.equal(col('Courbe X'), '#111111');
  assert.equal(col('Tonalité'), '#222222');
  assert.equal(col('Égaliseur'), '#333333');
  assert.equal(col('Total'), '#444444');
});

test('B13 courbes : jetons du thème sombre identiques aux couleurs d\'avant, thème clair lisible sur le fond du graphe', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  const tok = (block, k) => (block.match(new RegExp(`${k}\\s*:\\s*(#[0-9a-f]{6})`, 'i')) || [])[1];
  const dark = css.match(/^:root \{[^}]*\}/m)[0], light = css.match(/^:root\[data-theme=light\] \{[^}]*\}/m)[0];
  assert.deepEqual(['--curve-x', '--curve-tone', '--curve-eq'].map((k) => tok(dark, k)), ['#7aa2ff', '#4cd4a0', '#ff9f1c']);
  const lum = (h) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; const n = parseInt(h.slice(1), 16); return 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const bg = tok(light, '--panel2');
  for (const k of ['--curve-x', '--curve-tone', '--curve-eq']) assert.ok(ratio(tok(light, k), bg) >= 4.5, `${k} ${tok(light, k)} sur ${bg}`);
});

test('accueil : les boutons des zones sont dans la carte du volume, sous ses touches', () => {
  const { L, grid } = home(true);
  const dialCard = grid._.kids[0]._.kids[0];
  const kids = dialCard._.kids, vol = kids.findIndex((k) => k._.a.class === 'vol-btns'), strip = kids.findIndex((k) => /zone-strip/.test(k._.a.class || ''));
  assert.ok(vol >= 0 && strip === vol + 1, `ordre ${vol} ${strip}`);
  assert.equal(L.all(grid).filter((e) => /zone-strip/.test(e._.a.class || '')).length, 1, 'une seule fois sur l\'Accueil');
});
