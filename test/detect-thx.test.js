'use strict';
// SC-LX87 (QMGK-7MSZ) : « Détecter les disponibles » n'essayait aucun mode THX ; refusés par l'ampli (« 0057SR » → E02),
// ils restaient proposés.
const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./_dom');
const { LISTENING_MODES, MODE_RULES } = require('../lib/protocol');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const MODES = { '0001': 'STEREO', '0005': 'A', '0010': 'STANDARD', '0056': 'THX CINEMA', '0057': 'THX SURROUND EX', '0068': 'THX CINEMA (2)', '0069': 'THX MUSIC (2)', '0200': 'ECO MODE' };
const STEREO = { input: [1, 0, 1], output: [] }, MULTI = { input: [1, 1, 1], output: [] };
// Ampli simulé : `refuse` répond E02, le reste devient le mode en cours
function screen({ audio, refuse = [], modes = MODES, stored }) {
  const asked = []; let App;
  const L = load(['core.js', 'curves.js', 'emphasis.js', 'view-more.js', 'view-sound.js'], { extra: { AboutCard() {}, Scenes: require('../public/scenes'), fetch: async (p, o) => {
    const b = JSON.parse(o?.body || '{}');
    if (b.name === 'modeSet') { asked.push(b.arg); if (refuse.includes(b.arg)) setTimeout(() => App.emit('rejected', { cmd: `${b.arg}SR`, code: 'E02', sure: true }), 5); else App.state.mode = b.arg; }
    return { ok: true, status: 200, json: async () => ({}) };
  } } });
  App = L.run('App');
  App.meta.modes = modes; App.meta.modeRules = MODE_RULES; App.status = 'connected';
  App.state = { model: 'SC-LX58', power: true, mode: '0010', input: '04', params: {}, audio, names: {}, z2: {}, z3: {}, tuner: {}, video: {} };
  if (stored) L.run(`store.set('avail', { [App.signalKey()]: ${JSON.stringify(stored)} })`);
  const el = App.views.sound.el;
  L.find(el, (d) => d.a.placeholder === 'Filtrer les modes…')._.p.value = '';
  return { L, App, asked,
    chips: () => { App.views.sound.update(App.state); return L.all(el).map((e) => String(e._.a.title || '')).filter((t) => /^SR\d{4}/.test(t)).map((t) => t.slice(2, 6)); },
    async detect() { L.find(el, (d) => d.p.textContent === 'Détecter les disponibles').fire('click'); await wait(20); L.dlgFind('Confirmer').fire('click'); await wait(1200); } };
}

test('la détection essaie aussi les modes THX, et masque ceux que l\'ampli refuse', async () => {
  const s = screen({ audio: STEREO, refuse: ['0068'] });
  await s.detect();
  assert.ok(s.asked.includes('0068') && s.asked.includes('0069'), s.asked.join(' '));
  assert.equal(s.asked.at(-1), '0010', 'mode de départ remis');
  const shown = s.chips();
  assert.ok(!shown.includes('0068'), 'refusé : masqué'); assert.ok(shown.includes('0069'), 'accepté : gardé');
});

test('un mode THX réservé à un autre type de signal n\'est pas essayé', async () => {
  const s = screen({ audio: STEREO }); await s.detect();
  assert.ok(!s.asked.includes('0056') && !s.asked.includes('0057'), s.asked.join(' '));
  const m = screen({ audio: MULTI }); await m.detect();
  assert.ok(m.asked.includes('0056') && m.asked.includes('0057') && !m.asked.includes('0068'), m.asked.join(' '));
});

test('un refus fait passer tout de suite au mode suivant', async () => {
  const refuse = ['0001', '0005', '0068', '0069'];
  const s = screen({ audio: STEREO, refuse }); await s.detect();
  for (const id of refuse) assert.ok(s.asked.includes(id), `${id} essayé en moins de 1,2 s en tout`);
});

test('résultat enregistré par une version précédente : les modes THX, jamais essayés, ne sont pas masqués', () => {
  const s = screen({ audio: STEREO, stored: ['0001', '0010'] }), shown = s.chips();
  assert.ok(shown.includes('0068') && shown.includes('0069'), shown.join(' '));
  assert.ok(!shown.includes('0005'), 'essayé et refusé : masqué comme avant');
});

test('un mode que la détection n\'essaie pas (ECO 2…) n\'est pas jugé', async () => {
  const s = screen({ audio: STEREO, modes: { ...MODES, '0213': 'ECO MODE 2' } }); await s.detect();
  assert.ok(!s.asked.includes('0213')); assert.ok(s.chips().includes('0213'));
  assert.ok(LISTENING_MODES['0057'].includes('THX'));
});
