'use strict';
// Troisième contre-expertise (Neon, cœur du moteur) : niveaux du 2e caisson (SW2), apprentissage du pas de volume,
// changement de modèle à la même adresse, sourdine d'un preset, réponses refusées, avance pas à pas, refus d'un volume
// de zone, relance d'un niveau perdu. Chaque test reprend le scénario qui a montré le défaut.
const test = require('node:test');
const { mock } = test;
const assert = require('node:assert/strict');
const { rig, stop, until, createDevice, createEiscpDevice } = require('./_rig');
const { frame } = require('../lib/eiscp');

// Horloge simulée : les délais de l'ampli et du moteur passent sans attendre
async function simulated(fn) {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_700_000_000_000 });
  const tick = async (ms) => { for (let i = 0; i < ms; i += 5) { mock.timers.tick(5); await 0; await 0; } };
  try { await fn(tick); } finally { mock.timers.reset(); }
}

test('Solo sur un ampli à niveaux par enceinte avec 2e caisson (SW2) : niveaux relus, sauvegarde effacée', async () => {
  for (const profile of ['mid', 'modern']) {
    const dev = createDevice({ demo: true, profile });
    const store = { cfg: { commandDelay: 30, host: 'x', port: 8102 } };
    const a = rig({ dev, store });
    a.avr.connect('x', 8102); await a.synced();
    assert.equal((await a.post('/api/solo', { index: 1 })).status, 200);
    await until(() => dev.state.clv.some((v) => v === 26), 5000);
    const t0 = Date.now();
    await a.post('/api/solo', { restore: true });
    await until(() => !store.cfg.soloBackup || a.avr.live?.soloFailed, 15000);
    assert.equal(store.cfg.soloBackup, undefined, `${profile} : sauvegarde effacée`);
    assert.ok(Date.now() - t0 < 5000, `${profile} : confirmée sans attendre l'échéance`);
    assert.ok(a.avr.live.channelAt.SW2 > 0, `${profile} : SW2 relu`);
    stop(a);
  }
});

test('Niveau du 2e caisson refusé « occupé » : relancé comme les autres enceintes', async () => {
  const dev = createDevice({ demo: true, profile: 'mid' });
  const a = rig({ dev });
  a.avr.connect('x', 8102); await a.synced();
  let refused = false;
  const h = dev.handle;
  dev.handle = (c) => (!refused && c === 'SW252CLV' ? ((refused = true), ['B00']) : h(c));
  a.written.length = 0;
  a.avr.send('SW252CLV');
  await until(() => a.written.filter((c) => c === 'SW252CLV').length === 2, 3000);
  stop(a);
});

test('Niveau d\'une enceinte perdu dans une série : l\'écho d\'une autre enceinte ne le tient pas pour arrivé', async () => {
  await simulated(async (tick) => {
    const a = rig({ profile: 'mid', store: { cfg: { commandDelay: 30, host: 'x', port: 8102 } }, echoMs: 15 });
    const h = a.dev.handle;
    a.avr.connect('x', 8102);
    await tick(60000);
    let dropped = false;
    a.dev.handle = (c) => (!dropped && c === 'L__56CLV' ? ((dropped = true), []) : h(c));
    const target = [...a.avr.state.levels]; target[0] = 56; target[1] = 54;
    await a.post('/api/levels', { values: target });
    await tick(5000);
    assert.deepEqual([a.dev.state.clv[0], a.dev.state.clv[1]], [56, 54]);
    stop(a);
  });
});

test('Pas de volume appris sur l\'écho d\'une consigne absolue suivie d\'un « − » : plafond tenu', async () => {
  await simulated(async (tick) => {
    const store = { cfg: { maxVolume: 121, commandDelay: 30 } };
    const a = rig({ profile: 'fy11', store, echoMs: 50 });
    a.dev.state.volume = 119;   // pas de 1 dB (2 unités)
    a.avr.connect('x', 8102);
    await tick(60000);
    await a.post('/api/cmd', { name: 'volumeSet', arg: 120 });
    await tick(25);
    await a.post('/api/cmd', { name: 'volumeDown' });
    await tick(30);
    await a.post('/api/cmd', { name: 'volumeSet', arg: 120 });
    await tick(300);
    assert.notEqual(a.avr.state.volumeStep, 1, 'pas de 0,5 dB jamais vu');
    await a.post('/api/cmd', { name: 'volumeUp' });
    await tick(300);
    assert.ok(a.dev.state.volume <= 121, `plafond 121, volume ${a.dev.state.volume}`);
    stop(a);
  });
});

test('Autre modèle à la même adresse au retour de l\'arrière-plan (pas de 1 dB) : plafond tenu', async () => {
  for (const action of [{ name: 'volumeUp' }, { name: 'volumeSet', arg: 121 }]) {
    await simulated(async (tick) => {
      const devA = createDevice({ demo: true, profile: 'fy11' });
      const handleA = devA.handle;
      devA.handle = (c) => (c === 'VU' || c === 'VD' ? [`VOL${String((devA.state.volume += c === 'VU' ? 1 : -1)).padStart(3, '0')}`] : handleA(c));
      const devB = createDevice({ demo: true, profile: 'limited' });
      devB.state.volume = 120;
      let active = devA;
      const a = rig({ dev: { handle: (c) => active.handle(c) }, store: { cfg: { maxVolume: 121, commandDelay: 30 } }, echoMs: 10 });
      a.avr.connect('x', 8102);
      await tick(60000);
      await a.post('/api/cmd', { name: 'volumeDown' });   // pas de 0,5 dB appris sur le premier ampli
      await tick(500);
      a.avr.release(); active = devB; a.avr.reopen();
      await tick(60000);
      await a.post('/api/cmd', action);
      await tick(500);
      assert.ok(devB.state.volume <= 121, `${action.name} : plafond 121, volume ${devB.state.volume}`);
      stop(a);
    });
  }
});

test('Preset qui rend le son, volume monté pendant son application : la sourdine reste', async () => {
  await simulated(async (tick) => {
    const store = { cfg: { maxVolume: 161, commandDelay: 80 }, presets: [{ id: 'nuit', name: 'Nuit', data: { volume: 79, mute: false } }] };
    const a = rig({ profile: 'fy11', store, echoMs: 20 });
    a.dev.state.volume = 120; a.dev.state.mute = true;
    a.avr.connect('x', 8102);
    await tick(60000);
    let res = null;
    a.post('/api/presets/nuit/apply', {}).then((r) => { res = r.body; });
    await tick(10);
    await a.post('/api/cmd', { name: 'volumeSet', arg: 151 });
    await tick(5000);
    assert.equal(a.dev.state.volume, 151);
    assert.equal(a.dev.state.mute, true, 'pas de son à 151 pour un preset à 79');
    assert.equal(res?.muteKept, true);
    stop(a);
  });
});

test('Question de volume refusée en fond : la réponse suivante reste celle de la consigne (preset rend le son)', async () => {
  await simulated(async (tick) => {
    let refuse = 2;
    const store = { cfg: { maxVolume: 161, commandDelay: 30 }, presets: [{ id: 'p', data: { volume: 79, mute: false } }] };
    const a = rig({ profile: 'fy11', store, echoMs: 15 });
    const h = a.dev.handle;
    a.dev.state.volume = 100; a.dev.state.mute = true;
    a.avr.connect('x', 8102);
    await tick(60000);
    a.dev.handle = (c) => (c === '?V' && refuse-- > 0 ? ['E02'] : h(c));
    a.avr.send('?V', { low: true }); a.avr.send('?V', { low: true });
    await tick(300);
    let res = null;
    a.post('/api/presets/p/apply', {}).then((r) => { res = r.body; });
    await tick(10000);
    assert.deepEqual([a.dev.state.volume, a.dev.state.mute, res?.muteKept], [79, false, undefined]);
    stop(a);
  });
});

test('eISCP sans fiche, volume de zone 2 refusé zone éteinte : chaque « + » après l\'allumage passe', async () => {
  await simulated(async (tick) => {
    const dev = createEiscpDevice({ nri: false, zones: { 2: { volstep: 1 } } });
    const stream0 = dev.stream;
    dev.stream = () => { const io = stream0(); return (s) => (s.includes('ZVLQSTN') && dev.state.ZPW === '00' ? frame('!1ZVLN/A\x1a\r\n') : io(s)); };
    const a = rig({ eiscpDev: dev, store: { cfg: { maxVolume: 121, commandDelay: 30 } } });
    a.avr.gapMs = 10;
    a.avr.connect('sim', 60128);
    await tick(8000);
    await a.post('/api/cmd', { name: 'z2PowerOn' });
    await tick(500);
    const v0 = dev.state.ZVL;
    for (let i = 0; i < 4; i++) { await a.post('/api/cmd', { name: 'z2VolUp' }); await tick(1200); }
    assert.equal(dev.state.ZVL, v0 + 4);
    stop(a);
  });
});

test('Ampli à commandes réduites hors liste, volume absolu accusé « R » : la montée pas à pas va jusqu\'à la cible', async () => {
  await simulated(async (tick) => {
    const a = rig({ profile: 'limited', store: { cfg: { maxVolume: 121, commandDelay: 30 } }, echoMs: 15 });
    a.dev.state.volume = 115;
    const h = a.dev.handle;
    a.dev.handle = (c) => (c === '?RGD' ? ['RGD<003><VSX-529/SYXE8    >'] : h(c));
    a.avr.connect('x', 8102);
    await tick(20000);
    await a.post('/api/cmd', { name: 'volumeSet', arg: 121 });
    await tick(5000);
    assert.equal(a.dev.state.volume, 121);
    stop(a);
  });
});

test('Avance pas à pas : ni une réponse lente à « ?V », ni un pas de l\'utilisateur ne la font dépasser sa cible', async () => {
  await simulated(async (tick) => {
    const store = { cfg: { maxVolume: 161, commandDelay: 30 } };
    let a = rig({ profile: 'limited', store, echoMs: 300 });
    a.dev.state.volume = 100;
    a.avr.connect('x', 8102);
    await tick(30000);
    a.avr.send('?V', { low: true });
    await tick(10);
    await a.post('/api/cmd', { name: 'volumeSet', arg: 104 });
    await tick(5000);
    assert.equal(a.dev.state.volume, 104, 'montée, « ?V » lent');
    stop(a);

    a = rig({ profile: 'limited', store, echoMs: 60 });
    a.dev.state.volume = 100;
    a.avr.connect('x', 8102);
    await tick(20000);
    await a.post('/api/cmd', { name: 'volumeSet', arg: 106 });
    await tick(20);
    await a.post('/api/cmd', { name: 'volumeUp' });
    await tick(3000);
    assert.ok(a.dev.state.volume <= 106, `montée et « + » : ${a.dev.state.volume}`);
    a.dev.state.volume = 106; a.avr.state.volume = 106;
    await a.post('/api/cmd', { name: 'volumeSet', arg: 100 });
    await tick(20);
    await a.post('/api/cmd', { name: 'volumeDown' });
    await tick(3000);
    assert.ok(a.dev.state.volume >= 100, `descente et « − » : ${a.dev.state.volume}`);
    stop(a);
  });
});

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
