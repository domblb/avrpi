'use strict';
// Troisième contre-expertise (Neon, cœur du moteur) : niveaux du 2e caisson (SW2), apprentissage du pas de volume,
// changement de modèle à la même adresse, sourdine d'un preset, réponses refusées, avance pas à pas, refus d'un volume
// de zone, relance d'un niveau perdu. Chaque test reprend le scénario qui a montré le défaut.
// Partie 4 : découpée pour que la suite de tests aille plus vite (l'horloge simulée interdit d'y lancer les tests ensemble).
const test = require('node:test');
const assert = require('node:assert/strict');
const { rig, stop, wait, until, createDevice, createEiscpDevice } = require('./_rig');
const { simulated } = require('./_clock');
const { frame } = require('../lib/eiscp');

test('Solo interrompu par une mise en veille, ampli rallumé pendant l\'arrière-plan : niveaux relus et remis', async () => {
  for (const profile of ['fy11', 'mid']) {
    const dev = createDevice({ demo: true, profile });
    const orig = [54, 52, 54, 48, 48, 50, 50, 50, 56, 50, 50, 50, 50, 50, 50, 50, 50, ...(profile === 'fy11' ? [] : [58])];
    if (profile === 'fy11') dev.state.levels = [...orig]; else dev.state.clv = [...orig];
    const levels = () => (profile === 'fy11' ? dev.state.levels : dev.state.clv);
    const reply = (cmd, lines) => (dev.state.power === false && !/^(\?P|PO|PF|\?RGD|\?SVB|\?AP|\?BP|\?ZEP)$/.test(cmd) ? ['E02'] : lines);
    const store = { cfg: { commandDelay: 30, maxVolume: 121, host: 'x', port: 8102 }, presets: [] };
    const a = rig({ dev, store, reply, echoMs: 10 });
    a.avr.gapMs = 15; a.avr.followMs = 300;
    try {
      a.avr.connect('x', 8102); await a.synced();
      await a.post('/api/solo', { index: 1 });
      await until(() => levels()[0] === 26, 4000);
      dev.state.power = false; a.sock().emit('data', 'PWR1\r\n');
      await until(() => a.avr.state.power === false, 2000);
      a.avr.release(); dev.state.power = true; a.avr.reopen();
      await a.synced();
      await until(() => !store.cfg.soloBackup, 8000).catch(() => {});
      assert.deepEqual([levels()[0], !!store.cfg.soloBackup, a.avr.state.soloBlocked ?? null], [54, false, null], profile);
    } finally { stop(a); }
  }
});

test('Première lecture interrompue ampli en veille, ampli allumé ensuite : relue en entier, pas gardée incomplète', async () => {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  dev.state.power = false;
  const reply = (cmd, lines) => (dev.state.power === false && !/^(\?P|PO|PF|\?RGD|\?SVB)$/.test(cmd) ? ['E02'] : lines);
  const store = { cfg: { commandDelay: 30, maxVolume: 121, host: 'x', port: 8102 }, presets: [] };
  const a = rig({ dev, store, reply, echoMs: 10 });
  a.avr.gapMs = 15; a.avr.followMs = 300;
  try {
    a.avr.connect('x', 8102);
    await until(() => a.written.length >= 135, 10000);
    a.avr.release(); dev.state.power = true; a.avr.reopen();
    await a.synced(); await wait(1200);
    const s = a.avr.state;
    assert.deepEqual([s.z2.power, Object.keys(s.params).length >= 28, s.levels?.filter((x) => x != null).length], [false, true, 17]);
  } finally { stop(a); }
});
// ---------- Passe 5 (Astra 6.3) : la prudence de la passe précédente ne doit rien bloquer ----------

// Scénarios d'Astra : preset à 79 qui rend le son, plafond 121
async function pass5(tick, i) {
  const e = i === 1 ? createEiscpDevice({ nri: true, zones: { 1: { volstep: 1 } } }) : null;
  if (e) Object.assign(e.state, { MVL: 32, AMT: '01' });
  const store = { cfg: { maxVolume: 121, commandDelay: 80 }, presets: [{ id: 'p', data: { volume: 79, mute: false }, verifiedVolumes: { main: true } }] };
  let n = 0;
  const a = rig({ store, profile: i === 3 ? 'limited' : 'fy11', eiscpDev: e, echoMs: i === 2 ? 280 : 50, reply: (c, l) => (i === 2 && c === 'VU' ? l.slice(1) : l) });
  const h = a.dev.handle, cmd = (name) => a.post('/api/cmd', { name });
  if (i === 4) a.dev.state.volume = 91;
  a.dev.handle = (c) => (i === 4 && c === '?V' ? [] : ((i === 3 && c === 'VD') || (i === 4 && c === 'VU')) && ++n === 1 ? ['B00'] : h(c));
  if (e) { const mk = a.avr.createSocket; a.avr.createSocket = (...p) => { const s = mk(...p), f = s.emit.bind(s); s.emit = (v, ...b) => (v === 'data' ? setTimeout(() => f(v, ...b), 117) : f(v, ...b)); return s; }; }
  a.avr.connect('sim', e ? 60128 : 8102); await tick(45000);
  a.frames.length = a.written.length = 0;
  if (e) { const k = a.raws.at(-1), io = k.io; k.io = (s) => (s.includes('MVL29') ? frame('!1MVLN/A\x1a\r\n') : io(s)); e.handle('MVL35'); await tick(2000); }
  if (i === 2) { a.avr.release(); await tick(500); a.avr.reopen(); while (!a.written.includes('?V')) await tick(5); await tick(50); await cmd('volumeUp'); await tick(30000); }
  if (i === 3) { await cmd('muteOn'); await tick(250); await cmd('volumeDown'); await tick(1000); }
  if (i === 4) for (let j = 0; j < 13; j++) { await cmd('volumeUp'); await tick(5000); }
  if (i === 1 || i === 3) { const p = a.post('/api/presets/p/apply', {}); await tick(6000); await p; }
  const out = e ? { db: e.state.MVL - 82, muted: e.state.AMT === '01' } : { volume: a.dev.state.volume, muted: a.dev.state.mute, ups: a.written.filter((c) => c === 'VU').length };
  stop(a);
  return out;
}

test('eISCP : volume du preset refusé « N/A », volume réglé ailleurs entre-temps : la sourdine reste', async () => {
  await simulated(async (tick) => assert.deepEqual(await pass5(tick, 1), { db: -29, muted: true }));
});

test('« + » à l\'aveugle dont l\'écho est perdu au retour au premier plan : volume redemandé, pas annulé au-dessus du plafond', async () => {
  await simulated(async (tick) => assert.ok((await pass5(tick, 2)).volume <= 121));
});

test('« − » refusé « occupé » juste avant un preset qui baisse le volume : le preset va jusqu\'au bout', async () => {
  await simulated(async (tick) => assert.deepEqual(await pass5(tick, 3), { volume: 79, muted: false, ups: 0 }));
});

test('Ampli qui ne répond pas à « ?V », premier « + » refusé « occupé » : les « + » suivants passent', async () => {
  await simulated(async (tick) => { const r = await pass5(tick, 4); assert.ok(r.ups > 1 && r.volume > 91 && r.volume <= 121, JSON.stringify(r)); });
});
// ---------- Passe 5 (Neon) : mise à jour avec une lecture gardée existante ----------

test('Lecture partielle gardée ampli en veille : pas reprise, l\'ampli allumé est relu en entier', async () => {
  const state = { ...require('../lib/protocol').newState(), power: false };
  const store = { cfg: { commandDelay: 30, host: 'x', port: 8102, cache: { v: 4, host: 'x', port: 8102, eiscp: false, model: null, at: Date.now(), state, remaining: ['?ATR', '?ATS'] } }, presets: [] };
  const a = rig({ profile: 'fy11', store });
  try {
    a.avr.connect('x', 8102); await a.synced();
    await until(() => a.avr.readDone, 15000);
    const s = a.avr.state;
    assert.deepEqual([s.z2.power, Object.keys(s.params).length >= 28, s.levels?.filter((x) => x != null).length], [false, true, 17]);
  } finally { stop(a); }
});

test('Lecture gardée d\'un ampli eISCP, ampli classique à la même adresse : ni reprise, ni protocole eISCP gardé', async () => {
  const eiscpState = { ...require('../lib/protocol').newState(), model: 'VSX-LX303', power: true, protocol: 'eiscp' };
  // Sans port (format d'avant) : refusée pour une liaison classique
  const legacy = { cfg: { commandDelay: 30, host: 'x', port: 8102, cache: { v: 4, host: 'x', model: 'VSX-LX303', at: Date.now(), state: eiscpState } }, presets: [] };
  const a = rig({ profile: 'fy11', store: legacy });
  try { assert.equal(a.avr.cacheFor('x', 8102, null), null); } finally { stop(a); }
  // Reprise malgré tout (port noté classique) : le modèle redit change, le protocole eISCP n'est pas gardé
  const kept = { cfg: { commandDelay: 30, host: 'x', port: 8102, cache: { v: 4, host: 'x', port: 8102, eiscp: false, model: 'VSX-LX303', at: Date.now(), state: eiscpState } }, presets: [] };
  const b = rig({ profile: 'fy11', store: kept });
  try {
    b.avr.connect('x', 8102); await b.synced();
    await until(() => b.avr.state.model && b.avr.state.model !== 'VSX-LX303', 5000);
    await until(() => b.avr.readDone, 15000);
    assert.equal(b.avr.state.protocol ?? null, null);
    assert.equal(b.store.cfg.cache.eiscp, false);
  } finally { stop(b); }
});
