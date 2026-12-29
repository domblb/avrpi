'use strict';
// Revue d'ergonomie du 14 décembre 2026 (lot A) : gestes et textes qui faisaient autre chose que ce qu'on attendait.
// Chaque point a été mesuré sur le faux ampli avant d'être corrigé. Les scripts de public/ tournent sur un faux DOM.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { load, tick } = require('./_dom');

const levelCalls = (L) => L.calls.filter((c) => c.path === '/api/levels');
const lastLevels = (L) => levelCalls(L).at(-1)?.body.values;

// ---------- 1. Curseurs de niveau : un appui sur la piste n'écrit rien (A3) ----------

function speakers(levels = [56, 44, 56, 50, 50, 60]) {
  const L = load(['core.js', 'view-speakers.js']);
  L.run(`App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.meta.channelNames = {}; App.status = 'connected';
    App.state = { model: 'X', mode: '0001', levels: ${JSON.stringify(levels)}, audio: { output: [1, 1, 1, 1, 1, 1], input: [1, 1, 1, 0, 0, 0] }, ssc: {}, spk: 0, params: {} };`);
  const App = L.run('App'), view = App.views.speakers;
  view.update(App.state);
  return { L, App, view };
}
// Curseur du navigateur : min et max sont des propriétés (le faux DOM ne les tire pas des attributs)
const asRange = (r) => { r.min = 26; r.max = 74; return r; };

test('A3 enceintes : un appui sur la piste du curseur de niveau ne change rien, seul le bouton se saisit', async () => {
  const { L, view } = speakers();
  const slider = asRange(L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === "Niveau de l'enceinte"));
  assert.equal(+slider.value, 56, 'FL choisie');
  // Appui au bout de la piste : le navigateur met la valeur au maximum et envoie « input »
  slider.fire('pointerdown', { clientX: 595 }); slider.value = 74; slider.fire('input'); slider.fire('pointerup'); slider.fire('change');
  await tick(200);
  assert.equal(levelCalls(L).length, 0, 'aucune écriture de niveau');
  assert.equal(+slider.value, 56, 'curseur remis à sa place');
  // Geste parti du bouton (56 → x ≈ 372 sur 600 px) : il règle le niveau
  slider.fire('pointerdown', { clientX: 372 }); slider.fire('pointermove', { clientX: 400 }); slider.value = 60; slider.fire('input'); slider.fire('pointerup'); slider.fire('change');
  await tick(200);
  assert.equal(lastLevels(L)?.[0], 60, 'glisser depuis le bouton écrit');
  // Clavier (flèches sur le curseur) : aucun appui, le pas passe
  slider.value = 61; slider.fire('input'); slider.fire('change');
  await tick(200);
  assert.equal(lastLevels(L)?.[0], 61, 'le pas au clavier écrit');
});

test('A3 voix et basses : un appui sur la piste ne change rien', async () => {
  const L = load(['core.js', 'emphasis.js']), App = L.run('App');
  L.run(`App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.status = 'connected';
    App.meta.params = { ATH: { type: 'enum', label: 'Dialog Enhancement', options: { 0: 'Off', 1: 'Flat' } }, ATM: { type: 'enum', label: 'LFE', options: { 0: '0 dB', 1: '-5 dB' } } };
    App.state = { model: 'VSX-921', levels: [50, 50, 50, 50, 50, 50], params: { ATH: 0, ATM: 0 }, bass: null, tone: false };`);
  const card = L.run('EmphasisCard()');
  card.update(App.state);
  // Curseurs « Voix » et « Basses » : −6 à +12 dB autour du réglage de l'ampli (0 = réglage actuel)
  const offRange = (r) => { r.min = -12; r.max = 24; return r; };
  const center = offRange(L.find(card.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Voix'));
  const sub = offRange(L.find(card.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Basses'));
  // Curseur à 0 : bouton au tiers (x = 200). Appui au tout début de la piste → −6 dB d'un coup sans la protection
  center.fire('pointerdown', { clientX: 4 }); center.value = -12; center.fire('input'); center.fire('pointerup'); center.fire('change');
  sub.fire('pointerdown', { clientX: 596 }); sub.value = 24; sub.fire('input'); sub.fire('pointerup'); sub.fire('change');
  await tick(200);
  assert.equal(levelCalls(L).length, 0, 'aucune écriture de niveau');
  assert.deepEqual([+center.value, +sub.value], [0, 0]);
  center.fire('pointerdown', { clientX: 200 }); center.fire('pointermove', { clientX: 220 }); center.value = 2; center.fire('input'); center.fire('pointerup'); center.fire('change');
  await tick(200);
  assert.equal(lastLevels(L)?.[1], 52, 'glisser depuis le bouton écrit');
  sub.value = 1; sub.fire('input'); sub.fire('change');   // clavier
  await tick(200);
  assert.equal(lastLevels(L)?.[5], 51, 'le pas au clavier écrit');
});

// ---------- 2. Modifier un preset : les cases sont celles du preset (N11) ----------

function presetEdit(existing) {
  const L = load(['core.js', 'diag.js', 'view-more.js']);
  L.run(`App.status = 'connected'; App.state = { input: '19', mode: '0001', spk: 1, params: { ATH: 0 }, levels: [50, 50], eq: [0, 50, 50], tone: false, bass: 0, treble: 0,
    volume: 100, mute: false, z2: { power: null }, tuner: { preset: null }, names: {} };`);
  L.run(`presetDialog(${JSON.stringify(existing)})`);
  // Case non cochée : le faux DOM ne garde pas « checked: false », on remet la valeur du navigateur
  for (const cb of L.dlg.kids.flatMap((k) => L.all(k)).filter((e) => e._.tag === 'input' && e._.a.type === 'checkbox')) if (cb._.p.checked !== true) cb.checked = false;
  return L;
}
const sentFields = (L) => [...(L.calls.find((c) => c.path === '/api/presets')?.body.fields || [])].sort();

test('N11 presets : « Recapturer » reprend les réglages que le preset contient, pas ceux par défaut', async () => {
  const L = presetEdit({ id: 'p1', name: 'Film', data: { input: '19', volume: 90, mute: false } });
  L.dlgFind('Recapturer').fire('click');
  await tick();
  assert.deepEqual(sentFields(L), ['input', 'mute', 'volume'], 'le volume reste dans le preset');
  const eq = presetEdit({ id: 'p2', name: 'Courbe', data: { eq: [0, 52, 50] } });
  eq.dlgFind('Recapturer').fire('click');
  await tick();
  assert.deepEqual(sentFields(eq), ['eq'], 'une courbe d\'égaliseur reste une courbe d\'égaliseur');
});

test('N11 presets : un nouveau preset part des réglages par défaut', async () => {
  const L = presetEdit(null);
  L.find(L.dlg.kids, (d) => d.tag === 'input' && !d.a.type).value = 'Nuit';
  L.dlgFind('Créer').fire('click');
  await tick();
  assert.deepEqual(sentFields(L), ['bass', 'eq', 'input', 'levels', 'mode', 'params', 'spk', 'tone', 'treble']);
});

// ---------- 3. Flèches du clavier sur un curseur (A1/N7) ----------

const ALL = ['core.js', 'emphasis.js', 'curves.js', 'view-home.js', 'view-speakers.js', 'view-sound.js', 'diag.js', 'guided-ui.js', 'view-more.js', 'view-help.js', 'view-install.js', 'view-remote.js', 'boot.js'];
// Élément visé, avec juste ce qu'il faut de « matches » pour les sélecteurs du raccourci
const target = (tag, type) => ({ tag, type, matches: (sel) => sel.split(',').map((s) => s.trim()).some((s) => {
  if (s === 'input[type=range]') return tag === 'input' && type === 'range';
  if (s === 'input:not([type=range])') return tag === 'input' && type !== 'range';
  return s === tag;
}) });
function booted() {
  const L = load(ALL, { extra: { EventSource: function () { this.addEventListener = () => {}; }, I18N: { LANGS: {}, lang: 'fr', t: (s) => s, set() {}, init() {} } } });
  L.run("App.status = 'connected';");
  const volCmds = () => L.calls.filter((c) => c.path === '/api/cmd' && /^volume(Up|Down)$/.test(c.body?.name)).map((c) => c.body.name);
  return { L, volCmds };
}

test('A1 clavier : les flèches sur un curseur restent au curseur, le volume ne bouge pas', () => {
  const { L, volCmds } = booted();
  const ev = { key: 'ArrowUp', target: target('input', 'range') };
  L.fireDoc('keydown', ev);
  L.fireDoc('keydown', { key: 'ArrowDown', target: target('input', 'range') });
  assert.deepEqual(volCmds(), [], 'aucune commande de volume');
  // Ailleurs sur la page, les flèches règlent toujours le volume
  L.fireDoc('keydown', { key: 'ArrowUp', target: target('body') });
  L.fireDoc('keydown', { key: 'ArrowDown', target: target('body') });
  assert.deepEqual(volCmds(), ['volumeUp', 'volumeDown']);
});

test('A1 clavier : une touche déjà prise en charge (defaultPrevented) n\'est pas reprise par le raccourci', () => {
  const { L, volCmds } = booted();
  L.fireDoc('keydown', { key: 'ArrowUp', target: target('div'), defaultPrevented: true });
  assert.deepEqual(volCmds(), []);
});

// ---------- 4. Molette sur le cadran de volume (A7) ----------

function dial(volume = 100) {
  let clock = 1e6;
  class FakeDate extends Date { static now() { return clock; } }
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-home.js'], { extra: { Date: FakeDate } });
  L.run(`var sent = []; var dial = VolumeDial((v) => sent.push(v)); dial.set(${volume}, false, 161);`);
  const svg = L.run('dial.el');
  const wheel = (n, gap, deltaY) => { for (let i = 0; i < n; i++) { svg.fire('wheel', { deltaY }); clock += gap; } };
  return { L, svg, wheel, at: () => clock, wait: (ms) => { clock += ms; }, last: () => L.run('sent.at(-1)') };
}

test('A7 molette : un lancer de molette (15 crans en 300 ms) monte le volume de 2 dB au plus', async () => {
  const d = dial(100);
  d.svg.fire('pointerenter'); d.wait(600);   // souris posée sur le cadran
  d.wheel(15, 20, -100);
  await tick(200);
  const rise = (d.last() - 100) * 0.5;
  assert.ok(rise > 0, 'la molette agit toujours');
  assert.ok(rise <= 2, `hausse de ${rise} dB`);
});

test('A7 molette : la baisse reste immédiate et des crans posés un à un montent chacun', async () => {
  const d = dial(100);
  d.svg.fire('pointerenter'); d.wait(600);
  d.wheel(15, 20, 100);
  await tick(200);
  assert.equal(d.last(), 70, 'baisse de 15 dB comme avant');
  d.wait(500);
  d.wheel(4, 300, -100);   // un cran toutes les 300 ms
  await tick(200);
  assert.equal(d.last(), 78, 'chaque cran délibéré compte');
});

test('A7 molette : la règle du repos de 500 ms reste', async () => {
  const d = dial(100);
  d.svg.fire('pointerenter'); d.wait(100);
  d.wheel(1, 20, -100);
  await tick(200);
  assert.equal(d.last(), undefined, 'page qu\'on fait défiler : rien');
});

test('A7 molette : l\'élan d\'un pavé tactile (40 crans en 1,6 s) ne monte pas plus de 2 dB', async () => {
  const d = dial(100);
  d.svg.fire('pointerenter'); d.wait(600);
  d.wheel(40, 40, -100);
  await tick(200);
  const rise = (d.last() - 100) * 0.5;
  assert.ok(rise > 0 && rise <= 2, `hausse de ${rise} dB`);
});

test('A7 molette : sur une échelle de 1 dB par pas, un lancer ne monte pas plus de 2 dB non plus', async () => {
  const d = dial(100);
  d.L.run('App.meta.volumeScale = { max: 185, zero: 161, step: 1 }');
  d.svg.fire('pointerenter'); d.wait(600);
  d.wheel(15, 20, -100);
  await tick(200);
  const rise = (d.last() - 100) * 1;
  assert.ok(rise > 0 && rise <= 2, `hausse de ${rise} dB`);
});

// ---------- 5. Balance dirigée : seuls ses canaux sont rétablis (A5) ----------

test('A5 balance dirigée : un niveau qu\'elle ne touche pas (caisson) garde sa nouvelle valeur', async () => {
  const { L, App, view } = speakers([50, 50, 50, 50, 50, 50]);
  const toggle = L.find(view.el, (d) => d.tag === 'input' && d.a.type === 'checkbox');   // « Balance dirigée » vient en premier
  const svg = L.find(view.el, (d) => d.tag === 'svg');
  const puck = L.find(view.el, (d) => d.tag === 'g' && d.a.class === 'puck');
  toggle.checked = true; toggle.fire('change');
  puck.fire('pointerdown', { pointerId: 1 }); svg.fire('pointermove', { clientX: 0, clientY: 0 }); svg.fire('pointerup');   // coin avant gauche
  await tick(200);
  const balanced = lastLevels(L);
  assert.ok(balanced[0] > 50 && balanced[2] < 50, 'FL monte, FR baisse');
  assert.equal(balanced[5], 50, 'le caisson n\'est pas touché');
  // L'ampli confirme, puis le caisson passe à +5 dB (curseur, façade ou autre écran)
  App.state.levels = [...balanced.slice(0, 5), 60];
  view.update(App.state);
  puck.fire('pointerdown', { pointerId: 1 }); svg.fire('pointermove', { clientX: 0, clientY: 0 }); svg.fire('pointerup');
  await tick(200);
  assert.equal(lastLevels(L)[5], 60, 'la balance ne renvoie pas l\'ancien caisson');
  toggle.checked = false; toggle.fire('change');
  await tick(50);
  assert.deepEqual(lastLevels(L), [50, 50, 50, 50, 50, 60], 'canaux de la balance rétablis, caisson gardé');
});

// ---------- 6. « Détecter » ne masque que les modes essayés (A18) ----------

test('A18 modes d\'écoute : un mode que la détection n\'a pas essayé n\'est pas masqué', () => {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-sound.js']);
  L.run(`App.status = 'connected'; App.meta.modes = { '0001': 'STEREO', '0010': 'STANDARD', '0051': 'THX CINEMA', '0212': 'ECO MODE 1' };
    App.state = { model: 'X', mode: '0001', input: '19', audio: null, params: {}, names: {}, levels: null, eq: null, tone: null, bass: null, treble: null, inputLevels: {} };`);
  // Résultat enregistré par une version précédente : seulement la liste des modes acceptés
  L.mem['pr:avail'] = JSON.stringify({ '19|--': ['0001'] });
  const App = L.run('App'), view = App.views.sound;
  L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Filtrer les modes').value = '';
  view.update(App.state);
  const chips = L.all(view.el).filter((e) => e._.tag === 'button' && /\bchip\b/.test(e._.a.class || '')).map((e) => e._.p.textContent);
  assert.ok(chips.includes('STEREO'));
  assert.ok(!chips.includes('STANDARD'), 'essayé et refusé : masqué');
  assert.ok(chips.includes('THX CINEMA'), 'THX, jamais essayé : montré');
  assert.ok(chips.includes('ECO MODE 1'), 'ECO, jamais essayé : montré');
});

// ---------- 7. Renommer une entrée : la règle est dite et vérifiée avant de fermer (A31) ----------

test('A31 renommer : un nom avec accent est refusé dans la fenêtre, le texte tapé reste', async () => {
  const L = load(['core.js', 'view-install.js']);
  L.run(`App.status = 'connected'; App.meta.inputs = { '19': 'HDMI 1' };
    App.state = { model: 'X', names: { '19': 'HDMI 1' }, params: {}, protocol: 'pioneer' };`);
  const App = L.run('App'), view = App.views.install;
  try { view.update(App.state); } catch { /* cartes sans rapport */ }
  L.find(view.el, (d) => d.tag === 'button' && d.p.textContent === 'Renommer').fire('click');
  assert.equal(L.dlg.open, true);
  const shown = L.dlg.kids.flatMap((k) => L.all(k)).map((e) => e._.p.textContent).filter(Boolean);
  assert.ok(shown.some((t) => /ASCII/.test(t) && /accent/.test(t)), 'la vraie règle est écrite dans la fenêtre');
  const input = L.find(L.dlg.kids, (d) => d.tag === 'input');
  input.value = 'Télé salon';
  L.dlgFind('Renommer').fire('click');
  await tick();
  assert.equal(L.dlg.open, true, 'la fenêtre reste ouverte');
  assert.equal(input.value, 'Télé salon', 'le texte tapé reste');
  assert.ok(L.dlgFind('Nom invalide (1 à 14 caractères ASCII)'), 'l\'erreur est dite');
  assert.equal(L.calls.filter((c) => c.path === '/api/rename').length, 0, 'rien n\'est envoyé');
  input.value = 'TV salon';
  L.dlgFind('Renommer').fire('click');
  await tick();
  assert.equal(L.dlg.open, false, 'nom valable : la fenêtre se ferme');
  assert.deepEqual(L.calls.filter((c) => c.path === '/api/rename').map((c) => c.body), [{ id: '19', name: 'TV salon' }]);
});

// ---------- 8. Courbe X : « Annuler » remet la vraie valeur (A15) ----------

test('A15 courbe X : l\'aperçu ne touche pas à l\'état, « Annuler » remontre la valeur de l\'ampli', async () => {
  const L = load(['core.js', 'curves.js']);
  L.run(`App.status = 'connected'; App.meta.params = { SST: { type: 'range', min: -3, max: 0, step: 0.5, codeStep: -0.5, unit: 'dB' } };
    App.state = { model: 'X', params: { SST: 0 }, eq: null, tone: false };`);
  const App = L.run('App'), card = L.run('CurvesCard()');
  card.update(App.state);
  L.find(card.el, (d) => d.tag === 'button' && d.a['data-l'] === 'x').fire('click');
  const cv = L.find(card.el, (d) => d.tag === 'canvas');
  // Couche X (z = 3) : point à 20 Hz sur la ligne 0 dB = (112, 107) ; on tire vers 16 kHz, −6 dB
  cv.fire('pointerdown', { clientX: 112, clientY: 107, pointerId: 1 });
  cv.fire('pointermove', { clientX: 508, clientY: 170 });
  const info = L.find(card.el, (d) => d.tag === 'div' && /^Courbe X/.test(d.p.textContent || ''));
  assert.match(info._.p.textContent, /Courbe X : -\d/, 'l\'aperçu est dessiné');
  cv.fire('pointerup');
  await tick();
  assert.equal(L.dlg.open, true, 'confirmation demandée');
  assert.equal(App.state.params.SST, 0, 'rien d\'écrit dans l\'état avant la confirmation');
  L.dlgFind('Annuler').fire('click');
  await tick();
  assert.equal(App.state.params.SST, 0);
  assert.match(info._.p.textContent, /Courbe X : 0\.0 dB/, 'la valeur de l\'ampli est remontrée');
  assert.equal(L.calls.filter((c) => c.path === '/api/set').length, 0, 'rien n\'est envoyé');
});

test('A15 courbe X : après « Confirmer », la valeur choisie reste affichée et part une seule fois', async () => {
  const L = load(['core.js', 'curves.js']);
  L.run(`App.status = 'connected'; App.meta.params = { SST: { type: 'range', min: -3, max: 0, step: 0.5, codeStep: -0.5, unit: 'dB' } };
    App.state = { model: 'X', params: { SST: 0 }, eq: null, tone: false };`);
  const App = L.run('App'), card = L.run('CurvesCard()');
  card.update(App.state);
  L.find(card.el, (d) => d.tag === 'button' && d.a['data-l'] === 'x').fire('click');
  const cv = L.find(card.el, (d) => d.tag === 'canvas');
  cv.fire('pointerdown', { clientX: 112, clientY: 107, pointerId: 1 });
  cv.fire('pointermove', { clientX: 508, clientY: 170 });
  const info = L.find(card.el, (d) => d.tag === 'div' && /^Courbe X/.test(d.p.textContent || ''));
  const shown = info._.p.textContent;
  cv.fire('pointerup');
  await tick();
  L.dlgFind('Confirmer').fire('click');
  await tick();
  assert.equal(L.calls.filter((c) => c.path === '/api/set').length, 1, 'une seule écriture');
  assert.equal(info._.p.textContent, shown, 'pas de retour à l\'ancienne valeur en attendant l\'ampli');
});

// ---------- 9. Preset qui monte le volume : comparé en dB (A2) ----------

function preset(scale, volume) {
  const L = load(['core.js', 'diag.js', 'view-more.js']);
  L.run(`App.status = 'connected'; ${scale ? `App.meta.volumeScale = ${JSON.stringify(scale)};` : ''} App.state = { volume: ${volume}, names: {} };`);
  const go = (data) => { L.run(`applyPreset(${JSON.stringify({ id: 'p1', name: 'Film', data })})`); return tick(); };
  const applied = () => L.calls.filter((c) => /\/apply$/.test(c.path)).length;
  const said = () => L.dlg.kids.flatMap((k) => L.all(k)).map((e) => e._.p.textContent).filter(Boolean).join(' | ');
  return { L, go, applied, said };
}

test('A2 preset : sur une échelle de 1 dB par pas, +18 dB demande confirmation et le bon chiffre est dit', async () => {
  const p = preset({ max: 185, zero: 161, step: 1 }, 100);
  await p.go({ volume: 118 });
  assert.equal(p.L.dlg.open, true, 'confirmation demandée');
  assert.equal(p.applied(), 0);
  assert.match(p.said(), /\(\+18\.0 dB\)/);
  const q = preset({ max: 185, zero: 161, step: 1 }, 100);
  await q.go({ volume: 125 });
  assert.match(q.said(), /\(\+25\.0 dB\)/, '+25 dB annoncé +25 dB, pas +13');
});

test('A2 preset : volume actuel inconnu, confirmation avec le volume visé', async () => {
  const p = preset(null, 'null');
  await p.go({ volume: 150 });
  assert.equal(p.L.dlg.open, true, 'confirmation demandée');
  assert.equal(p.applied(), 0);
  assert.ok(p.said().includes('Le volume actuel est inconnu. Le preset le réglera à -5.5 dB.'), p.said());
  p.L.dlgFind('Confirmer').fire('click');
  await tick();
  assert.equal(p.applied(), 1, 'appliqué après accord');
});

test('A2 preset : le volume annoncé est celui que la limite de sécurité laissera passer', async () => {
  const p = preset(null, 100);   // limite par défaut : 161, soit 0.0 dB
  await p.go({ volume: 181 });
  assert.match(p.said(), /de -30\.5 dB à 0\.0 dB \(\+30\.5 dB\)/, p.said());
  const q = preset(null, 'null');
  await q.go({ volume: 181 });
  assert.ok(q.said().includes('Le preset le réglera à 0.0 dB.'), q.said());
});

test('A2 preset : une hausse de 10 dB ou moins part sans question', async () => {
  const p = preset(null, 100);
  await p.go({ volume: 120 });   // +10 dB à 0,5 dB par pas
  assert.equal(p.L.dlg.open, false);
  assert.equal(p.applied(), 1);
});

// ---------- 10. Aide de la balance dirigée : elle dit ce qui se passe (A16) ----------

test('A16 aide de la balance dirigée : les enceintes proches du point montent, comme le calcule l\'appli', async () => {
  const Sections = require('../public/sections');
  const ex = Sections.HELP["speakers:Salle d'écoute"].examples[0];
  assert.doesNotMatch(ex, /droite montent/, 'plus le texte inverse');
  assert.match(ex, /gauche/); assert.match(ex, /montent/);
  // Le texte est traduit dans toutes les langues
  const dir = path.join(__dirname, '..', 'i18n');
  assert.ok(ex in JSON.parse(fs.readFileSync(path.join(dir, 'catalog.json'), 'utf8')), 'au catalogue');
  for (const f of fs.readdirSync(dir).filter((x) => /^[a-z]{2}\.json$/.test(x))) {
    const tr = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))[ex];
    assert.ok(tr && tr !== ex, `traduit en ${f}`);
  }
  // Et le calcul va dans ce sens : point vers l'avant gauche → avant gauche monte, avant droite baisse
  const { L, view } = speakers([50, 50, 50, 50, 50, 50]);
  L.find(view.el, (d) => d.tag === 'input' && d.a.type === 'checkbox').checked = true;
  L.find(view.el, (d) => d.tag === 'input' && d.a.type === 'checkbox').fire('change');
  L.find(view.el, (d) => d.tag === 'g' && d.a.class === 'puck').fire('pointerdown', { pointerId: 1 });
  L.find(view.el, (d) => d.tag === 'svg').fire('pointermove', { clientX: 0, clientY: 0 });
  await tick(200);
  const v = lastLevels(L);
  assert.ok(v[0] > 50 && v[3] > 50 && v[2] < 50 && v[4] < 50, `niveaux ${v}`);
});

// ---------- Second défi (14 décembre) : ce que les corrections ci-dessus laissaient passer ----------

const { newState } = require('../lib/protocol');

test('A2 accueil : un preset recapturé sous le même nom est jugé sur son nouveau volume', async () => {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'diag.js', 'view-more.js', 'view-home.js'], { extra: { Option: function (text, value) { this.text = text; this.value = value; } } });
  const App = L.run('App');
  App.status = 'connected';
  App.meta.presets = [{ id: 'p1', name: 'Film', data: { volume: 100 } }];
  App.state = Object.assign(newState(), { model: 'X', power: true, volume: 100, mute: false });
  const view = App.views.home;
  view.update(App.state);
  App.meta.presets = [{ id: 'p1', name: 'Film', data: { volume: 150 } }];   // recapturé plus fort, sans changer de nom
  view.update(App.state);
  L.find(view.el, (d) => d.tag === 'button' && d.a.class === 'chip' && d.p.textContent === 'Film').fire('click');
  await tick();
  assert.equal(L.dlg.open, true, 'hausse de 25 dB : confirmation demandée');
  assert.equal(L.calls.filter((c) => /\/apply$/.test(c.path)).length, 0, 'rien n\'est appliqué avant l\'accord');
});

test('A5 balance dirigée : une enceinte active qu\'elle n\'a pas déplacée garde un réglage fait entre-temps', async () => {
  const { L, App, view } = speakers([50, 50, 50, 50, 50, 50]);
  // FL, C, FR et SL jouent (SR muette) : point d'écoute dans le coin avant gauche, le centre se trouve à la distance
  // moyenne et ne reçoit aucun décalage
  App.state.audio.output = [1, 1, 1, 1, 0, 1];
  view.update(App.state);
  const toggle = L.find(view.el, (d) => d.tag === 'input' && d.a.type === 'checkbox');
  const svg = L.find(view.el, (d) => d.tag === 'svg');
  const puck = L.find(view.el, (d) => d.tag === 'g' && d.a.class === 'puck');
  toggle.checked = true; toggle.fire('change');
  puck.fire('pointerdown', { pointerId: 1 }); svg.fire('pointermove', { clientX: 0, clientY: 0 }); svg.fire('pointerup');
  await tick(200);
  const balanced = lastLevels(L);
  assert.ok(balanced[0] > 50, 'FL monte');
  assert.equal(balanced[1], 50, 'le centre n\'est pas déplacé par la balance');
  // Centre réglé à +3 dB par ailleurs (curseur, façade de l'ampli)
  App.state.levels = [balanced[0], 56, ...balanced.slice(2)];
  view.update(App.state);
  toggle.checked = false; toggle.fire('change');
  await tick(50);
  assert.deepEqual(lastLevels(L), [50, 56, 50, 50, 50, 50], 'canaux déplacés rétablis, centre gardé');
});

test('A7 molette : un défilement horizontal (deltaY nul) ne baisse pas le volume', async () => {
  const d = dial(100);
  d.svg.fire('pointerenter'); d.wait(600);
  for (let i = 0; i < 5; i++) { d.svg.fire('wheel', { deltaY: 0, deltaX: 40 }); d.wait(20); }
  await tick(200);
  assert.equal(d.last(), undefined, 'rien n\'est envoyé');
});

function xCurve(extra = {}) {
  const L = load(['core.js', 'curves.js'], { extra });
  L.run(`App.status = 'connected'; App.meta.params = { SST: { type: 'range', label: 'X-Curve', min: -3, max: 0, step: 0.5, codeStep: -0.5, unit: 'dB' } };
    App.state = { model: 'X', params: { SST: 0 }, eq: null, tone: false };`);
  const App = L.run('App'), card = L.run('CurvesCard()');
  card.update(App.state);
  L.find(card.el, (d) => d.tag === 'button' && d.a['data-l'] === 'x').fire('click');
  const cv = L.find(card.el, (d) => d.tag === 'canvas');
  const info = L.find(card.el, (d) => d.tag === 'div' && /^Courbe X/.test(d.p.textContent || ''));
  return { L, App, card, cv, info, sets: () => L.calls.filter((c) => c.path === '/api/set') };
}

test('A15 courbe X : ampli muet après « Confirmer », le refus est signalé et sa valeur est remontrée', async () => {
  const { L, App, cv, info } = xCurve();
  cv.fire('pointerdown', { clientX: 112, clientY: 107, pointerId: 1 });
  cv.fire('pointermove', { clientX: 508, clientY: 170 });
  cv.fire('pointerup');
  await tick();
  L.dlgFind('Confirmer').fire('click');
  await tick();
  assert.equal(App.state.params.SST, 0, 'l\'état reste celui que l\'ampli a dit : c\'est lui qui montre si le réglage est passé');
  assert.match(info._.p.textContent, /Courbe X : -\d/, 'la valeur choisie reste affichée en attendant');
  await tick(2200);
  assert.match(L.mem['pr:journal'] || '', /X-Curve » refusé par l'ampli/, 'refus consigné au journal');
  assert.match(info._.p.textContent, /Courbe X : 0\.0 dB/, 'la valeur de l\'ampli est remontrée');
});

test('A15 courbe X : un geste annulé par le système ne demande rien et n\'envoie rien', async () => {
  const { L, cv, info, sets } = xCurve();
  cv.fire('pointerdown', { clientX: 112, clientY: 107, pointerId: 1 });
  cv.fire('pointermove', { clientX: 508, clientY: 170 });
  cv.fire('pointercancel');
  await tick();
  assert.equal(L.dlg.open, false, 'pas de confirmation');
  assert.equal(sets().length, 0);
  assert.match(info._.p.textContent, /Courbe X : 0\.0 dB/, 'la valeur de l\'ampli est remontrée');
});

test('A15 courbe X : relâcher sur la valeur déjà en place ne demande rien', async () => {
  const { L, cv, sets } = xCurve();
  cv.fire('pointerdown', { clientX: 112, clientY: 107, pointerId: 1 });
  cv.fire('pointermove', { clientX: 508, clientY: 107 });   // ligne 0 dB : pente inchangée
  cv.fire('pointerup');
  await tick();
  assert.equal(L.dlg.open, false, 'pas de confirmation pour un réglage qui ne change pas');
  assert.equal(sets().length, 0);
});

test('L13 courbes : le changement de thème les redessine', () => {
  const on = {}; let reads = 0;
  const { L } = xCurve({ window: { addEventListener: (t, f) => { (on[t] ||= []).push(f); }, scrollTo() {}, devicePixelRatio: 1 },
    getComputedStyle: () => { reads++; return { getPropertyValue: () => '' }; } });
  assert.ok(on.themechange?.length, 'les courbes écoutent le changement de thème');
  const before = reads;
  for (const f of on.themechange) f();
  assert.ok(reads > before, 'couleurs relues, graphe redessiné');
  // Les deux commandes de thème (en-tête et Réglages) passent par applyTheme
  let sent = null;
  const M = load(['core.js', 'emphasis.js', 'curves.js', 'diag.js', 'view-more.js'], { extra: { Option: function () {}, window: { addEventListener() {}, scrollTo() {}, devicePixelRatio: 1, dispatchEvent: (e) => { sent = e.type; } } } });
  M.run('applyTheme()');
  assert.equal(sent, 'themechange');
  assert.ok(L);
});

test('A7 molette : un pincement sur le pavé tactile (zoom, Ctrl + molette) ne touche pas au volume', async () => {
  const d = dial(100);
  d.svg.fire('pointerenter'); d.wait(600);
  for (let i = 0; i < 6; i++) { d.svg.fire('wheel', { deltaY: i % 2 ? 30 : -30, ctrlKey: true }); d.wait(20); }
  await tick(200);
  assert.equal(d.last(), undefined, 'rien n\'est envoyé');
});

test('A7 molette : sur une échelle grossière (3 dB par pas), la molette monte encore, d\'un pas par geste', async () => {
  const d = dial(40);
  d.L.run('App.meta.volumeScale = { max: 80, zero: 60, step: 3 }');
  d.svg.fire('pointerenter'); d.wait(600);
  d.wheel(10, 20, -100);
  await tick(200);
  assert.equal(d.last(), 41, 'un pas, le plus petit que l\'ampli connaisse');
});

test('A3 gain de la source : un appui sur la piste ne change rien, glisser depuis le bouton règle', async () => {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-sound.js']);
  L.run(`App.status = 'connected'; App.meta.modes = { '0001': 'STEREO' };
    App.state = { model: 'X', mode: '0001', input: '19', audio: null, params: {}, names: {}, levels: null, eq: null, tone: null, bass: null, treble: null, inputLevels: { 19: 50 } };`);
  const App = L.run('App'), view = App.views.sound;
  L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Filtrer les modes').value = '';   // champ de recherche vide, comme dans un navigateur
  view.update(App.state);
  const gain = asRange(L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === "Niveau d'entrée"));
  const writes = () => L.calls.filter((c) => c.path === '/api/cmd' && c.body.name === 'inputLevelSet');
  gain.value = 50;
  gain.fire('pointerdown', { clientX: 596 }); gain.value = 74; gain.fire('input'); gain.fire('pointerup'); gain.fire('change');   // +12 dB d'un appui
  await tick(250);
  assert.equal(writes().length, 0, 'aucune écriture');
  assert.equal(+gain.value, 50, 'curseur remis à sa place');
  gain.fire('pointerdown', { clientX: 300 }); gain.fire('pointermove', { clientX: 320 }); gain.value = 52; gain.fire('input'); gain.fire('pointerup'); gain.fire('change');
  await tick(250);
  assert.deepEqual(writes().at(-1)?.body.arg, ['19', 52], 'glisser depuis le bouton écrit');
});

// ---------- Suite du second défi : cas limites des corrections ci-dessus ----------

test('A15 courbe X : revenir à l\'ancienne valeur avant la réponse de l\'ampli est bien un changement, demandé', async () => {
  const { L, cv, sets } = xCurve();
  cv.fire('pointerdown', { clientX: 112, clientY: 107, pointerId: 1 });
  cv.fire('pointermove', { clientX: 508, clientY: 170 });
  cv.fire('pointerup');
  await tick();
  L.dlgFind('Confirmer').fire('click');
  await tick();
  assert.equal(sets().length, 1);
  // L'ampli n'a encore rien redit : le graphe montre la valeur envoyée. On la ramène sur la ligne 0 dB.
  cv.fire('pointerdown', { clientX: 508, clientY: 170, pointerId: 1 });
  cv.fire('pointermove', { clientX: 508, clientY: 107 });
  cv.fire('pointerup');
  await tick();
  assert.equal(L.dlg.open, true, 'le retour à 0 est demandé : sans lui l\'ampli garderait la valeur envoyée');
  L.dlgFind('Confirmer').fire('click');
  await tick();
  assert.deepEqual(sets().map((c) => +c.body.value).slice(-1), [0], 'le contre-ordre part');
});

test('A7 molette : au plafond, des crans sans effet n\'entament pas la hausse permise', async () => {
  const d = dial(161);                     // déjà à la limite (161)
  d.svg.fire('pointerenter'); d.wait(600);
  d.wheel(2, 20, -100);                    // deux crans vers le haut : aucune hausse possible
  d.wheel(1, 20, 100);                     // un cran vers le bas
  d.wheel(1, 20, -100);                    // et retour
  await tick(200);
  assert.equal(d.last(), 161, 'le cran de retour au plafond passe');
});

// ---------- Seconde passe (14 décembre 2026) : cadran et répétition du volume ----------

// Doigt posé sur le cadran à l'angle donné (degrés de l'écran, 135 = minimum, 45 = maximum, 90 = bas sans graduation)
const onArc = (deg, pointerId = 1) => { const a = (deg * Math.PI) / 180; return { clientX: ((100 + 78 * Math.cos(a)) / 200) * 600, clientY: ((100 + 78 * Math.sin(a)) / 200) * 270, pointerId }; };
function heldDial(volume, cap) {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'view-home.js']);
  L.run(`var sent = []; var dial = VolumeDial((v) => sent.push(v)); dial.set(${volume}, false, ${cap});`);
  const svg = L.run('dial.el'), knobAt = 135 + (volume / 185) * 270;
  return { L, svg, knobAt, sent: () => L.run('sent'), drag: (...degs) => { for (const d of degs) svg.fire('pointermove', onArc(d)); } };
}

test('cadran : glissé depuis le minimum par le bas, le volume ne saute pas à la limite de sécurité', async () => {
  const d = heldDial(4, 131);                       // −78,5 dB, limite à 131 (−15 dB)
  d.svg.fire('pointerdown', onArc(d.knobAt));
  d.drag(134, 125, 115, 105, 95, 91, 88, 80, 60);   // 90 = milieu du bas
  await tick(150);
  d.svg.fire('pointerup');
  assert.ok(Math.max(...d.sent()) <= 4, `envoyé : ${JSON.stringify(d.sent())}`);
  assert.equal(d.sent().at(-1), 0, 'le bouton reste en butée basse');
});

test('cadran : après un tour par le bas, le réglage reprend quand le doigt revient au bouton, sans saut', async () => {
  const d = heldDial(4, 131);
  d.svg.fire('pointerdown', onArc(d.knobAt));
  d.drag(120, 90, 60, 30, 0, -30);                  // par le bas jusqu'au côté fort du cadran
  await tick(150);
  assert.equal(d.sent().at(-1), 0, 'doigt côté fort, bouton toujours au minimum');
  d.drag(0, 30, 60, 90, 120, 135, 150);             // retour par le même chemin, puis 15 degrés au-dessus du minimum
  await tick(150);
  d.svg.fire('pointerup');
  assert.ok(Math.max(...d.sent()) <= 13, `envoyé : ${JSON.stringify(d.sent())}`);
  assert.ok(d.sent().at(-1) >= 8, 'le bouton suit de nouveau le doigt');
});

test('cadran : saisi par son bord, le bouton ne saute pas sous le doigt au premier tremblement', async () => {
  const d = heldDial(100, 161);
  d.svg.fire('pointerdown', onArc(d.knobAt + 14));  // 19 unités du centre du bouton : dans la zone de saisie (24)
  d.drag(d.knobAt + 14.5);                           // le doigt bouge d'un demi-degré
  await tick(150);
  d.svg.fire('pointerup');
  assert.ok(Math.max(...d.sent()) <= 101, `un demi-degré vaut 0,2 dB, envoyé : ${JSON.stringify(d.sent())}`);
});

test('cadran : le bouton suit toujours le doigt le long de la graduation', async () => {
  const d = heldDial(100, 161);
  d.svg.fire('pointerdown', onArc(d.knobAt));
  d.drag(d.knobAt + 10, d.knobAt + 20, d.knobAt + 30);
  await tick(150);
  d.svg.fire('pointerup');
  assert.equal(d.sent().at(-1), 100 + Math.round((30 / 270) * 185), '30 degrés de plus');
});

// Bouton maintenu : le faux DOM n'a pas de setInterval, on lui prête celui de Node
function heldButton() {
  const realSI = setInterval;
  const L = load(['core.js'], { extra: { setInterval: (f, ms) => { const t = realSI(f, ms); t.unref?.(); return t; }, clearInterval } });
  const btn = L.run(`var b = holdRepeat(h('button', {}), 'volumeUp'); b`);
  return { L, btn, ups: () => L.calls.filter((c) => c.path === '/api/cmd' && c.body.name === 'volumeUp').length };
}

test('« + » maintenu : deux doigts posés sur le bouton, la répétition s\'arrête quand ils se lèvent', async () => {
  const { btn, ups } = heldButton();
  btn.fire('pointerdown', { pointerId: 1, button: 0 });
  await tick(60);
  btn.fire('pointerdown', { pointerId: 2, button: 0 });
  await tick(700);
  btn.fire('pointerup', { pointerId: 1 }); btn.fire('pointerup', { pointerId: 2 });
  const atRelease = ups();
  await tick(600);
  assert.equal(ups(), atRelease, 'plus aucune commande une fois les doigts levés');
});

test('« + » maintenu : la répétition s\'arrête si le bouton n\'est plus affiché ou si l\'appli passe en arrière-plan', async () => {
  for (const gone of ['hidden', 'background']) {
    const { L, btn, ups } = heldButton();
    btn.fire('pointerdown', { pointerId: 1, button: 0 });
    await tick(700);
    assert.ok(ups() >= 2, 'la répétition a démarré');
    if (gone === 'hidden') btn.getClientRects = () => []; else L.ctx.document.hidden = true;   // sans « pointerup »
    await tick(250);
    const after = ups();
    await tick(600);
    assert.equal(ups(), after, `${gone} : plus aucune commande`);
  }
});

test('« + » maintenu : la répétition s\'arrête quand la fenêtre perd le focus', async () => {
  const { L, btn, ups } = heldButton();
  btn.fire('pointerdown', { pointerId: 1, button: 0 });
  await tick(700);
  L.fireWin('blur');
  const after = ups();
  await tick(600);
  assert.equal(ups(), after);
});

test('« + » : un appui bref envoie une seule commande, un appui tenu la répète', async () => {
  const { btn, ups } = heldButton();
  btn.fire('pointerdown', { pointerId: 1, button: 0 }); btn.fire('pointerup', { pointerId: 1 });
  await tick(700);
  assert.equal(ups(), 1);
  btn.fire('pointerdown', { pointerId: 1, button: 0 });
  await tick(900);
  btn.fire('pointerup', { pointerId: 1 });
  assert.ok(ups() >= 3, 'appui tenu : répété');
});

test('cadran : un second doigt posé ailleurs sur le cadran ne déplace pas le volume', async () => {
  const d = heldDial(100, 161);
  d.svg.fire('pointerdown', onArc(d.knobAt, 1));
  d.svg.fire('pointermove', onArc(d.knobAt + 2, 1));
  await tick(130);
  d.svg.fire('pointermove', onArc(d.knobAt - 120, 2));   // autre doigt, à l'autre bout
  await tick(130);
  d.svg.fire('pointermove', onArc(d.knobAt + 3, 1));
  await tick(150);
  d.svg.fire('pointerup', { pointerId: 1 });
  assert.ok(Math.min(...d.sent()) >= 100 && Math.max(...d.sent()) <= 103, `envoyé : ${JSON.stringify(d.sent())}`);
});

// ---------- Seconde passe : un preset qui monte le volume de la zone 2 le demande aussi ----------

function presetZ2(z2, extra = '') {
  const p = preset(null, 100);
  p.L.run(`App.state.z2 = ${JSON.stringify(z2)}; ${extra}`);
  return p;
}

test('preset : une forte hausse du volume de la zone 2 demande confirmation, avec les deux volumes', async () => {
  const p = presetZ2({ power: true, input: '04', volume: 40 });
  await p.go({ z2: { power: true, input: '04', volume: 70 } });   // zone : 81 = 0 dB, 1 dB par pas
  assert.equal(p.L.dlg.open, true, 'confirmation demandée');
  assert.equal(p.applied(), 0);
  assert.ok(p.said().includes('Le volume de la zone 2 passera de -41 dB à -11 dB (+30 dB).'), p.said());
  p.L.dlgFind('Confirmer').fire('click');
  await tick();
  assert.equal(p.applied(), 1, 'appliqué après accord');
});

test('preset : zone 2 allumée par le preset, volume de la zone inconnu, confirmation avec le volume visé', async () => {
  const p = presetZ2({ power: false, input: '04', volume: null });
  await p.go({ z2: { power: true, input: '04', volume: 70 } });
  assert.equal(p.L.dlg.open, true);
  assert.ok(p.said().includes('Le volume actuel de la zone 2 est inconnu. Le preset le réglera à -11 dB.'), p.said());
});

test('preset : le volume de zone annoncé est celui que le plafond des zones laisse passer', async () => {
  const p = presetZ2({ power: true, input: '04', volume: 40 }, 'App.meta.zoneMaxVolume = 60;');
  await p.go({ z2: { power: true, input: '04', volume: 81 } });
  assert.ok(p.said().includes('de -41 dB à -21 dB (+20 dB)'), p.said());
});

test('preset : pas de question si le preset éteint la zone 2, ni pour 10 dB ou moins', async () => {
  const off = presetZ2({ power: true, input: '04', volume: 40 });
  await off.go({ z2: { power: false, input: '04', volume: 70 } });
  assert.equal(off.L.dlg.open, false, 'zone éteinte par le preset');
  assert.equal(off.applied(), 1);
  const small = presetZ2({ power: true, input: '04', volume: 40 });
  await small.go({ z2: { power: true, input: '04', volume: 50 } });
  assert.equal(small.L.dlg.open, false, '+10 dB');
  assert.equal(small.applied(), 1);
});

test('preset : hausse dans la pièce principale et en zone 2, une seule question qui dit les deux', async () => {
  const p = presetZ2({ power: true, input: '04', volume: 40 });
  await p.go({ volume: 140, z2: { power: true, input: '04', volume: 70 } });
  assert.ok(p.said().includes('Le volume passera de -30.5 dB à -10.5 dB (+20.0 dB).'), p.said());
  assert.ok(p.said().includes('Le volume de la zone 2 passera de -41 dB à -11 dB (+30 dB).'), p.said());
  p.L.dlgFind('Confirmer').fire('click');
  await tick();
  assert.equal(p.applied(), 1);
  assert.equal(p.L.dlg.open, false, 'pas de seconde question');
});

test('preset : +10 dB juste, sur une échelle à 0,1 dB par pas, part sans question', async () => {
  const p = preset({ max: 1000, zero: 800, step: 0.1 }, 2);   // −79,8 dB
  await p.go({ volume: 102 });                                // −69,8 dB : l'écart calculé vaut 10,000000000000014
  assert.equal(p.L.dlg.open, false);
  assert.equal(p.applied(), 1);
});

// ---------- Seconde passe : le bouton Mute montre son état ----------

test('accueil : les boutons Mute (pièce principale et zone) disent s\'ils sont actifs', async () => {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'diag.js', 'view-more.js', 'view-home.js'], { extra: { Option: function (text, value) { this.text = text; this.value = value; } } });
  const App = L.run('App');
  App.status = 'connected';
  App.state = Object.assign(newState(), { model: 'X', power: true, volume: 100, mute: true });
  Object.assign(App.state.z2, { power: true, volume: 40, mute: true, input: '04' });
  const view = App.views.home;
  view.update(App.state);
  const main = L.find(view.el, (d) => d.a.id === 'homeMute'), zone = L.find(view.el, (d) => d.a['aria-label'] === 'Zone 2 : mute');
  assert.equal(main._.a['aria-pressed'], 'true', 'pièce principale en sourdine');
  assert.equal(zone._.a['aria-pressed'], 'true', 'zone 2 en sourdine');
  App.state.mute = false; App.state.z2.mute = false;
  view.update(App.state);
  assert.equal(main._.a['aria-pressed'], 'false');
  assert.equal(zone._.a['aria-pressed'], 'false');
});

test('style : un bouton « .btn » actif (Mute de l\'accueil et des zones) a la couleur des boutons actifs du bandeau', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  assert.match(css, /\.icon-btn\.on, \.btn\.on \{ background:var\(--accent\); border-color:var\(--accent\); color:#1a1000; \}/);
});

// ---------- Seconde passe : modifier un preset ne perd plus ce que l'ampli ne dit pas à cet instant ----------

const presetRow = (L, label) => L.dlg.kids.flatMap((k) => L.all(k)).find((e) => e._.tag === 'label' && L.all(e).some((x) => x._.tag === 'span' && (x._.kids[0]?.data ?? x._.kids[0]) === label));
const rowText = (L, row) => L.all(row).map((e) => e._.p.textContent).filter(Boolean).join(' ');

test('presets : modifier garde, case cochée, la station radio que l\'ampli ne dit pas pour l\'instant', async () => {
  const L = presetEdit({ id: 'p1', name: 'Radio', data: { input: '02', tunerPreset: 'A03' } });   // banc : aucune station lisible
  const row = presetRow(L, 'Station radio'), cb = L.find(row, (d) => d.tag === 'input');
  assert.equal(cb._.p.checked, true, 'cochée : elle reste dans le preset');
  assert.ok(!cb._.a.disabled && cb._.p.disabled !== true, 'et peut être décochée pour la retirer');
  assert.match(rowText(L, row), /\(valeur enregistrée gardée\)/);
  L.dlgFind('Recapturer').fire('click');
  await tick();
  assert.deepEqual(sentFields(L), ['input', 'tunerPreset']);
});

test('presets : un réglage illisible que le preset ne contient pas reste indisponible, comme pour un nouveau preset', async () => {
  for (const existing of [{ id: 'p1', name: 'Film', data: { input: '19' } }, null]) {
    const L = presetEdit(existing);
    const row = presetRow(L, 'Station radio'), cb = L.find(row, (d) => d.tag === 'input');
    assert.ok(cb._.p.checked !== true, 'non cochée');
    assert.match(rowText(L, row), /\(indisponible\)/);
  }
});

test('presets : la note sur le volume ne parle de case décochée que pour un nouveau preset', async () => {
  const said = (L) => L.dlg.kids.flatMap((k) => L.all(k)).map((e) => e._.p.textContent).filter(Boolean);
  assert.ok(said(presetEdit(null)).includes('Le volume n\'est pas coché par défaut ; il est plafonné par la limite de sécurité.'));
  const edit = said(presetEdit({ id: 'p1', name: 'Film', data: { input: '19', volume: 90 } }));
  assert.ok(!edit.some((t) => /pas coché par défaut/.test(t)), edit.join(' | '));
  assert.ok(edit.includes('Le volume est plafonné par la limite de sécurité.'));
});

// ---------- Seconde passe : la balance dirigée ne suit pas d'un ampli à l'autre ----------

test('balance dirigée : après un changement d\'ampli, l\'arrêter n\'écrit pas les niveaux de l\'ancien sur le nouveau', async () => {
  const { L, App, view } = speakers([50, 50, 50, 50, 50, 50]);
  App.host = '10.0.0.5';
  App.state.audio.output = [1, 1, 1, 1, 0, 1];
  view.update(App.state);
  const toggle = L.find(view.el, (d) => d.tag === 'input' && d.a.type === 'checkbox');
  const svg = L.find(view.el, (d) => d.tag === 'svg');
  const puck = L.find(view.el, (d) => d.tag === 'g' && d.a.class === 'puck');
  toggle.checked = true; toggle.fire('change');
  puck.fire('pointerdown', { pointerId: 1 }); svg.fire('pointermove', { clientX: 0, clientY: 0 }); svg.fire('pointerup');
  await tick(200);
  assert.ok(lastLevels(L)[0] > 50, 'la balance a monté FL sur le premier ampli');
  // Autre ampli, autre pièce : ses niveaux à lui
  App.host = '10.0.0.9';
  App.state = { ...App.state, levels: [60, 60, 60, 60, 60, 60] };
  view.update(App.state);
  assert.equal(toggle._.p.checked, false, 'la balance dirigée est arrêtée, sans rien écrire');
  const before = levelCalls(L).length;
  toggle.fire('change');   // « Off »
  puck.fire('pointerdown', { pointerId: 1 }); svg.fire('pointermove', { clientX: 300, clientY: 100 }); svg.fire('pointerup');
  await tick(200);
  assert.equal(levelCalls(L).length, before, 'aucun niveau envoyé au second ampli');
});

test('balance dirigée : sur le même ampli, l\'arrêter rétablit toujours les niveaux d\'origine', async () => {
  const { L, App, view } = speakers([50, 50, 50, 50, 50, 50]);
  App.host = '10.0.0.5';
  App.state.audio.output = [1, 1, 1, 1, 0, 1];
  view.update(App.state);
  const toggle = L.find(view.el, (d) => d.tag === 'input' && d.a.type === 'checkbox');
  const svg = L.find(view.el, (d) => d.tag === 'svg'), puck = L.find(view.el, (d) => d.tag === 'g' && d.a.class === 'puck');
  toggle.checked = true; toggle.fire('change');
  puck.fire('pointerdown', { pointerId: 1 }); svg.fire('pointermove', { clientX: 0, clientY: 0 }); svg.fire('pointerup');
  await tick(200);
  App.state = { ...App.state, levels: lastLevels(L) };
  view.update(App.state);
  toggle.checked = false; toggle.fire('change');
  await tick(50);
  assert.deepEqual(lastLevels(L), [50, 50, 50, 50, 50, 50]);
});

// ---------- Seconde passe : « Voir le contenu du rapport » montre ce qui part ----------

function reportWindow(full = true, model = 'VSX-1021') {
  const L = load(['core.js', 'diag.js']);
  const shared = [];
  L.ctx.window.PIONEER_NATIVE = { native: true, shareReport: async (o) => { shared.push(o.text); } };
  const App = L.run('App');
  App.status = 'connected'; App.host = '10.0.0.5'; App.state = Object.assign(newState(), { model, power: true, volume: 100 });
  L.run('reportDialog()');
  const els = () => L.dlg.kids.flatMap((k) => L.all(k));
  const details = els().find((e) => e._.tag === 'details'), pre = els().find((e) => e._.tag === 'pre');
  const note = els().find((e) => e._.p.textContent === "Le diagnostic complet y ajoutera les réglages relus sur l'ampli et le test de ses accès réseau.");
  const box = els().find((e) => e._.tag === 'input' && e._.a.type === 'checkbox');
  const first = [box._.p.checked, box._.a.checked].some((v) => v === true || v === '');
  if (!first) box.checked = false;   // faux DOM : une propriété jamais posée n'y vaut pas false
  if (full) { box.checked = true; box.fire('change'); }
  return { L, shared, details, pre, note, box, first };
}

test('rapport : il part tout de suite, sans relire l\'ampli ; diagnostic complet d\'office seulement si le modèle est inconnu', async () => {
  const w = reportWindow(false);
  assert.equal(w.first, false);
  w.L.dlgFind('Partager autrement').fire('click');
  for (let i = 0; i < 40 && !w.shared.length; i++) await tick(20);
  assert.equal(w.shared.length, 1);
  assert.equal(JSON.parse(w.shared[0]).probe, false);
  assert.deepEqual(w.L.calls.filter((c) => /refresh|netprobe/.test(c.path)), [], 'aucune relecture');
  assert.equal(reportWindow(false, null).first, true);
});

test('rapport : l\'aperçu dit que le diagnostic complet, coché, ajoutera la relecture des réglages', async () => {
  const w = reportWindow();
  assert.ok(w.note, 'la note existe');
  w.details.fire('toggle', { target: { open: true } });
  assert.equal(w.note._.p.hidden, false, 'diagnostic complet coché et pas encore fait : la note est affichée');
  assert.equal(JSON.parse(w.pre._.p.textContent).probe, false, 'aperçu : le rapport tel qu\'il est maintenant');
  w.box.checked = false; w.box.fire('change');
  assert.equal(w.note._.p.hidden, true, 'case décochée : rien ne sera ajouté');
});

test('rapport : une fois le rapport préparé, l\'aperçu montre exactement ce qui est parti', async () => {
  const w = reportWindow();
  w.details.fire('toggle', { target: { open: true } });
  w.L.dlgFind('Partager autrement').fire('click');
  await tick(20);
  w.L.run('App.lastSync = { total: 5, remaining: 0, at: Date.now() - 5000 };');   // la relecture complète est finie
  for (let i = 0; i < 100 && !w.shared.length; i++) await tick(50);
  assert.equal(w.shared.length, 1, 'rapport partagé');
  assert.equal(JSON.parse(w.shared[0]).probe, true, 'avec le diagnostic complet');
  assert.equal(w.pre._.p.textContent, w.shared[0], 'aperçu = rapport parti');
  assert.equal(w.note._.p.hidden, true, 'diagnostic fait : plus rien à ajouter');
});

// ---------- Seconde passe : les raccourcis se taisent derrière toute fenêtre ouverte ----------

test('clavier : pendant la détection des modes (fenêtre à part), les raccourcis ne pilotent pas l\'ampli', () => {
  const { L, volCmds } = booted();
  // La détection ouvre sa propre fenêtre <dialog>, pas la fenêtre commune « #dlg »
  const other = {}, q = L.ctx.document.querySelector;
  L.ctx.document.querySelector = (s) => (s === 'dialog[open]' ? other : q(s));
  const before = L.calls.length;
  for (const key of ['ArrowUp', 'ArrowDown', 'm', 'p']) L.fireDoc('keydown', { key, target: target('body') });
  assert.deepEqual(volCmds(), [], 'aucune commande de volume');
  assert.equal(L.calls.length, before, 'ni sourdine, ni veille');
  // Fenêtre refermée : les raccourcis reprennent
  L.ctx.document.querySelector = q;
  L.fireDoc('keydown', { key: 'ArrowUp', target: target('body') });
  assert.deepEqual(volCmds(), ['volumeUp']);
});

// ---------- Revue Codex (GPT-6.3 Astra) du 14 décembre : ce que les corrections ci-dessus laissaient passer ----------

// Doigt à un angle et à une distance du centre donnés (78 = sur la graduation)
const onDial = (deg, radius, pointerId = 1) => { const a = (deg * Math.PI) / 180; return { clientX: ((100 + radius * Math.cos(a)) / 200) * 600, clientY: ((100 + radius * Math.sin(a)) / 200) * 270, pointerId }; };

test('cadran : traverser le centre ne déplace pas le volume, le bouton reprend ensuite la rotation du doigt', async () => {
  const d = heldDial(4, 131);
  d.svg.fire('pointerdown', onArc(d.knobAt));
  for (const r of [60, 40, 20, 5, 1]) d.svg.fire('pointermove', onDial(d.knobAt, r));          // vers le centre
  for (const r of [1, 5, 20, 40, 60, 78]) d.svg.fire('pointermove', onDial(d.knobAt + 179, r));   // et de l'autre côté
  await tick(150);
  assert.ok(Math.max(...d.sent()) <= 4, `envoyé : ${JSON.stringify(d.sent())}`);
  d.svg.fire('pointermove', onDial(d.knobAt + 189, 78));   // 10 degrés de rotation, là où le doigt se trouve
  await tick(150);
  d.svg.fire('pointerup', { pointerId: 1 });
  assert.equal(d.sent().at(-1), 4 + Math.round((10 / 270) * 185), 'dix degrés de plus, pas un demi-tour');
});

test('cadran : un demi-tour fait tout près du centre, par petits pas, ne compte pas', async () => {
  const d = heldDial(4, 131);
  d.svg.fire('pointerdown', onArc(d.knobAt));
  d.svg.fire('pointermove', onDial(d.knobAt, 10));
  for (let a = 20; a <= 180; a += 20) d.svg.fire('pointermove', onDial(d.knobAt + a, 10));
  await tick(150);
  d.svg.fire('pointerup', { pointerId: 1 });
  assert.ok(Math.max(...d.sent()) <= 4, `envoyé : ${JSON.stringify(d.sent())}`);
});

test('cadran : un saut d\'un côté à l\'autre entre deux événements ne compte pas', async () => {
  const d = heldDial(4, 131);
  d.svg.fire('pointerdown', onArc(d.knobAt));
  d.svg.fire('pointermove', onDial(d.knobAt + 170, 60));
  await tick(150);
  d.svg.fire('pointerup', { pointerId: 1 });
  assert.ok(Math.max(...d.sent()) <= 4, `envoyé : ${JSON.stringify(d.sent())}`);
});

test('cadran : un second doigt posé puis levé ailleurs ne fait pas lâcher le bouton', async () => {
  const d = heldDial(100, 161);
  d.svg.fire('pointerdown', onArc(d.knobAt, 1));
  d.svg.fire('pointermove', onArc(d.knobAt + 2, 1));
  d.svg.fire('pointerdown', onArc(d.knobAt - 120, 2));
  d.svg.fire('pointerup', { pointerId: 2 });
  d.svg.fire('pointermove', onArc(d.knobAt + 10, 1));
  await tick(150);
  d.svg.fire('pointerup', { pointerId: 1 });
  assert.equal(d.sent().at(-1), 100 + Math.round((10 / 270) * 185), 'le premier doigt règle toujours');
});

test('cadran : relâchement perdu, la souris qui repasse sans bouton enfoncé ne règle plus rien', async () => {
  for (const lost of ['buttons', 'capture']) {
    const d = heldDial(100, 161);
    d.svg.fire('pointerdown', onArc(d.knobAt, 1));
    if (lost === 'capture') d.svg.fire('lostpointercapture', { pointerId: 1 });
    d.svg.fire('pointermove', { ...onArc(d.knobAt + 30, 1), pointerType: 'mouse', buttons: 0 });
    d.svg.fire('pointermove', { ...onArc(d.knobAt + 40, 1), pointerType: 'mouse', buttons: 0 });
    await tick(150);
    assert.ok(Math.max(100, ...d.sent()) <= 100, `${lost} : envoyé ${JSON.stringify(d.sent())}`);
  }
});

test('« + » maintenu : appli passée en arrière-plan puis revenue sans relâchement reçu, la répétition ne reprend pas', async () => {
  const { L, btn, ups } = heldButton();
  btn.fire('pointerdown', { pointerId: 1, button: 0 });
  await tick(100);
  L.ctx.document.hidden = true; L.fireDoc('visibilitychange');
  L.ctx.document.hidden = false; L.fireDoc('visibilitychange');
  await tick(1000);
  assert.equal(ups(), 1, 'seul le premier appui est parti');
});

test('« + » maintenu : le doigt qui glisse hors du bouton arrête la répétition', async () => {
  const { btn, ups } = heldButton();
  btn.fire('pointerdown', { pointerId: 1, button: 0, clientX: 300, clientY: 100 });
  await tick(700);
  btn.fire('pointermove', { pointerId: 1, clientX: 320, clientY: 110 });   // toujours dessus
  await tick(250);
  const on = ups();
  assert.ok(on >= 3, 'toujours répété tant que le doigt est sur le bouton');
  btn.fire('pointermove', { pointerId: 1, clientX: 700, clientY: 100 });   // sorti (le bouton du faux DOM fait 600 × 270)
  const after = ups();
  await tick(600);
  assert.equal(ups(), after, 'plus aucune commande');
});

test('preset : zone 2 crue éteinte, preset sans consigne d\'allumage, le volume de zone écrit se demande quand même', async () => {
  // Preset importé { z2: { volume } } : le moteur écrit le volume quel que soit l'état de la zone, et l'appli peut la
  // croire éteinte à tort (état repris d'une connexion précédente).
  const unknown = presetZ2({ power: false, input: '04', volume: null });
  await unknown.go({ z2: { volume: 70 } });
  assert.equal(unknown.L.dlg.open, true, 'volume de zone inconnu');
  assert.equal(unknown.applied(), 0);
  const known = presetZ2({ power: false, input: '04', volume: 40 });
  await known.go({ z2: { volume: 70 } });
  assert.ok(known.said().includes('Le volume de la zone 2 passera de -41 dB à -11 dB (+30 dB).'), known.said());
});

test('preset : deux hausses, deux paragraphes, chacun une phrase entière (traduite d\'un bloc)', async () => {
  const p = presetZ2({ power: true, input: '04', volume: 40 });
  await p.go({ volume: 140, z2: { power: true, input: '04', volume: 70 } });
  const paras = p.L.dlg.kids.filter((k) => k._?.tag === 'p' || k.tagName === 'P').map((k) => k._.p.textContent);
  assert.deepEqual(paras, ['Le volume passera de -30.5 dB à -10.5 dB (+20.0 dB).', 'Le volume de la zone 2 passera de -41 dB à -11 dB (+30 dB).']);
});

test('balance dirigée : un niveau encore en attente d\'envoi ne part pas vers l\'ampli suivant', async () => {
  const { L, App, view } = speakers([50, 50, 50, 50, 50, 50]);
  App.host = '10.0.0.5';
  App.state.audio.output = [1, 1, 1, 1, 0, 1];
  view.update(App.state);
  const toggle = L.find(view.el, (d) => d.tag === 'input' && d.a.type === 'checkbox');
  const svg = L.find(view.el, (d) => d.tag === 'svg'), puck = L.find(view.el, (d) => d.tag === 'g' && d.a.class === 'puck');
  toggle.checked = true; toggle.fire('change');
  puck.fire('pointerdown', { pointerId: 1 });
  svg.fire('pointermove', { clientX: 0, clientY: 0 });       // part tout de suite
  svg.fire('pointermove', { clientX: 20, clientY: 10 });     // retenu 140 ms
  const before = levelCalls(L).length;
  App.host = '10.0.0.9';                                      // l'appli change d'ampli avant l'envoi retenu
  App.state = { ...App.state, levels: [60, 60, 60, 60, 60, 60] };
  view.update(App.state);
  await tick(250);
  assert.equal(levelCalls(L).length, before, 'rien d\'écrit sur le second ampli');
});

test('balance dirigée : un autre modèle à la même adresse (ampli remplacé), l\'arrêter n\'écrit pas les anciens niveaux', async () => {
  const { L, App, view } = speakers([50, 50, 50, 50, 50, 50]);
  App.host = '10.0.0.5';
  App.state.model = 'VSX-921';
  App.state.audio.output = [1, 1, 1, 1, 0, 1];
  view.update(App.state);
  const toggle = L.find(view.el, (d) => d.tag === 'input' && d.a.type === 'checkbox');
  const svg = L.find(view.el, (d) => d.tag === 'svg'), puck = L.find(view.el, (d) => d.tag === 'g' && d.a.class === 'puck');
  toggle.checked = true; toggle.fire('change');
  puck.fire('pointerdown', { pointerId: 1 }); svg.fire('pointermove', { clientX: 0, clientY: 0 }); svg.fire('pointerup');
  await tick(200);
  // Coupure : le modèle n'est plus connu un instant, la balance reste en place (même ampli jusqu'à preuve du contraire)
  App.state = { ...App.state, model: null };
  view.update(App.state);
  assert.equal(toggle._.p.checked, true, 'modèle pas encore redit : la balance et son point de retour sont gardés');
  App.state = { ...App.state, model: 'VSX-1021', levels: [60, 60, 60, 60, 60, 60] };
  view.update(App.state);
  assert.equal(toggle._.p.checked, false, 'autre modèle : la balance s\'arrête');
  const before = levelCalls(L).length;
  toggle.fire('change');
  await tick(200);
  assert.equal(levelCalls(L).length, before, 'aucun niveau envoyé');
});

test('rapport : aperçu ouvert après coup, il montre le rapport parti et non un autre refait à l\'instant', async () => {
  const w = reportWindow();
  w.L.dlgFind('Partager autrement').fire('click');   // aperçu fermé pendant la préparation
  await tick(20);
  w.L.run('App.lastSync = { total: 5, remaining: 0, at: Date.now() - 5000 };');
  for (let i = 0; i < 100 && !w.shared.length; i++) await tick(50);
  assert.equal(w.shared.length, 1, 'rapport partagé');
  w.L.run('App.state = { ...App.state, params: { ...App.state.params, ATH: 2 } };');   // un réglage a changé depuis
  w.details.fire('toggle', { target: { open: true } });
  assert.equal(w.pre._.p.textContent, w.shared[0], 'aperçu = rapport parti');
  // La note modifiée, c'est le prochain rapport que l'aperçu montre
  const note = w.L.dlg.kids.flatMap((k) => w.L.all(k)).find((e) => e._.tag === 'textarea');
  note.value = 'Le volume saute.'; note.fire('input');
  const next = JSON.parse(w.pre._.p.textContent);
  assert.equal(next.note, 'Le volume saute.');
  assert.notEqual(w.pre._.p.textContent, w.shared[0], 'ce n\'est plus le rapport parti');
  assert.match(w.pre._.p.textContent, /"ATH": 2\b/, 'refait avec l\'état du moment');
});

// ---------- Défauts de volume du moteur (14 décembre) : ce que l'écran en dit ----------

test('preset : sourdine gardée par le moteur (volume resté au-dessus), le message le dit', async () => {
  const answer = async (path) => ({ ok: true, status: 200, json: async () => (/\/apply$/.test(String(path)) ? { ok: true, sent: ['079VL'], complete: true, muteKept: true } : {}) });
  const L = load(['core.js', 'diag.js', 'view-more.js'], { extra: { fetch: answer } });
  L.run(`App.status = 'connected'; App.state = { volume: 100, mute: true, names: {} }; globalThis.__toasts = []; App.toast = (t, err) => { __toasts.push([t, !!err]); };`);
  L.run(`applyPreset(${JSON.stringify({ id: 'p1', name: 'Soir', data: { volume: 79, mute: false } })})`);
  await tick();
  assert.deepEqual(JSON.parse(L.run('JSON.stringify(__toasts)')), [["« Soir » appliqué, mais le son reste coupé : le volume n'est pas descendu au niveau du preset.", true]]);
});

test('preset : sourdine gardée parce que l\'ampli n\'a pas dit son volume, le message dit cette raison-là', async () => {
  const answer = async (path) => ({ ok: true, status: 200, json: async () => (/\/apply$/.test(String(path)) ? { ok: true, sent: ['079VL'], complete: true, muteKept: true, volumeUnknown: true } : {}) });
  const L = load(['core.js', 'diag.js', 'view-more.js'], { extra: { fetch: answer } });
  L.run(`App.status = 'connected'; App.state = { volume: 100, mute: true, names: {} }; globalThis.__toasts = []; App.toast = (t, err) => { __toasts.push([t, !!err]); };`);
  L.run(`applyPreset(${JSON.stringify({ id: 'p1', name: 'Soir', data: { volume: 79, mute: false } })})`);
  await tick();
  assert.deepEqual(JSON.parse(L.run('JSON.stringify(__toasts)')), [["« Soir » appliqué, mais le son reste coupé : l'ampli n'a pas dit son volume.", true]]);
});

// Relevé par la contre-expertise de Neon : le moteur n'écrit pas un volume eISCP encore à mesurer ; l'écran annonçait
// pourtant la hausse et demandait de la confirmer
test('preset eISCP au volume encore à mesurer : aucune hausse annoncée, il est appliqué sans question', async () => {
  const p = preset(null, 40);
  p.L.run(`App.state = { ...App.state, protocol: 'eiscp' };`);
  const run = (extra) => { p.L.run(`applyPreset(${JSON.stringify({ id: 'p1', name: 'Nuit', data: { volume: 120 }, verifiedVolumes: { main: true }, ...extra })})`); return tick(); };
  await run({ pendingVolume: true });
  assert.notEqual(p.L.dlg.open, true, 'pas de confirmation');
  assert.equal(p.applied(), 1);
  await run({});
  assert.equal(p.L.dlg.open, true, 'volume mesuré : la hausse est annoncée');
});

// ---------- Revue Codex du 14 décembre 2026, suite : quatre défauts moindres ----------

// Faux flux d'événements du moteur : say(type, données) joue un événement comme le ferait le serveur local
function withEvents(files, extra = {}) {
  let es;
  function FakeES() { this.on = {}; es = this; }
  FakeES.prototype.addEventListener = function (type, f) { this.on[type] = f; };
  const L = load(files, { extra: { EventSource: FakeES, ...extra } });
  L.run('connectSSE()');
  const lists = { inputs: {}, modes: {}, modeRules: {}, params: {}, channels: [], presets: [] };   // ce que l'écran lit dans « init »
  L.say = (type, data) => es.on[type]({ data: JSON.stringify(type === 'init' ? { ...lists, ...data } : data) });
  return L;
}
const keyCmds = (L) => L.calls.filter((c) => c.path === '/api/cmd').map((c) => c.body.name);
const blank = () => ({ power: null, volume: null, mute: null, z2: { power: null, volume: null }, z3: { power: null, volume: null }, hdz: { power: null, volume: null }, names: {}, params: {}, video: {} });

test('touches de volume du téléphone : zone 2 choisie, appui pendant la première lecture de l\'ampli, la pièce principale ne bouge pas', async () => {
  const L = withEvents(['core.js']);
  L.mem['pr:volumeKeysZone'] = JSON.stringify('z2');
  L.say('init', { status: 'connecting', state: blank() });
  L.say('status', { status: 'connected', host: 'x', port: 8102 });
  L.say('sync', { remaining: 40, total: 40 });
  L.say('state', { ...blank(), power: true, volume: 91 });       // l'ampli a dit son état principal, pas encore la zone 2
  L.run("App.volumeKey('up')");
  await tick(20);
  assert.deepEqual(keyCmds(L), [], 'rien n\'est envoyé tant que la zone choisie n\'est pas annoncée');
  L.say('state', { ...blank(), power: true, volume: 91, z2: { power: true, volume: 40 } });
  L.run("App.volumeKey('up')");
  await tick(20);
  assert.deepEqual(keyCmds(L), ['z2VolUp'], 'zone annoncée : la touche la pilote');
});

test('touches de volume du téléphone : zone choisie que cet ampli n\'a pas, retour à la pièce principale une fois la lecture finie', async () => {
  const L = withEvents(['core.js']);
  L.mem['pr:volumeKeysZone'] = JSON.stringify('z2');
  L.say('init', { status: 'connecting', state: blank() });
  L.say('status', { status: 'connected', host: 'x', port: 8102 });
  L.say('state', { ...blank(), power: true, volume: 91 });
  L.run("App.volumeKey('up')");
  await tick(20);
  assert.deepEqual(keyCmds(L), [], 'liaison tout juste établie : la lecture commence, on attend');
  L.say('sync', { remaining: 0, total: 40 });
  L.run("App.volumeKey('up')");
  await tick(20);
  assert.deepEqual(keyCmds(L), ['volumeUp'], 'lecture finie sans zone 2 : pièce principale, comme avant');
});

test('touches de volume du téléphone : page ouverte sur un moteur déjà en lecture, la zone choisie attend aussi', async () => {
  const L = withEvents(['core.js']);
  L.mem['pr:volumeKeysZone'] = JSON.stringify('z2');
  L.say('init', { status: 'connected', reading: true, state: { ...blank(), power: true, volume: 91 } });
  L.run("App.volumeKey('up')");
  await tick(20);
  assert.deepEqual(keyCmds(L), []);
});

test('touches de volume du téléphone : l\'écouteur de l\'appli passe par la même règle', async () => {
  const L = withEvents(ALL, { I18N: { LANGS: {}, lang: 'fr', t: (s) => s, set() {}, init() {} }, Option: function (text, value) { this.text = text; this.value = value; } });
  L.mem['pr:volumeKeysZone'] = JSON.stringify('z2');
  L.say('init', { status: 'connected', reading: true, state: { ...newState(), power: true, volume: 91 } });
  L.fireWin('pioneerVolumeKey', { dir: 'up' });
  await tick(20);
  assert.deepEqual(keyCmds(L), [], 'lecture en cours, zone 2 pas encore annoncée');
  L.say('sync', { remaining: 0, total: 40 });
  L.fireWin('pioneerVolumeKey', { dir: 'down' });
  await tick(20);
  assert.deepEqual(keyCmds(L), ['volumeDown'], 'lecture finie : cet ampli n\'a pas de zone 2');
});

// Cadran : deux mouvements à moins de 110 ms, le second attend son tour ; l'ampli cesse de dire son volume (liaison
// reprise). La consigne en attente partait quand même, alors que le geste est abandonné.
test('cadran : une consigne en attente ne part pas si l\'ampli ne dit plus son volume', async () => {
  const d = heldDial(100, 161);
  d.svg.fire('pointerdown', onArc(d.knobAt));
  d.drag(d.knobAt + 3, d.knobAt + 9);
  const before = [...d.sent()];
  d.L.run('dial.set(null, false, 161)');
  await tick(200);
  assert.deepEqual([...d.sent()], before, 'rien de plus après la perte du volume');
});

test('cadran : volume redevenu connu aussitôt, la consigne du geste abandonné ne part pas non plus', async () => {
  const d = heldDial(100, 161);
  d.svg.fire('pointerdown', onArc(d.knobAt));
  d.drag(d.knobAt + 3, d.knobAt + 9);
  const before = [...d.sent()];
  d.L.run('dial.set(null, false, 161); dial.set(60, false, 161)');
  await tick(200);
  assert.deepEqual([...d.sent()], before);
  // Le cadran reste utilisable ensuite : un nouveau geste règle depuis le volume annoncé
  const knob = 135 + (60 / 185) * 270;
  d.svg.fire('pointerdown', onArc(knob)); d.drag(knob + 3);
  await tick(200);
  d.svg.fire('pointerup', { pointerId: 1 });
  assert.ok(d.sent().at(-1) >= 60 && d.sent().at(-1) <= 63, `envoyé : ${JSON.stringify(d.sent())}`);
});

// Curseur de volume d'une zone : il gardait la valeur du récepteur précédent (ou d'avant la reconnexion) tant que le
// nouveau n'avait pas dit son volume de zone ; un petit geste envoyait alors un volume absolu proche de l'ancien.
function zoneView() {
  const L = load(['core.js', 'emphasis.js', 'curves.js', 'diag.js', 'view-more.js', 'view-home.js'], { extra: { Option: function (text, value) { this.text = text; this.value = value; } } });
  const App = L.run('App');
  App.status = 'connected';
  App.state = Object.assign(newState(), { model: 'X', power: true, volume: 100 });
  Object.assign(App.state.z2, { power: true, volume: 70, mute: false, input: '04' });
  const view = App.views.zone2;
  view.update(App.state);
  const slider = L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === 'Volume Zone 2');
  slider.min = 0; slider.max = 81;
  const thumb = () => 10 + (+slider.value / 81) * 580;   // position du bouton sur un curseur de 600 px
  const grab = () => { const x = thumb(); slider.fire('pointerdown', { clientX: x, pointerId: 1 }); slider.fire('pointermove', { clientX: x + 20, pointerId: 1 }); };
  const drag = (to) => { grab(); slider.value = to; slider.fire('input'); slider.fire('pointerup', { pointerId: 1 }); slider.fire('change'); };
  const sets = () => L.calls.filter((c) => c.path === '/api/cmd' && c.body.name === 'z2VolSet').map((c) => c.body.arg);
  const shows = (text) => L.all(view.el).some((e) => e._.p.textContent === text);
  return { L, App, view, slider, grab, drag, sets, shows, off: () => !!slider._.p.disabled };
}

test('zones : le curseur de volume règle la zone quand l\'ampli a dit son volume', async () => {
  const z = zoneView();
  assert.equal(+z.slider.value, 70);
  assert.equal(z.off(), false);
  assert.ok(z.shows('-11 dB'), 'volume de la zone affiché');
  z.drag(72);
  await tick(200);
  assert.deepEqual(z.sets(), [72]);
});

test('zones : volume de zone inconnu (autre récepteur, reconnexion), le curseur ne garde pas l\'ancien et ne règle rien', async () => {
  const z = zoneView();
  // Autre récepteur : il annonce sa zone 2 allumée, pas encore son volume
  z.App.state = Object.assign(newState(), { model: 'Y', power: true, volume: 90 });
  Object.assign(z.App.state.z2, { power: true, volume: null, mute: false, input: '04' });
  z.view.update(z.App.state);
  assert.equal(z.off(), true, 'curseur inactif tant que le volume de la zone est inconnu');
  assert.ok(!z.shows('-11 dB'), 'l\'ancien volume n\'est plus affiché');
  // Le volume arrive : le curseur reprend, à la valeur de ce récepteur
  z.App.state.z2.volume = 30;
  z.view.update(z.App.state);
  assert.equal(z.off(), false);
  assert.equal(+z.slider.value, 30);
  assert.ok(z.shows('-51 dB'));
});

test('zones : une consigne de volume en attente ne part pas si le volume de la zone devient inconnu', async () => {
  const z = zoneView();
  z.drag(72);                      // part tout de suite
  z.grab(); z.slider.value = 75; z.slider.fire('input');                      // moins de 120 ms après : en attente
  z.App.state = Object.assign(newState(), { model: 'Y', power: true, volume: 90 });
  Object.assign(z.App.state.z2, { power: true, volume: null });
  z.view.update(z.App.state);
  await tick(250);
  assert.deepEqual(z.sets(), [72], 'la consigne en attente (75) n\'est pas envoyée au nouveau récepteur');
});

test('style : un curseur inactif (volume de zone ou niveau d\'enceinte inconnu) se voit comme inactif', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'style.css'), 'utf8');
  const rule = /input\[type=range\]:disabled\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, 'règle pour le curseur inactif');
  assert.match(rule[1], /opacity:\s*\.4\b/, 'même atténuation que les boutons inactifs');
});

// ---------- Revue Copilot du 14 décembre 2026 : ce que l'écran dit de deux réponses du moteur ----------

test('« + » écarté par le moteur à un cran de la limite : l\'écran dit la limite, sans alerte', async () => {
  const answer = async (path) => ({ ok: true, status: 200, json: async () => (String(path) === '/api/cmd' ? { skipped: true, limit: true } : {}) });
  const L = load(['core.js'], { extra: { fetch: answer } });
  L.run(`App.status = 'connected'; App.state = { volume: 120, volumeStep: 1, names: {} }; App.meta = { maxVolume: 121 }; globalThis.__toasts = []; App.toast = (t, err) => { __toasts.push([t, !!err]); };`);
  L.run(`App.cmd('volumeUp')`);
  await tick();
  assert.deepEqual(JSON.parse(L.run('JSON.stringify(__toasts)')), [['Limite de sécurité atteinte', false]]);
});

test('preset remplacé par un autre pendant qu\'il attendait son volume : aucun message de sa part', async () => {
  const answer = async (path) => ({ ok: true, status: 200, json: async () => (/\/apply$/.test(String(path)) ? { ok: true, sent: ['079VL'], complete: true, replaced: true } : {}) });
  const L = load(['core.js', 'diag.js', 'view-more.js'], { extra: { fetch: answer } });
  L.run(`App.status = 'connected'; App.state = { volume: 100, mute: true, names: {} }; globalThis.__toasts = []; App.toast = (t, err) => { __toasts.push([t, !!err]); };`);
  L.run(`applyPreset(${JSON.stringify({ id: 'p1', name: 'Soir', data: { volume: 79, mute: false } })})`);
  await tick();
  assert.deepEqual(JSON.parse(L.run('JSON.stringify(__toasts)')), []);
});

// Retour du 28 décembre : « Voix plus claires » n'offrait que Off et Flat sur un VSX-921, sous un texte parlant de Up 1 à 4
test('options absentes connues d\'avance : VSX-921 sans « Up 1 à 4 », dès la première connexion ; les autres modèles gardent tout', () => {
  const L = load(['core.js']), App = L.run('App');
  App.state = { model: 'VSX-921/SYXCN5' };
  assert.deepEqual([...App.unsupported('ATH')], [2, 3, 4, 5]);
  assert.deepEqual([...App.unsupported('ATM')], []);
  App.state = { model: 'VSX-1021' };
  assert.deepEqual([...App.unsupported('ATH')], []);
});
