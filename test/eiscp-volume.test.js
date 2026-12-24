'use strict';
// Volume eISCP : chaque zone compte en pas de 0,5 dB (volstep="0") ou de 1 dB (volstep="1") selon la fiche NRI.
// Lu partout en pas de 0,5 dB, un ampli à pas de 1 dB affichait la moitié du volume réel et recevait le double du
// volume demandé : bien plus fort que voulu, la limite de sécurité ne protégeait plus.
const test = require('./_together');
const assert = require('node:assert/strict');
const { rig, stop, wait, until, createEiscpDevice } = require('./_rig');
const { EventEmitter } = require('node:events');
const { frame, toLatin1, createDeframer, EiscpBridge } = require('../lib/eiscp');
const { nriXml } = require('../lib/fake-eiscp');

const ONE_DB = { 1: { volmax: 80, volstep: 1 } };
const mvl = (r) => r.frames.filter((f) => /^MVL[0-9A-F]{2}$/.test(f));

async function open({ zones, nri, state = {}, cfg = {} } = {}) {
  // Sans fiche, le volume reste inconnu : on attend alors seulement l'état de marche
  const eiscpDev = createEiscpDevice({ zones, nri });
  Object.assign(eiscpDev.state, state);
  const r = rig({ eiscpDev, store: { cfg: { commandDelay: 30, ...cfg } } });
  r.eiscpDev = eiscpDev;
  assert.equal((await r.post('/api/connect', { host: '192.0.2.1', port: 60128 })).status, 200);
  await until(() => (nri === false || zones?.[1]?.volstep === null ? r.avr.state.power != null : r.avr.state.volume != null), 8000);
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

test('ampli à pas de 1 dB : la limite de sécurité par défaut (161) envoie 0 dB, jamais plus', async () => {
  const r = await open({ zones: ONE_DB, state: { MVL: 0x28 } });
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 161 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVL52'], 'compte 82 = 0 dB (volmax="80" ne sert qu\'au journal)');
  stop(r);
});

// Fiche Pioneer 2016 (VSX-831/1131, SC-LX501..901) : MVL et ZVL vont de "00" à "C8", 200 pas de 0,5 dB. Avant la
// lecture de l'échelle, le volume montait jusque-là ; plafonné ensuite à volmax × 2 (164 = 0 dB), une limite de
// sécurité relevée au-dessus de 161 ne servait plus à rien.
test('ampli à pas de 0,5 dB : au-delà de 0 dB jusqu\'au maximum du protocole (200), comme avant', async () => {
  const r = await open({ state: { MVL: 0x28 }, cfg: { maxVolume: 185 } });
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 170 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVLAD'], 'VOL + 3 = 173 = 0xAD');
  await until(() => r.avr.state.volume === 170, 4000);
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 185 })).status, 200);
  await until(() => mvl(r).length === 2, 4000);
  assert.equal(mvl(r)[1], 'MVLBC', 'VOL + 3 = 188 = 0xBC');
  await until(() => r.avr.state.volume === 185, 4000);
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
  assert.equal(r.avr.state.volume, null, 'aucune valeur déduite ne peut être capturée');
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

test('ampli à pas de 1 dB annonçant volmax="82" (TX-NR676, qui monte à 100) : au-delà de 0 dB si la limite le permet', async () => {
  const r = await open({ zones: { 1: { volmax: 82, volstep: 1 } }, state: { MVL: 0x28 }, cfg: { maxVolume: 185 } });
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 185 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVL5E'], 'floor((185 + 3) / 2) = 94 = 0x5E, sous le maximum du protocole (100)');
  await until(() => r.avr.state.volume === 185, 4000);
  stop(r);
});

test('ampli simulé : volume de départ dans l\'échelle, « + » monte d\'un pas, zone 3 annoncée en marche répond', () => {
  const d = createEiscpDevice({ zones: { 1: { volmax: 80, volstep: 1 }, 2: { volstep: 1 }, 3: { value: 1, volmax: 82, volstep: 0 } } });
  const start = d.state.MVL, z2 = d.state.ZVL;
  assert.ok(start <= 100 && z2 <= 100, `départ : MVL ${start}, ZVL ${z2}`);
  assert.deepEqual(d.handle('MVLUP'), [`MVL${(start + 1).toString(16).toUpperCase().padStart(2, '0')}`]);
  assert.deepEqual(d.handle('MVL64'), ['MVL64'], 'pas de 1 dB : jusqu\'à 100');
  assert.deepEqual(d.handle('MVL65'), ['MVL64']);
  assert.deepEqual(createEiscpDevice().handle('MVLC8'), ['MVLC8'], 'pas de 0,5 dB : jusqu\'à 200');
  assert.deepEqual(d.handle('PW3QSTN'), ['PW300']);
  assert.deepEqual(d.handle('PW301'), ['PW301']);
  assert.deepEqual(d.handle('VL3QSTN'), ['VL350']);
  assert.deepEqual(d.handle('VL3UP'), ['VL351']);
  assert.deepEqual(d.handle('MT3QSTN'), ['MT300']);
  assert.deepEqual(d.handle('SL3QSTN'), ['SL323']);
});

/* --- pont seul, sans l'appli --- */
function bridge(devOpts = {}, state = {}) {
  const dev = createEiscpDevice(devOpts), sent = [], lines = [], raws = [];
  Object.assign(dev.state, state);
  const df = createDeframer();
  class Raw extends EventEmitter {
    constructor() { super(); raws.push(this); this.io = dev.stream(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) { const s = typeof d === 'string' ? d : d.toString('latin1'); sent.push(...df(s)); const out = this.io(s); if (out) setTimeout(() => this.emit('data', out), 3); }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const b = new EiscpBridge(() => new Raw(), '192.0.2.1');
  b.on('data', (d) => lines.push(...d.split('\r\n').filter(Boolean)));
  const ready = new Promise((res) => b.once('connect', res));
  const last = (re) => sent.filter((f) => re.test(f)).at(-1);
  return { b, dev, sent, lines, ready, last, raw: () => raws.at(-1), end: () => b.destroy() };
}

test('volstep="constructor" ou "toString" : échelle inconnue, jamais un compte NaN', async () => {
  for (const volstep of ['constructor', 'toString', '00', ' 1']) {
    const k = bridge({ zones: { 1: { volstep } } });
    await k.ready;
    k.b.write('101VL\r');
    assert.equal(k.last(/^MVL/), 'MVL34', `volstep="${volstep}" : floor((101 + 3) / 2) = 52 = 0x34`);
    k.end();
  }
});

test('fiche NRI absente puis reçue en retard : volume inconnu sur l\'échelle supposée, puis relu sur la bonne', async () => {
  const r = await open({ nri: false, state: { MVL: 0x28 } });
  assert.equal(r.avr.state.volume, null, 'sans fiche : volume inconnu de l\'appli');
  await r.post('/api/presets', { name: 'Soir', fields: ['volume', 'input'] });
  assert.equal(r.store.presets[0].data.volume, undefined, 'un preset capté sans fiche ne garde pas de volume');
  assert.equal((await r.post('/api/cmd', { name: 'volumeSet', arg: 87 })).status, 200);
  await until(() => mvl(r).length === 1, 4000);
  assert.deepEqual(mvl(r), ['MVL2D'], '1 dB par pas supposé : floor((87 + 3) / 2) = 45 = 0x2D');
  await wait(200);
  assert.equal(r.avr.state.volume, null);
  assert.equal((await r.post('/api/cmd', { name: 'volumeDown' })).status, 200, '« − » marche sans volume connu');
  await until(() => r.eiscpDev.state.MVL === 0x2C, 4000);
  const asked = r.frames.filter((f) => f === 'MVLQSTN').length;
  // La fiche arrive enfin (0,5 dB par pas) : le volume est redemandé et relu sur cette échelle
  r.raws.at(-1).emit('data', frame(`!1NRI${toLatin1(nriXml())}\x1a\r\n`));
  await until(() => r.frames.filter((f) => f === 'MVLQSTN').length > asked, 4000);
  await until(() => r.avr.state.volume === 0x2C - 3, 4000);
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
  await until(() => r.log.some((l) => l.startsWith('eiscpNri=')), 8000);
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

// Fiche arrivée après les 3 s sur un ampli à pas de 0,5 dB : un volume lu sur l'échelle supposée (compte 40 → VOL 77)
// et gardé dans un preset repartait, une fois la fiche lue, au compte 80 : 20 dB plus fort que capté.
test('fiche en retard : aucun volume annoncé sur l\'échelle supposée, rien ne repart plus fort ensuite', async () => {
  const k = bridge({ nri: false }, { MVL: 0x28, ZPW: '01', ZVL: 0x28 });
  await k.ready;
  k.b.write('?V\r?ZV\r');
  await wait(100);
  const heard = k.lines.filter((l) => /^(VOL|ZV)\d+$/.test(l));
  // Consigne absolue pendant l'échelle supposée : 1 dB par pas, plafond 0 dB, jamais plus fort que demandé
  k.b.write('161VL\r');
  assert.equal(k.last(/^MVL[0-9A-F]{2}$/), 'MVL52');
  k.b.write('040VL\r');
  await wait(50);
  k.raw().emit('data', frame(`!1NRI${toLatin1(nriXml())}\x1a\r\n`));
  await wait(100);
  for (const l of heard) {
    k.b.write(`${l.startsWith('VOL') ? l.slice(3) + 'VL' : l.slice(2) + 'ZV'}\r`);
    const c = parseInt(k.last(l.startsWith('VOL') ? /^MVL[0-9A-F]{2}$/ : /^ZVL[0-9A-F]{2}$/).slice(3), 16);
    assert.ok(c <= 0x28, `${l} capté au compte 0x28, renvoyé après la fiche au compte ${c}`);
  }
  assert.deepEqual(heard, [], 'volume inconnu tant que l\'échelle est supposée');
  // « 040VL » parti sur l'échelle supposée : floor((40 + 3) / 2) = 21 = 0x15, relu à 0,5 dB par pas : 21 − 3 = 18
  assert.ok(k.lines.includes('VOL018'), `fiche lue : volume annoncé (${k.lines.join(' ')})`);
  assert.ok(k.lines.includes('ZV19'), 'zone 2 : compte 0x28 = 20 dB absolus = 19');
  k.end();
});

// Sans fiche, « + » n'est pas tenu par le plafond de l'échelle supposée : au compte 82 (0 dB à 1 dB par pas) il montait
// à 83, et l'appli, qui ne connaît pas le volume, ne peut pas le retenir elle-même.
test('échelle supposée : « + » s\'arrête au plafond (compte 82), « − » passe toujours', async () => {
  const k = bridge({ nri: false }, { MVL: 0x51, ZPW: '01', ZVL: 0x52 });
  await k.ready;
  k.b.write('?V\r?ZV\r');
  await wait(100);
  k.b.write('VU\r');
  await wait(50);
  assert.equal(k.dev.state.MVL, 0x52, 'de 81 à 82 : permis');
  k.b.write('VU\r');
  await wait(50);
  assert.equal(k.dev.state.MVL, 0x52, 'au-delà de 82 : rien n\'est parti');
  k.b.write('ZU\r');
  await wait(50);
  assert.equal(k.dev.state.ZVL, 0x52, 'zone 2 : idem');
  k.b.write('VD\r');
  await wait(50);
  assert.equal(k.dev.state.MVL, 0x51);
  k.end();
});

test('sans fiche, les plafonds personnalisés sont aussi imposés aux compteurs bruts', async (t) => {
  const r = await open({ nri: false, state: { MVL: 62, ZVL: 62, ZPW: '01' }, cfg: { maxVolume: 121 } });
  t.after(() => stop(r));
  for (const name of ['volumeUp', 'z2VolUp']) {
    for (let i = 0; i < 4; i++) {
      const res = await r.post('/api/cmd', { name });
      assert.equal(res.body.skipped, true);
      await wait(50);
    }
  }
  assert.equal(r.eiscpDev.state.MVL, 62);
  assert.equal(r.eiscpDev.state.ZVL, 62);
  assert.ok(!r.frames.some((x) => ['MVLUP', 'ZVLUP'].includes(x)));
});

test('pas absent puis fiche valide, ni ancienne capture ni import ne peuvent doubler le niveau', async (t) => {
  const r = await open({ zones: { 1: { volstep: null } }, state: { MVL: 40 } });
  t.after(() => stop(r));
  const save = await r.post('/api/presets', { name: 'Soir', fields: ['volume', 'input'] });
  assert.equal(save.body.volumeSkipped, true);
  assert.equal(r.store.presets[0].data.volume, undefined);
  const old = { name: 'Ancien', data: { volume: 77, mute: false, z2: { volume: 39 } } };
  await r.post('/api/presets/import', { presets: [old] });
  const [recent, legacy] = r.store.presets;
  await r.post('/api/presets', { name: old.name, id: legacy.id, fields: ['volume','mute','z2'] });
  r.raws.at(-1).emit('data', frame('!1NRI' + toLatin1(nriXml()) + '\x1a\r\n'));
  await until(() => r.avr.state.volume === 37, 3000);
  for (const id of [recent.id, legacy.id]) {
    const res = await r.post(`/api/presets/${id}/apply`, {});
    assert.equal(res.body.volumeSkipped, true);
    assert.ok(!res.body.sent.some((x) => /(?:VL|ZV|MF)$/.test(x)));
    assert.equal(r.eiscpDev.state.MVL, 40);
  }
  await r.post('/api/presets', { name: 'Soir', id: recent.id, fields: ['volume'] });
  const after = await r.post(`/api/presets/${recent.id}/apply`, {});
  assert.deepEqual(after.body.sent, ['037VL']);
  assert.equal(r.eiscpDev.state.MVL, 40);
});
