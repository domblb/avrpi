'use strict';
// Barre « en ce moment », réglages grisés, test des enceintes et aide des sections : comportement à l'écran (faux DOM).
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, tick } = require('./_dom');
const Sections = require('../public/sections');
const { PARAMS, LISTENING_MODES, MODE_RULES, CHANNELS } = require('../lib/protocol');
const { PARAM_HELP, GLOSSARY } = require('../lib/help');

function screen(files = ['core.js', 'emphasis.js', 'soundnow.js'], state = {}) {
  const L = load(files);
  L.meta = { channels: CHANNELS, channelNames: {}, modes: LISTENING_MODES, modeRules: MODE_RULES, params: PARAMS, glossary: GLOSSARY, inputs: {} };
  L.ctx.__meta = L.meta;
  L.ctx.__state = { model: 'VSX-921', power: true, mute: false, volume: 101, mode: '0013', input: '04', spk: 1, names: {}, ssc: {}, levels: CHANNELS.map(() => 50),
    audio: { signal: '04', input: CHANNELS.map((c) => ['FL', 'FR'].includes(c)), output: CHANNELS.map((c) => ['FL', 'C', 'FR', 'SL', 'SR', 'SW'].includes(c)) }, params: {}, z2: { power: null, tone: null }, z3: { power: null }, tuner: { freq: null }, tone: null, eq: null, video: {}, ...state };
  L.run("Object.assign(App.meta, __meta); App.status = 'connected'; App.host = 'demo'; App.state = __state;");
  return { L, App: L.run('App'), s: L.ctx.__state };
}
const texts = (L, roots) => (Array.isArray(roots) ? roots : [roots]).flatMap((r) => L.all(r)).map((e) => e._.p.textContent).filter((x) => typeof x === 'string');
const soloCalls = (L) => L.calls.filter((c) => c.path === '/api/solo').map((c) => c.body);

test('réglage sans effet dans le mode en cours : grisé, avec la raison ; actif de nouveau dans le bon mode', () => {
  const { L, App, s } = screen(undefined, { params: { ATP: 3 } });
  const row = L.run("ParamRow('ATP')");
  row.update(s);
  const input = L.find(row.el, (d) => d.tag === 'input' || d.tag === 'select');
  const note = L.find(row.el, (d) => /Pro Logic II Music/.test(d.p.textContent || ''));
  assert.ok(note, 'raison affichée');
  assert.equal(App.effectOf('ATP').state, 'blocked');
  s.mode = '0014'; row.update(s);
  assert.equal(App.effectOf('ATP').state, 'ok');
  assert.notEqual(input && input.disabled, true);
});

test('mode conseillé : jamais un mode que l\'ampli vient de refuser avec cette source', () => {
  const { App } = screen(undefined, { params: { ATP: 3 } });
  App.modeIds = () => ['0013', '0014', '0019']; App.modeFitsSignal = () => true;
  const first = App.bestModeFor(['0019', '0014']);
  assert.equal(first, '0019');
  App.noteModeRefused('0019');
  assert.equal(App.bestModeFor(['0019', '0014']), '0014');
  App.noteModeRefused('0014');
  assert.equal(App.bestModeFor(['0019', '0014']), null, 'plus rien à conseiller : pas de bouton');
  App.state.audio.signal = '05'; App.state.input = '25';
  assert.equal(App.bestModeFor(['0019', '0014']), '0019', 'autre source : à nouveau possible');
});

test('fenêtre « En ce moment » : aucun « null » ni « undefined » à l\'écran', () => {
  // signalText (texte du signal reçu) vient de l'écran d'accueil
  const { L, App } = screen(['core.js', 'emphasis.js', 'soundnow.js', 'view-home.js'], { params: { ATP: 3, ATM: 0 } });
  App.showNow();
  const said = texts(L, L.dlg.kids);
  assert.ok(said.includes('En ce moment'));
  assert.ok(said.includes('Enceintes qui reçoivent du son'));
  assert.ok(!said.some((x) => /^(null|undefined)$|NaN/.test(x)), said.filter((x) => /null|undefined|NaN/.test(x)).join());
  for (const e of L.dlg.kids.flatMap((k) => L.all(k))) assert.ok(!e._.kids.includes(null) && !e._.kids.includes(undefined), 'enfant vide ajouté à l\'écran');
});

test('test des enceintes : fermer la fenêtre pendant l\'essai remet les niveaux', async () => {
  const { L, App, s } = screen();
  App.modeIds = () => ['0013']; App.levelsReady = () => true;
  App.testSpeakers();
  L.dlgFind('Commencer').fire('click');
  await tick(400);
  assert.deepEqual(soloCalls(L), [{ index: CHANNELS.indexOf('FL') }], 'une seule enceinte essayée');
  s.levels = s.levels.map((v, i) => (i === CHANNELS.indexOf('FL') ? 50 : 26));
  L.dlg.close();
  await tick(60);
  assert.deepEqual(soloCalls(L).at(-1), { restore: true });
  await tick(300);
  assert.equal(soloCalls(L).length, 2, 'rien n\'est renvoyé après la fermeture');
});

test('test des enceintes : appli masquée ou liaison perdue, l\'essai s\'arrête', async () => {
  for (const how of ['hidden', 'status']) {
    const { L, App } = screen();
    App.modeIds = () => ['0013']; App.levelsReady = () => true;
    App.testSpeakers();
    L.dlgFind('Commencer').fire('click');
    await tick(400);
    if (how === 'hidden') { L.ctx.document.hidden = true; L.fireDoc('visibilitychange'); } else App.emit('status', { status: 'connecting' });
    await tick(60);
    assert.deepEqual(soloCalls(L).at(-1), { restore: true }, how);
    assert.equal(L.dlg.open, false, how);
  }
});

test('test des enceintes : son coupé, rien n\'est envoyé', async () => {
  const { L, App } = screen(undefined, { mute: true });
  App.modeIds = () => ['0013']; App.levelsReady = () => true;
  App.testSpeakers();
  L.dlgFind('Commencer').fire('click');
  await tick(200);
  assert.deepEqual(soloCalls(L), []);
});

test('aide : seuls les réglages, les choix et les exemples de l\'ampli connecté', () => {
  const params = Object.fromEntries(Object.entries(PARAMS).map(([c, d]) => [c, { ...d, help: PARAM_HELP[c] }]));
  const help = Sections.HELP['sound:Réglages audio'], meta = { params, glossary: GLOSSARY };
  assert.deepEqual(Sections.entries(help, meta, { params: { ATA: 0 } }).map((x) => x[2]), ['ATA']);
  assert.deepEqual(Sections.examplesFor(help, { params: { ATA: 0 } }), ['Musique compressée (MP3, radio internet) : active Sound Retriever.']);
  // VSX-921 : « Dialog Enhancement » n'a que Off et Flat, l'aide ne montre pas Up 1 à Up 4 et le dit
  const c = Sections.choices(PARAMS.ATH, [2, 3, 4, 5]);
  assert.deepEqual([c.list.length, c.lost], [2, true]);
  assert.equal(Sections.choices(PARAMS.ATH).lost, false);
});

test('aide : les zones et l\'accueil ont la leur', () => {
  for (const [v, t] of [['home', 'Zone 2'], ['zone2', 'Zone 3'], ['zone2', 'HDZone'], ['home', 'Voix et basses'], ['speakers', 'Quelles enceintes jouent (A / B)'], ['speakers', 'Enceinte choisie'], ['video', 'Signal vidéo'], ['install', 'Entrées']]) {
    assert.ok(Sections.helpFor(v, t)?.intro, `${v}:${t}`);
  }
});

test('fenêtre « En ce moment » : une raison n\'est écrite qu\'une fois, avec un seul bouton', () => {
  const { L, App, s } = screen(['core.js', 'emphasis.js', 'soundnow.js', 'view-home.js'], { params: { ATP: 3, ATR: 0, ATQ: 0 } });
  App.showNow();
  assert.equal(texts(L, L.dlg.kids).filter((x) => /Pro Logic II Music/.test(x)).length, 1);
  assert.equal(L.dlg.dataset.look, 'now');
  // Le volume change : le rond de l'enceinte est mis à jour, pas redessiné
  const cell = () => L.find(L.dlg.kids, (d) => /now-cell/.test(d.a.class || ''));
  const before = cell(); s.volume -= 20; App.emit('render', s);
  assert.equal(cell(), before);
  assert.ok(texts(L, before).includes('-40.0 dB'), texts(L, before).join());
});
