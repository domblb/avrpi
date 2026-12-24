'use strict';
// Revue Codex du 15 décembre 2026 (onzième relecture) : chaque point vérifié puis reproduit sur le vrai moteur et la
// vraie liaison, devant un faux ampli en mémoire (test/_rig.js). Groupe A : lacunes des correctifs de la veille,
// corrigées. Groupe B : défauts nouveaux, reproduits puis corrigés.
const test = require('./_together');
const assert = require('node:assert/strict');
const { rig, stop, wait, until, createDevice } = require('./_rig');
const { buildCommands } = require('../lib/presets-core');

const vol = (v) => `VOL${String(v).padStart(3, '0')}`;
// Le moteur attend avec des minuteries qui ne retiennent pas le processus : le test le garde en vie pendant l'appel
async function keepAlive(p) { const t = setInterval(() => {}, 20); try { return await p; } finally { clearInterval(t); } }
async function stepAmp(extra = {}, cfg = {}) {
  const store = { cfg: { commandDelay: 30, maxVolume: 161, ...cfg }, presets: [] };
  const a = rig({ profile: 'limited', store, ...extra });
  a.avr.connect('x', 8102); await a.synced();
  return a;
}

// ---------- Groupe A ----------

test('A1 taille du pas : un pas parti de la butée basse (volume 0) n\'apprend rien, la limite tient', async () => {
  // Ampli à pas de 1 dB sur une grille impaire, saturé en bas à 0 : le premier « + » va de 0 à 1, et le pas passait pour
  // 0,5 dB ; le « + » suivant, contrôlé avec cette taille, menait de 1 à 3 pour une limite de 2.
  const dev = createDevice({ demo: true, profile: 'fy11' }); dev.state.volume = 0;
  const a = rig({ dev, store: { cfg: { commandDelay: 30, maxVolume: 2 } }, reply: (c, l) => {
    if (c !== 'VU') return l;
    const was = dev.state.volume - 2; dev.state.volume = was === 0 ? 1 : was + 2;
    return [vol(dev.state.volume)];
  } });
  a.avr.connect('x', 8102); await a.synced();
  assert.equal(a.avr.state.volume, 0);
  await a.post('/api/cmd', { name: 'volumeUp' }); await until(() => a.avr.state.volume === 1, 3000);
  assert.equal(!!a.avr.stepLearned, false, 'rien d\'appris d\'un pas parti de la butée basse');
  await wait(1600);
  await a.post('/api/cmd', { name: 'volumeUp' });
  await wait(600);
  assert.ok(a.dev.state.volume <= 2, `limite à 2, volume arrivé à ${a.dev.state.volume}`);
  stop(a);
});

test('A2 reconnexion : la sourdine d\'avant est oubliée, un preset ne retire pas une sourdine qu\'il ne voit pas', async () => {
  // Sourdine connue « non » avant la coupure, ampli mis en sourdine entre-temps, et ni « ?M » ni « ?V » ne répondent
  // après la reconnexion : « MF » partait aussitôt, le son revenait à l'ancien volume (91 sur l'ampli pas à pas).
  let deaf = false;
  const a = await stepAmp({ reply: (c, l) => (deaf ? l.filter((x) => !/^(VOL|MUT)/.test(x)) : l) });
  assert.equal(a.avr.state.mute, false);
  a.avr.retryMs = 50;
  deaf = true; a.dev.state.mute = true;
  a.sock().destroy();
  await until(() => a.socks.length === 2 && a.avr.status === 'connected' && !a.avr.queue.length && !a.avr.lowQueue.length, 8000);
  await wait(1500);
  await a.post('/api/presets', { name: 'Soir', data: { volume: 79, mute: false } });
  const mark = a.written.length;
  const r = await keepAlive(a.post(`/api/presets/${a.store.presets[0].id}/apply`, {}));
  assert.equal(r.status, 200);
  assert.equal(a.written.slice(mark).includes('MF'), false, 'sourdine gardée');
  assert.equal(a.dev.state.mute, true);
  assert.equal(r.body.muteKept, true);
  stop(a);
});

test('A3 preset qui attend son volume : une connexion à un autre ampli pendant l\'attente ne reçoit pas « MF »', async () => {
  // L'attente regardait l'état de la liaison toutes les 30 ms : une reconnexion rapide entre deux coups d'œil passait
  // inaperçue, et l'autre ampli, au volume assez bas, recevait la sourdine retirée.
  for (let round = 0; round < 3; round++) {
    const a = await stepAmp({ reply: (c, l) => (c === 'VD' ? (a.dev.state.volume += 2, []) : l) });
    await a.post('/api/cmd', { name: 'muteOn' }); await until(() => a.avr.state.mute === true, 5000);
    await a.post('/api/presets', { name: 'Soir', data: { volume: 79, mute: false } });
    const p = keepAlive(a.post(`/api/presets/${a.store.presets[0].id}/apply`, {}));
    await until(() => a.written.includes('VD'), 5000);
    a.dev.state.volume = 60;   // l'autre ampli, plus bas que le volume du preset
    a.avr.connect('y', 8102);
    const r = await p;
    await wait(300);
    const second = a.written.lastIndexOf('?P');
    assert.equal(a.written.slice(second).includes('MF'), false, `tour ${round} : rien n'est envoyé à l'autre ampli`);
    assert.equal(r.body.complete, false);
    stop(a);
  }
});

test('A4 preset qui allume la zone 2 d\'un ampli pas à pas : son volume attend la première lecture après l\'allumage', async () => {
  // Zone éteinte, volume non dit tant qu'elle l'est : l'avance pas à pas partait d'un volume inconnu et s'arrêtait
  // aussitôt (cible 15, zone restée à 60) alors que la réponse disait le preset appliqué en entier.
  const dev = createDevice({ demo: true, profile: 'limited' });
  const a = await stepAmp({ dev, reply: (c, l) => (c === '?ZV' && !dev.state.z2.power ? [] : l) });
  dev.state.z2.volume = 60;
  a.avr.state.z2.volume = null;   // zone éteinte : volume inconnu
  await a.post('/api/presets', { name: 'Terrasse', data: { z2: { power: true, volume: 15 } } });
  const r = await keepAlive(a.post(`/api/presets/${a.store.presets[0].id}/apply`, {}));
  assert.equal(r.status, 200);
  await until(() => a.dev.state.z2.volume === 15, 15000).catch(() => {});
  assert.equal(a.dev.state.z2.volume, 15, 'zone 2 à sa cible');
  stop(a);
});

test('A4 bis zone 2 éteinte au volume lu avant l\'extinction : l\'avance part du volume relu après l\'allumage', async () => {
  // Même effet par une autre voie : zone éteinte dont l'ampli a dit 0 pendant la lecture, montée à 60 ailleurs depuis.
  // L'avance partait de 0 vers 15 (« + »), le premier écho disait 61 et l'avance s'arrêtait là.
  const a = await stepAmp();
  assert.deepEqual([a.avr.state.z2.power, a.avr.state.z2.volume], [false, 0]);
  a.dev.state.z2.volume = 60;
  await a.post('/api/presets', { name: 'Terrasse', data: { z2: { power: true, volume: 15 } } });
  const r = await keepAlive(a.post(`/api/presets/${a.store.presets[0].id}/apply`, {}));
  assert.equal(r.status, 200);
  await until(() => a.dev.state.z2.volume === 15, 15000).catch(() => {});
  assert.equal(a.dev.state.z2.volume, 15, 'zone 2 à sa cible');
  stop(a);
});

test('A5 zone 2 éteinte puis rallumée sans coupure : son ancien volume est oublié et redemandé', async () => {
  // Le volume d'avant l'extinction restait « connu » : la première question perdue n'était jamais reposée (5 affiché
  // pour 60 réel).
  let lose = false;
  const dev = createDevice({ demo: true, profile: 'fy11' }); dev.state.z2.power = true; dev.state.z2.volume = 5;
  const a = rig({ dev, reply: (c, l) => (c === '?ZV' && lose ? (lose = false, []) : l) });
  a.avr.connect('x', 8102); await a.synced();
  assert.deepEqual([a.avr.state.z2.power, a.avr.state.z2.volume], [true, 5]);
  await a.post('/api/cmd', { name: 'z2PowerOff' }); await until(() => a.avr.state.z2.power === false, 5000);
  dev.state.z2.volume = 60;   // réglé ailleurs pendant que la zone était éteinte
  lose = true;
  await a.post('/api/cmd', { name: 'z2PowerOn' }); await until(() => a.avr.state.z2.power === true, 5000);
  await until(() => a.avr.state.z2.volume === 60, 6000).catch(() => {});
  assert.equal(a.avr.state.z2.volume, 60);
  stop(a);
});

// ---------- Groupe B ----------

test('B1 volume inconnu, réponses perdues : « + » repart périodiquement au-delà de la limite', async () => {
  const dev = createDevice({ demo: true, profile: 'fy11' }); dev.state.volume = 91;
  const a = rig({ dev, store: { cfg: { commandDelay: 30, maxVolume: 91 } }, reply: (c, l) => l.filter((x) => !x.startsWith('VOL')) });
  a.avr.connect('x', 8102);
  await until(() => a.avr.status === 'connected' && a.avr.state.power === true);
  assert.equal(a.avr.state.volume, null);
  for (let i = 0; i < 25; i++) { await a.post('/api/cmd', { name: 'volumeUp' }).catch(() => {}); await wait(200); }
  assert.ok(a.dev.state.volume <= 93, `limite 91, volume arrivé à ${a.dev.state.volume}`);
  stop(a);
});

test('B2a limite abaissée : une consigne refusée « B00 » et reposée plus tard ne la dépasse pas', async () => {
  let keep = null, busy = true;
  const a = rig({ store: { cfg: { commandDelay: 30, maxVolume: 161 } }, reply: (c, l) => {
    if (c === '151VL' && busy) { busy = false; a.dev.state.volume = keep; return ['B00']; }
    keep = a.dev.state.volume; return l;
  } });
  a.avr.connect('x', 8102); await a.synced();
  await a.post('/api/cmd', { name: 'volumeSet', arg: 151 });
  await until(() => !busy, 3000);
  assert.equal((await a.post('/api/config', { maxVolume: 125 })).status, 200);
  await wait(1500);
  assert.ok(a.dev.state.volume <= 125, `limite 125, volume arrivé à ${a.dev.state.volume}`);
  stop(a);
});

test('B2b limite abaissée : un « + » déjà en file ne la dépasse pas', async () => {
  const dev = createDevice({ demo: true, profile: 'fy11' }); dev.state.volume = 91;
  const a = rig({ dev, store: { cfg: { commandDelay: 30, maxVolume: 161 } } });
  a.avr.connect('x', 8102); await a.synced();
  a.avr.gapMs = 400;
  a.avr.send('?M');                                   // le « + » attend son tour derrière
  assert.equal((await a.post('/api/cmd', { name: 'volumeUp' })).status, 200);
  assert.ok(a.avr.queue.some((q) => q.cmd === 'VU'), '« + » en file');
  assert.equal((await a.post('/api/config', { maxVolume: 91 })).status, 200);
  await wait(1500);
  assert.ok(a.dev.state.volume <= 91, `limite 91, volume arrivé à ${a.dev.state.volume}`);
  stop(a);
});

test('B3 preset à niveaux par enceinte appliqué sur un ampli ILV : un niveau inconnu ne devient pas « 00 »', () => {
  const levels = [50, null, 50, 50, 50, 50, 50, 50, 50, 50];
  const [cmd] = buildCommands({ levels }, { levelsMode: 'ILV', currentLevels: Array(10).fill(50) });
  const units = cmd.slice(0, -3).match(/\d{2}/g).map(Number);
  assert.ok(units.every((u) => u >= 26 && u <= 74), `bloc envoyé : ${cmd}`);
  assert.equal(cmd, `${'50'.repeat(10)}ILV`, 'le niveau inconnu reprend celui de l\'ampli');
  // Niveau inconnu aussi sur l'ampli : le bloc ne part pas, le reste du preset si
  const cur = Array(10).fill(50); cur[1] = null;
  assert.deepEqual(buildCommands({ levels, input: '19' }, { levelsMode: 'ILV', currentLevels: cur }), ['19FN']);
  assert.deepEqual(buildCommands({ levels, input: '19' }, { levelsMode: 'ILV' }), ['19FN']);
});
