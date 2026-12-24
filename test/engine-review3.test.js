'use strict';
// Troisième contre-expertise (Neon, cœur du moteur) : niveaux du 2e caisson (SW2), apprentissage du pas de volume,
// changement de modèle à la même adresse, sourdine d'un preset, réponses refusées, avance pas à pas, refus d'un volume
// de zone, relance d'un niveau perdu. Chaque test reprend le scénario qui a montré le défaut.
const test = require('node:test');
const assert = require('node:assert/strict');
const { rig, stop, until, createDevice } = require('./_rig');
const { simulated } = require('./_clock');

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
    assert.ok(!(a.avr.stepLearned && a.avr.state.volumeStep === 1), 'pas de 0,5 dB jamais appris');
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
