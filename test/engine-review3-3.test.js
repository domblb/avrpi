'use strict';
// Troisième contre-expertise (Neon, cœur du moteur) : niveaux du 2e caisson (SW2), apprentissage du pas de volume,
// changement de modèle à la même adresse, sourdine d'un preset, réponses refusées, avance pas à pas, refus d'un volume
// de zone, relance d'un niveau perdu. Chaque test reprend le scénario qui a montré le défaut.
// Partie 3 : découpée pour que la suite de tests aille plus vite (l'horloge simulée interdit d'y lancer les tests ensemble).
const test = require('node:test');
const assert = require('node:assert/strict');
const { rig, stop, wait, until, createEiscpDevice } = require('./_rig');
const { simulated } = require('./_clock');
const slowReplies = (s) => { const emit = s.emit.bind(s); s.emit = (ev, ...args) => (ev === 'data' ? (setTimeout(() => emit(ev, ...args), 245), true) : emit(ev, ...args)); return s; };

test('Volume HDZone refusé : la zone principale garde son réglage absolu', async () => {
  await simulated(async (tick) => {
    const a = rig({ profile: 'modern', store: { cfg: { maxVolume: 161, commandDelay: 30 } }, echoMs: 15 });
    a.dev.state.hdz.power = true;
    const h = a.dev.handle;
    a.dev.handle = (c) => (/^\d{2}HZV$/.test(c) ? ['E04'] : h(c));
    a.avr.connect('x', 8102);
    await tick(60000);
    await a.post('/api/cmd', { name: 'hdzVolSet', arg: 40 });
    await tick(1000);
    assert.equal(a.avr.isStepOnly('hdz.volume'), true, 'HDZone au pas à pas');
    a.written.length = 0;
    await a.post('/api/cmd', { name: 'volumeSet', arg: 81 });
    await tick(5000);
    assert.deepEqual(a.written.filter((c) => /^\d{3}VL$|^VD$/.test(c)), ['081VL']);
    stop(a);
  });
});

// ---------- Dernière contre-expertise (Astra 6.3) : régressions des passes précédentes ----------

// Scénarios d'Astra : départ à 119 (−21 dB en eISCP), plafond 121 (−20 dB)
async function finalCase(tick, id) {
  const e = id === 'eiscp' ? createEiscpDevice({ nri: false, zones: { 1: { volstep: 1 } } }) : null;
  const a = rig({ profile: ['R', 'blind'].includes(id) ? 'limited' : 'fy11', store: { cfg: { maxVolume: 121 } }, eiscpDev: e,
    echoMs: ['E04', 'R'].includes(id) ? 300 : 30, reply: (c, l) => (id === 'blind' ? l.filter((x) => !x.startsWith('VOL')) : l) });
  if (id === 'step') { let n = 0; const h = a.dev.handle; a.dev.handle = (c) => (c === 'VD' && ++n === 2 ? [] : h(c)); }
  else if (e) e.state.MVL = 61; else a.dev.state.volume = 119;
  a.avr.connect('sim', e ? 60128 : 8102);
  await tick({ E04: 1500, R: 1800, step: 30000 }[id] || 20000);
  if (e) { const k = a.raws.at(-1), h = k.io; k.io = (s) => { const y = h(s); return s.includes('MVL') ? '' : y; }; }
  const act = async (name, ms, arg) => { await a.post('/api/cmd', { name, arg }); await tick(ms); };
  if (id === 'step') { await act('volumeDown', 600); await act('volumeDown', 600); await act('volumeSet', 600, 120); await act('volumeUp', 600); }
  else if (id === 'blind' || e) { for (let i = 0; i < 5; i++) await act('volumeUp', 6500); }
  else { await act('volumeUp', 220); await act('volumeUp', 600); }
  const ups = (e ? a.frames : a.written).filter((c) => c === (e ? 'MVLUP' : 'VU')).length;
  const vol = e ? e.state.MVL - 82 : a.dev.state.volume;
  stop(a);
  return [ups, vol];
}

test('Ampli qui ne dit plus son volume, « + » répété toutes les 6,5 s : un seul pas à l\'aveugle (classique et eISCP)', async () => {
  for (const [id, want] of [['blind', [1, 121]], ['eiscp', [1, -20]]]) await simulated(async (tick) => assert.deepEqual(await finalCase(tick, id), want, id));
});

test('Refus d\'une question en cours de lecture arrivé après un « + » : il ne libère pas ce pas (E04, « R »)', async () => {
  for (const id of ['E04', 'R']) await simulated(async (tick) => assert.deepEqual(await finalCase(tick, id), [1, 121], id));
});

test('« − » ignoré puis consigne absolue : pas de faux pas appris, « + » refusé au plafond', async () => {
  await simulated(async (tick) => assert.deepEqual(await finalCase(tick, 'step'), [0, 120]));
});
// ---------- Dernière contre-expertise (Neon) : parcours d'utilisation ----------

// Réponses de l'ampli retardées de 245 ms à partir de maintenant (latence réelle relevée jusqu'à 300 ms)

test('Retour au premier plan, ampli monté au plafond entre-temps, « + » pendant la relecture du volume : plafond tenu', async () => {
  const a = rig({ profile: 'fy11', store: { cfg: { maxVolume: 121, commandDelay: 80, host: 'x', port: 8102 }, presets: [] }, echoMs: 15 });
  try {
    a.avr.connect('x', 8102); await a.synced();
    a.avr.release();
    a.dev.state.volume = 121;
    const create = a.avr.createSocket;
    a.avr.createSocket = (...args) => slowReplies(create(...args));
    a.avr.reopen();
    await until(() => a.avr.status === 'connected' && a.avr.state.volume == null && a.written.at(-1) === '?V', 5000);
    await wait(50);
    await a.post('/api/cmd', { name: 'volumeUp' });
    await wait(1500);
    assert.ok(a.dev.state.volume <= 121, `plafond 121, volume ${a.dev.state.volume}`);
  } finally { stop(a); }
});
