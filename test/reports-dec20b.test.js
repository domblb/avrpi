'use strict';
// Rapports du 20 décembre 2026, après-midi (appli 1.5.5).
// VSX-830 et SC-LX59 : l'ampli nomme l'entrée Qobuz (« ?RGB62 » → « Qobuz ») mais refuse « 62FN » (E03). Ce n'est pas
// une entrée absente du modèle : le titre le dit sans l'affirmer, l'entrée est masquée comme les autres.
// VSX-1123 : la HDZone refuse les sources réseau et Bluetooth (« 33ZEA », « 44ZEA », « 45ZEA », « 53ZEA » → E06) que la
// liste lui proposait : chaque refus sûr retire la source de la liste de cette zone, pour ce modèle.
// VSX-930 : « la connexion Bluetooth entre l'ampli et le téléphone est coupée pendant les essais » : quitter l'entrée
// Bluetooth (essai Entrée, Radio, Veille) déconnecte le téléphone. L'essai le dit avant de commencer.
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, tick } = require('./_dom');
const Guided = require('../public/guided');

function screen(model = 'VSX-830') {
  const handlers = {};
  function EventSource() { this.addEventListener = (type, f) => { handlers[type] = f; }; }
  const L = load(['core.js', 'view-home.js'], { extra: { EventSource, Option: function (text, value) { this.text = text; this.value = value; } } });
  const toasts = [];
  L.run(`App.status = 'connected'; App.meta.inputs = { '01': 'CD', '04': 'DVD', '25': 'BD', '33': 'BT AUDIO', '53': 'SPOTIFY', '62': 'Qobuz' };
    App.meta.mediaSources = { 33: 'BT', 53: 'NW', 62: 'NW' };
    App.state = { model: '${model}', input: '04', params: {}, names: { '01': 'CD', '04': 'DVD', '25': 'BD', '33': 'BT AUDIO', '53': 'SPOTIFY', '62': 'Qobuz' },
      hdz: { power: true, volume: 40, mute: false, input: '25' } };`);
  L.ctx.__toast = (m, err) => toasts.push([m, !!err]);
  L.run('App.toast = __toast; App.render = () => {}; connectSSE();');
  const fire = (r) => handlers.rejected({ data: JSON.stringify(r) });
  return { L, App: L.run('App'), fire, toasts };
}

test('Qobuz nommé par l\'ampli mais refusé (62FN → E03) : masqué, sans dire que l\'entrée n\'existe pas', async () => {
  const { App, fire, toasts } = screen();
  fire({ cmd: '62FN', code: 'E03', sure: true });
  await tick(20);
  assert.ok(!App.inputIds().includes('62'));
  assert.equal(App.journal.list()[0].title, "Le récepteur refuse l'entrée « Qobuz »");
  assert.equal(toasts[0][0], "Le récepteur refuse l'entrée « Qobuz »");
});

test('entrée de zone refusée (53ZEA → E06) : retirée de la liste de cette zone pour ce modèle', async () => {
  const { L, App, fire } = screen('VSX-1123');
  const ids = () => L.run("zoneInputs('hdz')");
  assert.ok(ids().includes('53'));
  fire({ cmd: '53ZEA', code: 'E06', sure: true });
  fire({ cmd: '33ZEA', code: 'E06', sure: true });
  await tick(20);
  assert.deepEqual([...ids()], ['04', '25']);
  assert.equal(App.journal.list()[1].title, '« SPOTIFY » n\'est pas disponible pour HDZone');
  // Les autres zones et l'entrée principale gardent la source
  assert.ok(App.inputIds().includes('53'));
  assert.ok(L.run("zoneInputs('z2')").includes('53'));
  // Pour ce modèle seulement
  App.state.model = 'VSX-923';
  assert.ok(ids().includes('53'));
});

test('entrée de zone indisponible pour l\'instant (41ZS → E02) ou refus incertain : gardée', async () => {
  const { L, fire } = screen('VSX-1123');
  fire({ cmd: '53ZEA', code: 'E06' });
  fire({ cmd: '53ZS', code: 'E02', sure: true });
  await tick(20);
  assert.ok(L.run("zoneInputs('hdz')").includes('53'));
  assert.ok(L.run("zoneInputs('z2')").includes('53'));
});

function io(input) {
  const s = { power: true, input, mute: false, volume: 80, mode: '0001', tuner: { freq: 8750, preset: 'A1' } };
  return { state: () => s, inputs: () => ['01', '02', '04', '33'], inputName: (id) => id, connected: () => true, cmd: async () => true, speed: 0.01 };
}

test('découverte sur l\'entrée Bluetooth : les essais qui la quittent préviennent que le téléphone sera déconnecté', () => {
  const steps = Guided.plan(io('33'));
  const warned = steps.filter((st) => st.warning).map((st) => st.id);
  assert.deepEqual(warned, ['input', 'radio', 'power']);
  assert.match(steps.find((st) => st.id === 'input').warning, /Bluetooth/);
  // Sur une autre entrée : rien à signaler
  assert.ok(Guided.plan(io('04')).every((st) => !st.warning));
});
