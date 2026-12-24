'use strict';
// Troisième contre-expertise (Neon, cœur du moteur) : niveaux du 2e caisson (SW2), apprentissage du pas de volume,
// changement de modèle à la même adresse, sourdine d'un preset, réponses refusées, avance pas à pas, refus d'un volume
// de zone, relance d'un niveau perdu. Chaque test reprend le scénario qui a montré le défaut.
// Partie 2 : découpée pour que la suite de tests aille plus vite (l'horloge simulée interdit d'y lancer les tests ensemble).
const test = require('node:test');
const assert = require('node:assert/strict');
const { rig, stop, createEiscpDevice } = require('./_rig');
const { simulated } = require('./_clock');
const { frame } = require('../lib/eiscp');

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
