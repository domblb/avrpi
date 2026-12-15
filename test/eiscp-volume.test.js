'use strict';
// Volume eISCP : chaque zone compte en pas de 0,5 dB (volstep="0") ou de 1 dB (volstep="1") selon la fiche NRI.
// Lu partout en pas de 0,5 dB, un ampli à pas de 1 dB affichait la moitié du volume réel et recevait le double du
// volume demandé : bien plus fort que voulu, la limite de sécurité ne protégeait plus.
const test = require('node:test');
const assert = require('node:assert/strict');
const { rig, stop, wait, until, createEiscpDevice } = require('./_rig');
const { frame, toLatin1 } = require('../lib/eiscp');
const { nriXml } = require('../lib/fake-eiscp');

const ONE_DB = { 1: { volmax: 80, volstep: 1 } };
const mvl = (r) => r.frames.filter((f) => /^MVL[0-9A-F]{2}$/.test(f));

async function open({ zones, nri, state = {}, cfg = {} } = {}) {
  const eiscpDev = createEiscpDevice({ zones, nri });
  Object.assign(eiscpDev.state, state);
  const r = rig({ eiscpDev, store: { cfg: { commandDelay: 30, ...cfg } } });
  r.eiscpDev = eiscpDev;
  assert.equal((await r.post('/api/connect', { host: '192.0.2.1', port: 60128 })).status, 200);
  await until(() => r.avr.state.volume != null, 8000);
  await r.synced();
  return r;
}

test('ampli à pas de 1 dB : le volume affiché est le volume réel', async () => {
  const r = await open({ zones: ONE_DB, state: { MVL: 0x28 } });
  assert.equal(r.avr.state.volume, 77, 'compte 0x28 = 40 dB absolus = −42 dB');
  stop(r);
});

test('ampli à pas de 1 dB : un volume demandé n\'est jamais dépassé', async () => {
  const r = await open({ zones: ONE_DB, state: { MVL: 0x28 } });
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 87 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVL2D'], '+5 dB : 0x2D, et non 0x5A');
  await until(() => r.avr.state.volume === 87, 4000);
  // Demi-décibel impossible sur cet ampli : arrondi au cran du dessous
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 88 })).status, 200);
  await until(() => mvl(r).length === 2, 4000);
  await wait(200);
  assert.deepEqual(mvl(r), ['MVL2D', 'MVL2D']);
  assert.equal(r.eiscpDev.state.MVL, 0x2D);
  assert.equal(r.avr.state.volume, 87);
  stop(r);
});

test('ampli à pas de 1 dB : la limite de sécurité par défaut ne dépasse pas le maximum de la fiche', async () => {
  const r = await open({ zones: ONE_DB, state: { MVL: 0x28 } });
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 161 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.ok(parseInt(mvl(r)[0].slice(3), 16) <= 0x50, `écrit : ${mvl(r)[0]}`);
  stop(r);
});

test('ampli à pas de 1 dB : « + » monte d\'un cran (1 dB) et s\'arrête à la limite de sécurité', async () => {
  const r = await open({ zones: ONE_DB, state: { MVL: 0x28 }, cfg: { maxVolume: 80 } });
  assert.equal((await r.post('/api/cmd', { name: 'volumeUp' })).status, 200);
  await until(() => r.eiscpDev.state.MVL === 0x29, 4000);
  await until(() => r.avr.state.volume !== 77, 4000);
  assert.equal(r.avr.state.volume, 79, 'un cran = 2 unités de l\'appli');
  await wait(100);
  const second = await r.post('/api/cmd', { name: 'volumeUp' });
  assert.ok(second.status === 400 || second.body.skipped, `second « + » : ${JSON.stringify(second)}`);
  await wait(300);
  assert.equal(r.eiscpDev.state.MVL, 0x29, 'rien n\'est parti au-delà de la limite');
  assert.ok(r.avr.state.volume <= 80);
  stop(r);
});

test('zone 2 à pas de 1 dB, zone principale à pas de 0,5 dB : chacune avec sa propre échelle', async () => {
  const r = await open({ zones: { 2: { volmax: 80, volstep: 1 } }, state: { ZPW: '01', ZVL: 0x1E } });
  await until(() => r.avr.state.z2.volume != null, 4000);
  assert.equal(r.avr.state.volume, 0x6A - 3, 'principale : 0,5 dB par pas, inchangé');
  assert.equal(r.avr.state.z2.volume, 29, 'zone 2 : compte 0x1E = 30 dB absolus = −52 dB');
  assert.equal((await r.post('/api/cmd', { name: 'z2VolSet', arg: 39 })).status, 200);
  await until(() => r.avr.state.z2.volume === 39, 4000);
  assert.ok(r.frames.includes('ZVL28'), 'zone 2 : −42 dB = 0x28');
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 141 })).status, 200);
  await until(() => r.avr.state.volume === 141, 4000);
  assert.ok(r.frames.includes('MVL90'), 'principale : −10 dB = 0x90');
  stop(r);
});

test('zone sans pas de volume dans la fiche : pas de 1 dB supposé, jamais plus fort que demandé ni au-delà de 0 dB', async () => {
  const r = await open({ zones: { 1: { volstep: null } }, state: { MVL: 0x28 }, cfg: { maxVolume: 185 } });
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 101 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVL34'], 'floor((101 + 3) / 2) = 52 = 0x34');
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 185 })).status, 200);
  await until(() => mvl(r).length === 2, 4000);
  assert.equal(mvl(r)[1], 'MVL52', 'plafond : 82 dB absolus = 0 dB');
  stop(r);
});

test('zone 2 en marche annoncée avec volmax="0" (VSX-1131, VSX-933) : volume réglé comme avant', async () => {
  const r = await open({ zones: { 2: { volmax: 0, volstep: 0 } }, state: { ZPW: '01', ZVL: 0x50 } });
  await until(() => r.avr.state.z2.volume != null, 4000);
  assert.equal(r.avr.state.z2.volume, 39);
  assert.equal((await r.post('/api/cmd', { name: 'z2VolSet', arg: 41 })).status, 200);
  await until(() => r.avr.state.z2.volume === 41, 4000);
  assert.ok(r.frames.includes('ZVL54'), '(41 + 1) × 2 = 84 = 0x54');
  assert.equal(r.eiscpDev.state.ZVL, 0x54);
  stop(r);
});

test('ampli à pas de 1 dB annonçant volmax="100" (TX-RZ900) : plafond annoncé respecté, au-delà de 0 dB', async () => {
  const r = await open({ zones: { 1: { volmax: 100, volstep: 1 } }, state: { MVL: 0x28 }, cfg: { maxVolume: 185 } });
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 185 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVL5E'], 'floor((185 + 3) / 2) = 94 = 0x5E, sous le maximum de 100');
  await until(() => r.avr.state.volume === 185, 4000);
  stop(r);
});

test('fiche NRI absente puis reçue en retard : pas de 1 dB supposé, puis volumes relus sur la bonne échelle', async () => {
  const r = await open({ nri: false, state: { MVL: 0x28 } });
  assert.equal(r.avr.state.volume, 77, 'sans fiche : lu comme 1 dB par pas');
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 87 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVL2D'], 'floor((87 + 3) / 2) = 45 = 0x2D');
  await until(() => r.avr.state.volume === 87, 4000);
  const asked = r.frames.filter((f) => f === 'MVLQSTN').length;
  // La fiche arrive enfin (0,5 dB par pas) : le volume est redemandé et relu sur cette échelle
  r.raws.at(-1).emit('data', frame(`!1NRI${toLatin1(nriXml())}\x1a\r\n`));
  await until(() => r.frames.filter((f) => f === 'MVLQSTN').length > asked, 4000);
  await until(() => r.avr.state.volume === 0x2D - 3, 4000);
  stop(r);
});

test('ampli à pas de 1 dB : preset et limite enregistrés avant la correction ressortent plus bas, jamais plus fort', async () => {
  // Enregistrés sur l'ancienne lecture (compte − 3) : au compte 0x28 l'appli affichait 37, et une limite posée au
  // compte 0x3C valait 57. Relus sur la bonne échelle, ils donnent la moitié du compte d'alors.
  const r = await open({ zones: ONE_DB, state: { MVL: 0x0A }, cfg: { maxVolume: 57 } });
  await r.post('/api/presets', { name: 'Soir', data: { volume: 37 } });
  assert.equal((await r.post(`/api/presets/${r.store.presets[0].id}/apply`, {})).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVL14'], 'compte 0x14 (20), sous le 0x28 d\'alors');
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 57 })).status, 200);
  await until(() => mvl(r).length === 2, 4000);
  assert.equal(mvl(r)[1], 'MVL1E', 'la limite d\'alors : compte 0x1E (30), sous le 0x3C');
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 58 })).status, 400, 'au-delà de la limite : refusé');
  stop(r);
});

// Journal : l'échelle annoncée y figure, pour qu'un rapport dise ce qu'un modèle annonce (aucune fiche connue pour
// certains Pioneer, et une échelle supposée ne se voit pas autrement).
async function journal(opts) {
  const eiscpDev = createEiscpDevice(opts);
  const r = rig({ eiscpDev, store: { cfg: { commandDelay: 30 } } });
  r.log = [];
  r.engine.subscribe((ev, d) => { if (ev === 'log' && d.dir === 'info') r.log.push(d.text); });
  assert.equal((await r.post('/api/connect', { host: '192.0.2.1', port: 60128 })).status, 200);
  await until(() => r.avr.state.volume != null, 8000);
  return r;
}

test('journal : l\'échelle de volume annoncée par l\'ampli eISCP y est notée, zone par zone', async () => {
  const r = await journal({ zones: { 1: { volmax: 80, volstep: 1 }, 2: { volmax: 0, volstep: 0 } } });
  assert.ok(r.log.includes('eiscpNri=yes volstep1=1 volmax1=80 volstep2=0 volmax2=0'), r.log.join(' | '));
  stop(r);
});

test('journal : fiche absente (échelle supposée), puis fiche reçue en retard', async () => {
  const r = await journal({ nri: false });
  assert.ok(r.log.includes('eiscpNri=no'), r.log.join(' | '));
  r.raws.at(-1).emit('data', frame(`!1NRI${toLatin1(nriXml({ 1: { volstep: null } }))}\x1a\r\n`));
  await until(() => r.log.some((l) => l.startsWith('eiscpNri=late')), 4000);
  assert.ok(r.log.includes('eiscpNri=late volstep1=? volmax1=82 volstep2=0 volmax2=82'), r.log.join(' | '));
  stop(r);
});
