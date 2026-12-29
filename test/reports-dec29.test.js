'use strict';
// Rapports du 29 décembre 2026.
// SC-91 (ST6K-FCQ6) : ambiance « Dialogues clairs », « 4ATH » refusé (E02) vingt-cinq fois ; « Musique » choisie pendant les
// relances n'envoyait pas « 0ATH » (déjà sur Off), et l'ancienne consigne repartait après elle.
// « Up 1 à 4 » de Dialog Enhancement, tous rapports confondus : acceptés seulement quand plus de cinq enceintes jouent
// (VSX-80, VSX-1028, VSX-921), refusés ou ramenés à Flat sinon (SC-91, SC-LX88, VSX-830, VSX-922, VSX-923).
const test = require('node:test');
const assert = require('node:assert/strict');
const { CHANNELS } = require('../lib/protocol');
const { load } = require('./_dom');

const flags = (...on) => CHANNELS.map((c) => on.includes(c));
const FIVE = ['FL', 'C', 'FR', 'SL', 'SR', 'SW'], UP = [2, 3, 4, 5];
const PARAMS = { ATH: { label: 'Dialog Enhancement', type: 'enum', options: { 0: 'Off', 1: 'Flat', 2: 'Up 1', 3: 'Up 2', 4: 'Up 3', 5: 'Up 4' } }, ATL: { label: 'DRC', type: 'enum', options: { 0: 'Off', 1: 'Auto', 2: 'Mid', 3: 'Max' } } };
function screen(files = ['core.js'], opts = {}) {
  const L = load(files, opts), App = L.run('App');
  App.meta.channels = CHANNELS; App.meta.params = PARAMS;
  const play = (model, ...on) => { App.state = { model, mode: '0006', params: { ATH: 0, ATL: 0 }, names: {}, audio: { output: flags(...on) } }; };
  return { L, App, play, up: () => [...App.unsupported('ATH')] };
}

test('Up 1 à 4 : proposés avec plus de cinq enceintes, pas en stéréo ni en 5.1, quel que soit le modèle', () => {
  const { play, up } = screen();
  for (const model of ['VSX-921', 'SC-91']) {
    play(model, 'FL', 'FR'); assert.deepEqual(up(), UP);
    play(model, ...FIVE); assert.deepEqual(up(), UP);
    play(model, ...FIVE, 'SBL', 'SBR'); assert.deepEqual(up(), []);
    play(model, ...FIVE, 'FHL', 'FHR'); assert.deepEqual(up(), []);
  }
});

test('Up 1 à 4 : ampli qui ne dit pas ses enceintes, rien n\'est masqué ; musique en pause, la dernière réponse vaut', () => {
  const { play, up } = screen();
  play('SC-91'); assert.deepEqual(up(), []);
  play('SC-91', ...FIVE); assert.deepEqual(up(), UP);
  play('SC-91'); assert.deepEqual(up(), UP, 'pas de choix qui apparaît et disparaît à chaque pause');
  play('VSX-80'); assert.deepEqual(up(), [], 'un autre ampli ne reprend pas la réponse du premier');
});

test('Up 1 à 4 masqués pour toujours par une version précédente : rendus à l\'ampli qui les accepte', () => {
  const { L, play, up } = screen();
  L.mem['pr:unsup:VSX-921'] = '{"ATH":[2,3,4,5]}';
  play('VSX-921', ...FIVE, 'SBL', 'SBR');
  assert.deepEqual(up(), []);
});

test('Up refusé malgré tout (E02) : masqué dans ce mode seulement', () => {
  const on = {}, { L, App, play, up } = screen(['core.js'], { extra: { EventSource: function () { this.addEventListener = (e, f) => { on[e] = f; }; } } });
  L.run('connectSSE()'); App.render = () => {};
  play('SC-91', ...FIVE, 'SBL', 'SBR');
  on.rejected({ data: JSON.stringify({ cmd: '4ATH', code: 'E02' }) });
  assert.deepEqual(up(), UP);
  App.state.mode = '0010';
  assert.deepEqual(up(), []);
  assert.equal(L.mem['pr:unsup:SC-91'], undefined);
});

test('ambiance choisie pendant les relances de la précédente : « Off » part, l\'ancienne consigne ne revient pas', async () => {
  const { L, App, play } = screen(['core.js', 'view-more.js'], { extra: { AboutCard() {}, Scenes: require('../public/scenes') } });
  const sent = () => L.calls.filter((c) => c.path === '/api/set').map((c) => `${c.body.value}${c.body.code}`);
  play('SC-91', ...FIVE, 'SBL', 'SBR');
  await L.run("applyScene(Scenes.SCENES.find((s) => s.id === 'voice'))");
  assert.deepEqual(sent(), ['4ATH', '2ATL']);
  // L'ampli n'a accepté que la dynamique ; « 4ATH » attend sa relance
  App.state.params.ATL = 2;
  await L.run("applyScene(Scenes.SCENES.find((s) => s.id === 'music'))");
  assert.deepEqual(sent().slice(2).sort(), ['0ATH', '0ATL']);
  App.state.params.ATL = 0;
  await L.run("applyScene(Scenes.SCENES.find((s) => s.id === 'music'))");
  assert.equal(sent().length, 4, 'déjà en place : rien de plus');
});

test('« Dialogues clairs » en 5.1 : Flat, que l\'ampli accepte', async () => {
  const { L, play } = screen(['core.js', 'view-more.js'], { extra: { AboutCard() {}, Scenes: require('../public/scenes') } });
  play('SC-91', ...FIVE);
  await L.run("applyScene(Scenes.SCENES.find((s) => s.id === 'voice'))");
  assert.deepEqual(L.calls.filter((c) => c.path === '/api/set').map((c) => `${c.body.value}${c.body.code}`), ['1ATH', '2ATL']);
});

// Liste officielle Pioneer (2010) : AUDIO PARAMETER = « APA ». « ATA » seul était refusé E04 par tous les modèles (21 rapports).
test('touche « Paramètres audio » de la télécommande : « APA », sans gêner Sound Retriever', () => {
  const { CMD, PARAMS } = require('../lib/protocol');
  assert.equal(CMD.keyAudioParam, 'APA');
  assert.equal(PARAMS.ATA.label, 'Sound Retriever');
});

// VSX-921 (07SSF, deux essais) et VSX-1128 (12SSF) : choix proposé par l'appli, refusé E06 par l'ampli
test('configuration des enceintes refusée par le modèle : retirée de sa liste ; refus douteux ou en veille, rien', () => {
  const on = {}, { L, App } = screen(['core.js'], { extra: { EventSource: function () { this.addEventListener = (e, f) => { on[e] = f; }; } } });
  L.run('connectSSE()'); App.render = () => {};
  App.meta.params = { SSF: { label: 'Configuration des enceintes', type: 'enum', options: { 0: 'Normal', 7: '5.2ch' } } };
  const refuse = (r, power = true) => { App.state = { model: 'VSX-921', power, params: { SSF: 0 }, names: {} }; on.rejected({ data: JSON.stringify(r) }); return [...App.unsupported('SSF')]; };
  assert.deepEqual(refuse({ cmd: '07SSF', code: 'E06' }), []);
  assert.deepEqual(refuse({ cmd: '07SSF', code: 'E06', sure: true }, false), []);
  assert.deepEqual(refuse({ cmd: '07SSF', code: 'E02', sure: true }), []);
  assert.deepEqual(refuse({ cmd: '07SSF', code: 'E06', sure: true }), [7]);
});
