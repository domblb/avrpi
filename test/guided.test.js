'use strict';
// Découverte guidée : chaque essai remet l'ampli dans son état de départ, et le volume ne dépasse jamais le niveau de départ.
const test = require('./_together');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { createEngine } = require('../lib/engine');
const Guided = require('../public/guided');
const Diag = require('../public/journal');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };

// Ampli simulé + moteur ; `io` est ce que l'interface fournit aux essais, en accéléré
function make(profile, intercept = () => null) {
  const dev = createDevice({ demo: true, profile });
  const written = [], volumes = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      const lines = intercept(cmd, dev) || dev.handle(cmd);
      volumes.push(dev.state.volume);
      setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 5);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5;
  let config = {};
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  const io = {
    speed: 0.1,
    cmd: async (name, arg) => (await engine.handle('POST', '/api/cmd', { name, arg })).status === 200,
    state: () => avr.state,
    inputs: () => { const n = Object.keys(avr.state.names || {}).filter((k) => avr.state.names[k]); return n.length ? n.sort() : avr.state.inputsPresent || []; },
    inputName: (id) => `entrée ${id}`,
    connected: () => avr.status === 'connected',
  };
  return { avr, dev, written, volumes, io };
}
const synced = (avr) => until(() => avr.status === 'connected' && avr.state.model && !avr.lowQueue.length && !avr.timer, 30000);
const snapshot = (s) => ({ power: s.power, volume: s.volume, mute: s.mute, input: s.input, mode: s.mode, zone2: s.z2.power });

test('ampli complet : tous les essais, confirmés par l\'ampli, et tout est remis en place', async () => {
  const { avr, io, volumes, written } = make('fy11');
  avr.connect('x', 8102); await synced(avr);
  const before = snapshot(avr.state), startVolume = avr.state.volume;
  const steps = Guided.plan(io);
  assert.deepEqual(steps.map((s) => s.id), ['mute', 'volume', 'input', 'modes', 'radio', 'zone2', 'power']);
  assert.equal(steps.at(-1).optional, true, 'l\'extinction est le dernier essai, facultatif');
  assert.match(steps.find((s) => s.id === 'input').question, /entrée entrée \d\d/);
  volumes.length = 0; written.length = 0;
  for (const st of steps) {
    const r = await Guided.run(st.id, io, st.ctx);
    assert.equal(r.echo, true, `${st.id} : changement annoncé par l'ampli`);
    assert.equal(r.restored, true, `${st.id} : état de départ retrouvé`);
    await synced(avr);
  }
  await until(() => avr.state.volume !== null, 8000);   // oublié à l'allumage, puis relu
  assert.deepEqual(snapshot(avr.state), before);
  assert.ok(Math.max(...volumes) <= startVolume, 'le volume n\'a jamais dépassé le niveau de départ');
  assert.ok(!written.some((c) => /VL$/.test(c)), 'aucune consigne de volume absolu');
  avr.disconnect();
});

test('ampli à commandes réduites : mêmes essais, sans confirmation pour les modes et la radio', async () => {
  const { avr, dev, io, volumes, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  const before = snapshot(avr.state);
  const steps = Guided.plan(io);
  assert.deepEqual(steps.map((s) => s.id), ['mute', 'volume', 'input', 'modes', 'radio', 'zone2', 'power']);
  assert.match(steps.find((s) => s.id === 'modes').about, /chaque appui passe au mode suivant/);
  volumes.length = 0; written.length = 0;
  const got = {};
  for (const st of steps) { got[st.id] = await Guided.run(st.id, io, st.ctx); await synced(avr); }
  assert.deepEqual(Object.fromEntries(Object.entries(got).map(([k, r]) => [k, r.echo])),
    { mute: true, volume: true, input: true, modes: null, radio: null, zone2: true, power: true });
  assert.equal(got.modes.restored, null, 'touche de mode cyclique : pas de retour possible');
  await until(() => avr.state.volume !== null, 8000);   // oublié à l'allumage, puis relu
  assert.deepEqual(snapshot(avr.state), before);
  assert.equal(dev.state.volume, 91, 'trois pas de 1 dB vers le bas, trois vers le haut');
  assert.ok(Math.max(...volumes) <= 91);
  assert.ok(written.includes('0010SR') && written.includes('TPI') && written.includes('TPD'));
  avr.disconnect();
});

test('volume : sans baisse annoncée par l\'ampli, aucun pas vers le haut n\'est envoyé', async () => {
  // Ampli qui ignore « VD » mais obéirait à « VU » : remonter à l'aveugle ferait monter le son
  const { avr, dev, io, written } = make('limited', (c) => (c === 'VD' ? ['R'] : null));
  avr.connect('x', 8102); await synced(avr);
  written.length = 0;
  const r = await Guided.run('volume', io);
  assert.equal(r.echo, false);
  assert.deepEqual(written.filter((c) => c === 'VU'), []);
  assert.equal(dev.state.volume, 91);
  avr.disconnect();
});

test('plan : seulement les essais qui ont un sens pour l\'ampli', async () => {
  const { avr, io } = make('limited12');
  avr.connect('x', 8102); await synced(avr);
  assert.ok(!Guided.plan(io).some((s) => s.id === 'zone2'), 'VSX-827 simulé : pas de zone 2');
  avr.disconnect();
  // Entrée en cours inconnue : pas d'essai qui obligerait à y revenir ; ampli en veille : pas d'essai d'extinction
  const blind = { state: () => ({ limited: true, input: null, mute: false, power: false, z2: {} }), inputs: () => ['01', '02'], inputName: (id) => id };
  assert.deepEqual(Guided.plan(blind).map((s) => s.id), ['mute', 'volume', 'modes']);
  // AirPlay et DMR ne se sélectionnent pas : jamais choisis comme entrée d'essai
  const net = { state: () => ({ input: '01', z2: {} }), inputs: () => ['01', '46', '47', '38'], inputName: (id) => id };
  assert.equal(Guided.plan(net).find((s) => s.id === 'input').ctx.target, '38');
});

test('modèles confirmés : liste intégrée, complétée par celle du site', () => {
  assert.equal(Guided.isConfirmed('VSX-1021'), true);
  assert.equal(Guided.isConfirmed('vsx-921'), true);
  assert.equal(Guided.isConfirmed('VSX-1021-K'), true);
  assert.equal(Guided.isConfirmed('VSX-828'), false);
  assert.equal(Guided.isConfirmed('VSX-828', ['VSX-828']), true);
  assert.equal(Guided.isConfirmed('VSX-828', 'pas une liste'), false);
  assert.equal(Guided.isConfirmed(''), false);
  assert.equal(Guided.isConfirmed(null, ['']), false);
  // La liste servie par le site (lue au lancement) reprend au moins celle de l'appli
  const served = require('../site/api/_links.json').confirmed;
  assert.ok(Array.isArray(served) && Guided.CONFIRMED.every((m) => served.includes(m)));
});

test('résultat : échanges relevés, lecture automatique en clair, section « guided » du rapport', () => {
  const lines = [{ t: 5, dir: 'tx', text: '?P' }, { t: 10, dir: 'tx', text: 'MO' }, { t: 12, dir: 'rx', text: 'MUT0' }, { t: 14, dir: 'info', text: 'x' }, { t: 20, dir: 'tx', text: 'MF' }, { t: 22, dir: 'rx', text: 'MUT1' }, { t: 23, dir: 'rx', text: 'MUT1' }];
  assert.deepEqual(Guided.exchange(lines, 10), { sent: ['MO', 'MF'], answers: ['MUT0', 'MUT1'] });
  const auto = Guided.autoVerdict({ limited: true, display: '', names: {}, inputsPresent: ['01', '02', '04'] }, { zone2: true, tuner: false, limited: true }, { queries: { sent: 340, answered: 9 } });
  assert.deepEqual(auto, { asked: 340, answered: 9, limited: true, display: false, inputs: 3, features: ['Zone 2'] });
  const steps = [
    { id: 'mute', verdict: 'yes', echo: true, restored: true, sent: ['MO', 'MF'], answers: ['MUT0', 'MUT1'] },
    { id: 'modes', verdict: 'no', echo: null, restored: null, sent: ['0010SR'], answers: ['R'] },
    { id: 'radio', verdict: 'unknown' }, { id: 'power', verdict: 'skipped' },
  ];
  const res = Guided.result(steps);
  assert.deepEqual([res.yes, res.no, res.unknown, res.skipped], [1, 1, 1, 1]);
  assert.deepEqual(res.steps[1], { id: 'modes', verdict: 'no', echo: null, restored: null, lost: false, sent: ['0010SR'], answers: ['R'] });
  assert.deepEqual(Guided.verdicts(steps), { mute: 'yes', modes: 'no', radio: 'unknown' });
  // Dans le rapport, et dans la ligne que l'auteur voit sur le site
  const report = Diag.buildReport({ app: { version: '1.5.1' }, state: { model: 'VSX-828', limited: true, inputsPresent: ['01', '02'] }, guided: res });
  assert.equal(report.guided.steps.length, 4);
  assert.deepEqual(report.inputs, ['01', '02'], 'entrées annoncées, à défaut de noms');
  assert.equal(Diag.buildReport({}).guided, null);
  const { meta } = require('../site/api/report');
  assert.deepEqual(meta(report, 'ABCD-EFGH').guided, { yes: 1, no: 1, unknown: 1 });
  assert.equal(meta(Diag.buildReport({}), 'ABCD-EFGH').guided, null);
});

// Revue du 14 décembre 2026 : l'essai de sourdine commençait par « son rétabli » quand l'ampli était déjà en sourdine,
// et le son revenait trois secondes au volume en place.
test('sourdine : ampli déjà en sourdine, l\'essai n\'envoie rien et le dit', async () => {
  const { avr, io, written } = make('fy11');
  avr.connect('x', 8102); await synced(avr);
  await io.cmd('muteOn'); await until(() => avr.state.mute === true);
  written.length = 0;
  const r = await Guided.run('mute', io);
  assert.equal(r.muted, true, 'essai non fait : l\'ampli est en sourdine');
  assert.deepEqual(written.filter((c) => c === 'MF' || c === 'MO'), [], 'aucune commande de sourdine');
  assert.equal(avr.state.mute, true, 'l\'ampli est resté en sourdine');
  avr.disconnect();
});

test('sourdine : l\'écran de l\'essai dit de remettre le son, sans poser la question', () => {
  const ui = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'guided-ui.js'), 'utf8');
  assert.match(ui, /if \(r\.muted\) return offline\(i, where, next, "L'ampli est en sourdine\. Remets le son, puis réessaie\."\);\s+if \(r\.offline \|\| Guided\.silent/);
});

// Revue Codex du 14 décembre 2026 : l'ampli cesse de dire son volume après la première baisse (liaison reprise).
// « null < départ » est vrai en JavaScript : l'essai croyait la baisse annoncée et envoyait un pas vers le haut.
test('volume : volume devenu inconnu pendant l\'essai, aucun pas vers le haut', async () => {
  const sent = [];
  let state = { volume: 110, volumeStep: 1 };
  const io = { speed: 0.02, state: () => state, connected: () => true,
    cmd: async (name) => { sent.push(name); if (name === 'volumeDown') state = { ...state, volume: null }; return true; } };
  const r = await Guided.run('volume', io);
  assert.deepEqual(sent, ['volumeDown'], 'une seule baisse, puis plus rien tant que le volume est inconnu');
  assert.equal(r.echo, false, 'aucune baisse annoncée');
  assert.equal(r.restored, false, 'niveau de départ non retrouvé : l\'écran le dit');
});

test('volume : volume inconnu au moment de remonter, la remontée s\'arrête', async () => {
  const sent = [];
  let state = { volume: 110, volumeStep: 1 };
  const io = { speed: 0.02, state: () => state, connected: () => true,
    cmd: async (name) => {
      sent.push(name);
      if (name === 'volumeDown') state = { ...state, volume: state.volume - 1 };
      else if (name === 'volumeUp') state = { ...state, volume: null };   // la liaison tombe au premier pas de retour
      return true;
    } };
  const r = await Guided.run('volume', io);
  assert.equal(sent.filter((c) => c === 'volumeUp').length, 1, 'un seul pas de retour, pas de suite à l\'aveugle');
  assert.equal(r.restored, false);
});

// Rapport du 19 décembre (VSX-2021) : ampli en « STEREO (direct) » (0009), l'essai passait sur « STEREO » (0001), même
// son et même afficheur : le testeur a répondu « non » à raison. Le mode d'essai doit se voir sur l'afficheur.
test('modes : jamais d\'un stéréo à l\'autre', async () => {
  for (const start of ['0001', '0009']) {
    const sent = [], st = { mode: start, protocol: 'pioneer' };
    const io = { speed: 0.01, state: () => st, connected: () => true,
      cmd: async (name, arg) => { sent.push([name, arg]); if (name === 'modeSet') st.mode = arg; return true; } };
    const r = await Guided.run('modes', io, {});
    const target = sent.find(([n]) => n === 'modeSet')[1];
    assert.ok(!['0001', '0009'].includes(target), `depuis ${start}, mode d'essai ${target}`);
    assert.equal(r.echo, true); assert.equal(r.restored, true); assert.equal(st.mode, start);
  }
});
