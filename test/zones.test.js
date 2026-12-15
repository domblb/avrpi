'use strict';
// Zones secondaires : échelle de volume, plafond (y compris pas à pas), carte de l'Accueil et touches de volume.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server');
const presets = require('../lib/presets');
const Zones = require('../public/zones');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (fn()) return; await wait(30); }
  throw new Error('timeout: condition non atteinte');
}
async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pioneer-zones-'));
  const { server, avr } = createServer({ presetsFile: path.join(dir, 'p.json'), configFile: path.join(dir, 'c.json') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (p, b, method = 'POST') => fetch(base + p, { method, body: method === 'GET' ? undefined : JSON.stringify(b || {}) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  try { await call('/api/config', { commandDelay: 30 }); await fn({ call, avr }); }
  finally { avr.disconnect(); server.close(); server.closeAllConnections?.(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('échelle des zones : 0..81 par défaut (81 = 0 dB), réglage manuel, texte en dB', () => {
  assert.deepEqual(Zones.scale({}), { max: 81, zero: 81, step: 1 });
  assert.equal(Zones.text(71, {}), '-10 dB');
  assert.equal(Zones.text(null, {}), '—');
  const meta = { zoneScale: { max: 60, zero: 50, step: 0.5 }, zoneMaxVolume: 70 };
  assert.equal(Zones.text(53, meta), '+1.5 dB');
  assert.equal(Zones.ceiling(meta), 60, 'jamais au-delà du maximum de l\'échelle');
});

test('pas « + » au plafond : bloqué côté interface (le moteur le refuse aussi)', () => {
  const s = { volume: 161, z2: { volume: 70 }, z3: { volume: 10 }, hdz: { volume: null } };
  const meta = { maxVolume: 161, zoneMaxVolume: 70 };
  assert.equal(Zones.stepBlocked('volumeUp', s, meta), true);
  assert.equal(Zones.stepBlocked('volumeDown', s, meta), false);
  assert.equal(Zones.stepBlocked('z2VolUp', s, meta), true);
  assert.equal(Zones.stepBlocked('z3VolUp', s, meta), false);
  assert.equal(Zones.stepBlocked('hdzVolUp', s, meta), false, 'volume inconnu : laissé au moteur');
});

test('touches de volume : zone principale par défaut, zone 2/3 seulement si l\'ampli l\'a, rien si elle est éteinte', () => {
  const s = { z2: { power: true }, z3: { power: null } };
  assert.deepEqual(Zones.keyZones(s), ['main', 'z2'], 'pas de zone 3 sur ce modèle');
  assert.deepEqual(Zones.keyCommand(s, undefined, 'up'), { cmd: 'volumeUp' });
  assert.deepEqual(Zones.keyCommand(s, 'main', 'down'), { cmd: 'volumeDown' });
  assert.deepEqual(Zones.keyCommand(s, 'z2', 'up'), { cmd: 'z2VolUp' });
  assert.deepEqual(Zones.keyCommand(s, 'z2', 'down'), { cmd: 'z2VolDown' });
  assert.deepEqual(Zones.keyCommand(s, 'z3', 'up'), { cmd: 'volumeUp' }, 'zone absente : retour à la principale');
  assert.deepEqual(Zones.keyCommand({ z2: { power: false }, z3: { power: false } }, 'z3', 'up'), { off: 'z3' });
});

test('presets : volume de zone 2 plafonné par le plafond des zones du moteur', () => {
  const cmds = presets.buildCommands({ z2: { power: true, input: '04', volume: 80 } }, { maxVolume: 161, zoneMaxVolume: 40 });
  assert.ok(cmds.includes('40ZV'), cmds.join());
  assert.ok(presets.buildCommands({ z2: { volume: 80 } }, { maxVolume: 141 }).includes('71ZV'), 'sans plafond fourni : échelle standard');
});

test('presets : un preset qui éteint la zone 2 ne règle pas son volume avant de l\'éteindre', () => {
  // « 70ZV » partait avant « APF » : la zone, encore allumée, jouait 30 dB plus fort jusqu'à l'extinction, et restait
  // à ce volume si la liaison tombait entre les deux commandes.
  assert.deepEqual(presets.buildCommands({ z2: { power: false, input: '04', volume: 70 } }, { maxVolume: 161, zoneMaxVolume: 81 }), ['APF']);
  assert.deepEqual(presets.buildCommands({ z2: { power: true, input: '04', volume: 70 } }, { maxVolume: 161, zoneMaxVolume: 81 }), ['APO', '04ZS', '70ZV'], 'zone allumée : allumage d\'abord, puis source et volume');
});

test('moteur : plafond des zones (absolu et pas à pas), échelle de zone réglable, volume principal pas à pas', () => withServer(async ({ call, avr }) => {
  await call('/api/demo', { on: true, profile: 'fy11' });
  await until(() => avr.status === 'connected' && avr.state.z2.power === false && avr.state.volume != null);
  let st = (await call('/api/state', null, 'GET')).body;
  assert.deepEqual(st.zoneScale, { max: 81, zero: 81, step: 1 });
  assert.equal(st.zoneMaxVolume, 81, 'limite à 0 dB par défaut : comportement inchangé');

  // la carte de l'Accueil pilote la zone par /api/cmd : allumage, volume, sourdine, source
  await call('/api/cmd', { name: 'z2PowerOn' }); await until(() => avr.state.z2.power === true);
  assert.equal((await call('/api/config', { maxVolume: 141 })).status, 200);   // −10 dB
  st = (await call('/api/state', null, 'GET')).body;
  assert.equal(st.zoneMaxVolume, 71, '−10 dB aussi pour les zones');
  assert.equal((await call('/api/cmd', { name: 'z2VolSet', arg: 72 })).status, 400);
  assert.equal((await call('/api/cmd', { name: 'z2VolSet', arg: -1 })).status, 400);
  assert.equal((await call('/api/send', { cmd: '72ZV' })).status, 400);
  assert.equal((await call('/api/cmd', { name: 'z2VolSet', arg: 71 })).status, 200);
  await until(() => avr.state.z2.volume === 71);
  assert.equal((await call('/api/cmd', { name: 'z2VolUp' })).status, 400, 'le pas « + » ne franchit pas le plafond');
  assert.equal((await call('/api/send', { cmd: 'ZU' })).status, 400, 'ni par le terminal');
  assert.equal((await call('/api/cmd', { name: 'z2VolDown' })).status, 200);
  await until(() => avr.state.z2.volume === 70);
  assert.equal((await call('/api/cmd', { name: 'z2VolUp' })).status, 200);
  await until(() => avr.state.z2.volume === 71);
  await call('/api/cmd', { name: 'z2MuteOn' }); await until(() => avr.state.z2.mute === true);
  await call('/api/cmd', { name: 'z2InputSet', arg: '01' }); await until(() => avr.state.z2.input === '01');

  // zone principale : même protection pour le pas « + »
  assert.equal((await call('/api/config', { maxVolume: avr.state.volume })).status, 200);
  assert.equal((await call('/api/cmd', { name: 'volumeUp' })).status, 400);
  assert.equal((await call('/api/send', { cmd: 'VU' })).status, 400);
  assert.equal((await call('/api/cmd', { name: 'volumeDown' })).status, 200);

  // échelle de zone manuelle (modèle différent) : le plafond suit, sans dépasser le maximum de l'échelle
  assert.equal((await call('/api/config', { maxVolume: 161, zoneScale: { max: 60, zero: 50, step: 1 } })).status, 200);
  st = (await call('/api/state', null, 'GET')).body;
  assert.deepEqual(st.zoneScale, { max: 60, zero: 50, step: 1 });
  assert.equal(st.zoneMaxVolume, 50);
  assert.equal((await call('/api/config', { maxVolume: 185 })).status, 200);
  assert.equal((await call('/api/state', null, 'GET')).body.zoneMaxVolume, 60, '+12 dB plafonné au maximum de l\'échelle');
  assert.equal((await call('/api/cmd', { name: 'z2VolSet', arg: 61 })).status, 400);
  for (const bad of [{ max: 100, zero: 81, step: 1 }, { max: 81, zero: 81, step: 0 }, { max: 81.5, zero: 81, step: 1 }, null]) {
    assert.equal((await call('/api/config', { zoneScale: bad })).status, 400, JSON.stringify(bad));
  }
  await call('/api/cmd', { name: 'z2PowerOff' }); await until(() => avr.state.z2.power === false);
}));

// Revue Codex du 14 décembre 2026 : zone 2 choisie pour les touches du téléphone, appui pendant la première lecture de
// l'ampli (zone pas encore annoncée). La touche réglait alors le volume de la pièce principale.
test('touches de volume : zone choisie pas encore annoncée pendant la lecture de l\'ampli, rien n\'est envoyé', () => {
  const s = { power: true, z2: { power: null }, z3: { power: null } };
  assert.deepEqual(Zones.keyCommand(s, 'z2', 'up', true), { wait: 'z2' }, 'on ne sait pas encore si la zone existe');
  assert.deepEqual(Zones.keyCommand(s, 'z3', 'down', true), { wait: 'z3' });
  assert.deepEqual(Zones.keyCommand(s, 'main', 'up', true), { cmd: 'volumeUp' }, 'la pièce principale n\'attend pas');
  assert.deepEqual(Zones.keyCommand(s, 'z2', 'up', false), { cmd: 'volumeUp' }, 'lecture finie, zone jamais annoncée : cet ampli ne l\'a pas');
  assert.deepEqual(Zones.keyCommand({ z2: { power: true } }, 'z2', 'up', true), { cmd: 'z2VolUp' }, 'zone déjà annoncée : pilotée même pendant une relecture');
  assert.deepEqual(Zones.keyCommand({ z2: { power: false } }, 'z2', 'up', true), { off: 'z2' });
});
