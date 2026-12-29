'use strict';
// Barre « en ce moment » : quelles enceintes reçoivent du son et à quel niveau, et quels réglages ont un effet dans le
// mode d'écoute en cours (public/soundnow.js), plus la relecture du signal par le moteur (/api/signal).
const test = require('node:test');
const assert = require('node:assert/strict');
const { SoundNowCore: N } = require('../public/soundnow');
const { CHANNELS, LISTENING_MODES, MODE_RULES } = require('../lib/protocol');
const { rig, stop, wait, until } = require('./_rig');

const flags = (...on) => CHANNELS.map((c) => on.includes(c));
const meta = { channels: CHANNELS, modes: LISTENING_MODES };
const state = (o = {}) => ({ power: true, mute: false, volume: 101, mode: '0013', spk: 1, levels: CHANNELS.map(() => 50), audio: { signal: '04', input: flags('FL', 'FR'), output: flags('FL', 'C', 'FR', 'SL', 'SR', 'SW') }, ...o });
const of = (r, c) => r.list.find((x) => x.c === c);
const scale = { zero: 161, step: 0.5 };

test('enceintes : le niveau envoyé est le volume général plus le niveau de l\'enceinte', () => {
  const s = state(); s.levels[CHANNELS.indexOf('C')] = 62;   // centre +6 dB
  const r = N.speakers(s, meta, scale);
  assert.equal(r.send, 'on');
  assert.deepEqual([of(r, 'FL').on, of(r, 'FL').db], [true, -30]);
  assert.deepEqual([of(r, 'C').on, of(r, 'C').db], [true, -24]);
  assert.equal(of(r, 'SBL').on, false, 'enceinte que le mode ne sert pas');
  assert.equal(of(r, 'SW').on, null, 'caisson annoncé actif même sans rien recevoir : on ne l\'affirme pas');
});

test('enceintes : sourdine, veille, enceintes coupées et ampli qui n\'envoie rien sont distingués', () => {
  assert.equal(N.speakers(state({ mute: true }), meta, scale).send, 'muted');
  assert.equal(N.speakers(state({ power: false }), meta, scale).send, 'off');
  assert.equal(N.speakers(state({ spk: 0 }), meta, scale).send, 'cut');
  assert.equal(N.speakers(state({ audio: { input: flags(), output: flags() } }), meta, scale).send, 'none');
  assert.equal(N.speakers(state({ audio: null }), meta, scale).send, null);
  for (const o of [{ mute: true }, { power: false }, { spk: 0 }]) assert.ok(N.speakers(state(o), meta, scale).list.every((x) => x.on !== true), JSON.stringify(o));
});

test('source sans canal annoncé : ce n\'est pas une source muette (483 relevés le montrent)', () => {
  const r = N.speakers(state({ audio: { signal: '03', input: flags(), output: flags('FL', 'FR') } }), meta, scale);
  assert.equal(r.send, 'on');
});

test('réglages : ceux de Pro Logic II Music sont sans effet ailleurs, avec le mode qui les accepte', () => {
  for (const code of ['ATP', 'ATR', 'ATQ']) {
    assert.equal(N.effect(code, state()).state, 'blocked', code);
    for (const m of ['0014', '0019']) assert.equal(N.effect(code, state({ mode: m })).state, 'ok', `${code} ${m}`);
    assert.deepEqual(N.effect(code, state()).want.slice(0, 2), ['0019', '0014']);
  }
  assert.equal(N.effect('ATS', state({ mode: '0017' })).state, 'ok');
  assert.equal(N.effect('ATS', state()).state, 'blocked');
  assert.equal(N.effect('ATT', state({ mode: '0101' })).state, 'ok');
  assert.equal(N.effect('ATT', state({ mode: '0112' })).state, 'unknown', 'Extended Stereo : rien ne le dit, on ne grise pas');
  assert.equal(N.effect('ATU', state({ mode: '0031' })).state, 'ok');
  // Variantes THX : le réglage y agit, mais elles ne sont pas conseillées (bien des modèles n'ont pas le THX)
  for (const [code, m] of [['ATP', '0072'], ['ATS', '0073'], ['ATU', '0092']]) {
    assert.equal(N.effect(code, state({ mode: m })).state, 'ok');
    assert.ok(N.effect(code, state()).want.every((id) => +id < 51), code);
  }
});

test('réglages : Direct et Pure Direct contournent tonalité, égaliseur et traitement des voix', () => {
  for (const code of ['tone', 'eq', 'ATH']) {
    for (const m of ['0007', '0008', '5001', '5017']) assert.equal(N.effect(code, state({ mode: m })).state, 'blocked', `${code} ${m}`);
    assert.equal(N.effect(code, state()).state, 'ok');
  }
  assert.equal(N.effect('tone', state(), { held: () => true }).state, 'blocked', 'l\'ampli vient de le refuser');
});

test('réglages : LFE sans piste de basses dans la source, réglable mais sans effet pour l\'instant', () => {
  assert.equal(N.effect('ATM', state()).state, 'idle');
  assert.equal(N.effect('ATM', state({ audio: { input: flags('FL', 'C', 'FR', 'SW'), output: flags('FL', 'SW') } })).state, 'ok');
  assert.equal(N.effect('ATM', state({ audio: { input: flags(), output: flags('FL') } })).state, 'unknown');
});

test('réglages : mode inconnu, ampli en veille ou réglage sans règle connue, rien n\'est grisé', () => {
  assert.equal(N.effect('ATP', state({ mode: null })).state, 'unknown');
  assert.equal(N.effect('ATP', state({ power: false })).state, 'unknown');
  assert.equal(N.effect('MC', state()).state, 'unknown');
});

test('mode conseillé : ni absent du modèle, ni contraire au signal, ni déjà refusé', () => {
  const want = ['0019', '0014'], ids = ['0006', '0014', '0019'];
  assert.equal(N.bestMode(want, { ids }), '0019');
  assert.equal(N.bestMode(want, { ids, refused: (id) => id === '0019' }), '0014');
  assert.equal(N.bestMode(want, { ids: ['0006'] }), null);
  assert.equal(N.bestMode(want, { ids, fits: (id) => !MODE_RULES.twoCh.includes(id) }), null, 'source multicanal');
});

test('test des enceintes : les conseils dépendent de la réponse et de l\'enceinte', () => {
  assert.equal(N.advice('C', 'yes'), null);
  assert.notEqual(N.advice('SW', 'no'), N.advice('C', 'no'));
  assert.ok(N.advice('SW', 'weak') && N.advice('FL', 'weak') && N.advice('FL', 'no'));
  // Seulement les enceintes que l'ampli utilise, le caisson en dernier
  assert.deepEqual(N.testList(state(), CHANNELS), ['FL', 'C', 'FR', 'SR', 'SL', 'SW']);
  assert.deepEqual(N.testList(state({ levels: null }), CHANNELS), []);
});

test('moteur : le signal est relu à la demande, sans remplir la trace, et un changement de source se voit', async (t) => {
  let ast = null;
  const r = rig({ reply: (c, l) => (c === '?AST' && ast ? [ast] : l) }); t.after(() => stop(r));
  const log = []; r.engine.subscribe((ev, d) => { if (ev === 'log') log.push(d.text); });
  r.avr.connect('sim', 8102); await r.synced();
  await r.post('/api/signal', {}); await until(() => !r.avr.lowQueue.length); await wait(80);
  log.length = 0; const n = r.written.filter((c) => c === '?AST').length;
  assert.deepEqual((await r.post('/api/signal', {})).body.asked, true);
  await until(() => r.written.filter((c) => c === '?AST').length === n + 1); await wait(80);
  assert.deepEqual(log.filter((x) => /AST/.test(x)), [], 'réponse inchangée : rien dans la trace');
  ast = 'AST0402' + '1010000000000000' + '00000' + '101000000000000000';
  await r.post('/api/signal', {});
  await until(() => r.avr.state.audio.signal === '04');
  assert.deepEqual(r.avr.state.audio.output.slice(0, 4), [true, false, true, false]);
  assert.equal(log.filter((x) => /^AST/.test(x)).length, 1, 'le changement, lui, est gardé');
});

test('moteur : rien n\'est demandé à un ampli en veille ou à commandes réduites', async (t) => {
  const r = rig(); t.after(() => stop(r));
  assert.equal((await r.post('/api/signal', {})).body.asked, false, 'non connecté');
  r.avr.connect('sim', 8102); await r.synced();
  r.avr.state.limited = true; assert.equal((await r.post('/api/signal', {})).body.asked, false);
  r.avr.state.limited = false; r.avr.state.power = false; assert.equal((await r.post('/api/signal', {})).body.asked, false);
});

test('plan de la pièce : chaque enceinte à sa place, les rangées vides absentes', () => {
  const x = (c, on) => ({ c, on, flag: !!on, level: 0, db: -20 });
  const p = N.plan(['FL', 'C', 'FR', 'SL', 'SR'].map((c) => x(c, true)).concat(x('SW', null), x('SBL', false), x('FHL', false)));
  assert.deepEqual(p.rows.map((r) => r.map((i) => i && (i.c || i))), [['FL', 'C', 'FR'], [null, 'SW', null], ['SL', 'me', 'SR']]);
  assert.deepEqual(p.rest.map((i) => i.c), ['SBL', 'FHL'], 'muettes et peut-être absentes : dites à part');
  // Stéréo : le milieu et les surrounds restent dessinés, éteints
  const s = N.plan([x('FL', true), x('FR', true), x('C', false), x('SL', false), x('SR', false)]);
  assert.deepEqual(s.rows.map((r) => r.map((i) => i && (i.c || i))), [['FL', 'C', 'FR'], ['SL', 'me', 'SR']]);
  // Deux caissons et enceintes larges : personne n'est perdu
  const all = ['FL', 'FR', 'FWL', 'FWR', 'SW', 'SW2', 'TML', 'TMR', 'TRL', 'TRR', 'SBL', 'SB', 'SBR', 'FHL', 'FHR', 'C', 'SL', 'SR'];
  assert.deepEqual(N.plan(all.map((c) => x(c, true))).rows.flat().filter((i) => i && i !== 'me').map((i) => i.c).sort(), [...all].sort());
  for (const c of all) assert.ok(N.SPOTS[c], c);
});

test('réglages groupés : une raison et un bouton pour tous ceux qui partagent le même cas', () => {
  const g = N.groups([{ label: 'a', state: 'ok' }, { label: 'b', state: 'blocked', why: 'w', best: '0019' }, { label: 'c', state: 'blocked', why: 'w', best: '0019' },
    { label: 'd', state: 'idle', why: 'x', best: null }, { label: 'e', state: 'unknown', why: null }, { label: 'f', state: 'unknown', why: 'y' }]);
  assert.deepEqual(g.on.map((e) => e.label), ['a']);
  assert.deepEqual(g.off.map((x) => [x.why, x.best, x.items.map((e) => e.label).join()]), [['w', '0019', 'b,c'], ['x', null, 'd']]);
  assert.deepEqual(g.unknown.map((e) => e.label), ['e', 'f']);
});

test('LFE Attenuator : rien n\'est affirmé quand le mode laisse le caisson muet', () => {
  const at = (o) => ({ power: true, mode: '0007', audio: { input: Array.from({ length: 17 }, (_, i) => i === 8), output: Array.from({ length: 17 }, (_, i) => i === 8 && o) } });
  assert.equal(N.effect('ATM', at(true)).state, 'ok');
  assert.equal(N.effect('ATM', at(false)).state, 'unknown');
});
