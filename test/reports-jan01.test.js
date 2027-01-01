'use strict';
// Rapports du 31 décembre et du 1er janvier.
const test = require('./_together');
const assert = require('node:assert/strict');
const { CMD } = require('../lib/protocol');
const { rig, stop, wait, until } = require('./_rig');

// VSX-924 : « 1RGB24Chrome » → E04. Le nom se place avant la commande, le numéro d'entrée la termine : même ordre que
// dans l'ancienne télécommande de Pioneer (modèle « 1RGB%02d ») et dans aiopioneer.
test('renommer une entrée : le nom avant la commande, le numéro à la fin', () => {
  assert.equal(CMD.inputRename('24', 'Chrome'), 'Chrome1RGB24');
  assert.equal(CMD.inputRenameReset('24'), '0RGB24');
});
test('renommer une entrée : commande comprise par l\'ampli, nouveau nom relu, puis nom d\'origine', async () => {
  const a = rig({ profile: 'modern', reply: (c, l) => (/^1RGB\d\d./.test(c) ? ['E04'] : l) });
  a.avr.connect('x', 8102); await a.synced();
  const before = a.avr.state.names['05'];
  assert.equal((await a.post('/api/rename', { id: '05', name: 'PS5 1' })).status, 200);
  await until(() => a.avr.state.names['05'] === 'PS5 1', 5000);
  assert.ok(a.written.includes('PS5 11RGB05'), a.written.slice(-4).join(' '));
  await a.post('/api/rename', { id: '05', reset: true });
  await until(() => a.avr.state.names['05'] === before, 5000);
  stop(a);
});
test('nom refusé par l\'ampli : le journal le dit en clair', () => {
  const { rejectedWhat } = require('../public/journal.js');
  for (const cmd of ['Chrome1RGB24', '?1RGB24', '0RGB24']) assert.deepEqual(rejectedWhat({ cmd, code: 'E04' }), { label: 'Noms des entrées' }, cmd);
  assert.deepEqual(rejectedWhat({ cmd: '?RGB24', code: 'E06' }), { skip: true }, 'une question de fond reste muette');
});

// SC-LX58, SC-LX59, SC-LX88, VSX-922, VSX-923 : enceintes que l'installation n'a pas, lues à 0 dB mais sourdes à
// l'écriture. Elles étaient toutes réécrites à chaque enceinte essayée (jusqu'à 21 fois chacune), devant la suite.
const ABSENT = ['SBL', 'SBR', 'LH_', 'RH_', 'LW_', 'RW_', 'TML', 'TMR', 'TRL', 'TRR', 'SW2'];
const deaf = (c, l) => { const m = /^(\?)?([A-Z0-9_]{3})(\d\d)?CLV$/.exec(c); return m && ABSENT.includes(m[2]) ? (m[1] ? [`CLV${m[2]}50`] : []) : l; };
const quiet = (a) => until(() => !a.avr.queue.length && !a.avr.timer, 15000);
const writesTo = (list, ch) => list.filter((c) => new RegExp(`^${ch}\\d\\dCLV$`).test(c));
test('écoute enceinte par enceinte : les enceintes qui ne répondent jamais ne sont plus réécrites, sauf au retour', async () => {
  const a = rig({ profile: 'modern', reply: deaf });
  a.avr.connect('x', 8102); await a.synced();
  const steps = [];
  for (const index of [0, 1, 2, 3]) {
    const from = a.written.length;
    assert.equal((await a.post('/api/solo', { index })).status, 200);
    await wait(4300); await quiet(a);
    steps.push(a.written.slice(from));
  }
  for (const ch of ABSENT) {
    assert.ok(writesTo(steps[0], ch).length, `${ch} : essayée au premier passage`);
    assert.equal(writesTo(steps[3], ch).length, 0, `${ch} : plus réécrite`);
  }
  assert.deepEqual([writesTo(steps[3], 'SL_'), writesTo(steps[3], 'R__')], [['SL_50CLV'], ['R__26CLV']], 'les vraies enceintes suivent');
  const from = a.written.length;
  await a.post('/api/solo', { restore: true });
  await until(() => !a.avr.state.soloRestoring && !a.store.cfg.soloBackup, 20000);
  for (const ch of ABSENT) assert.ok(writesTo(a.written.slice(from), ch).includes(`${ch}50CLV`), `${ch} : remise comme les autres`);
  stop(a);
});
test('enceinte muette choisie pour l\'écoute : elle est bien écrite', async () => {
  const a = rig({ profile: 'modern', reply: deaf });
  a.avr.connect('x', 8102); await a.synced();
  for (const index of [0, 1, 2]) { await a.post('/api/solo', { index }); await wait(4300); await quiet(a); }
  const from = a.written.length, i = require('../lib/protocol').CHANNELS.indexOf('SBL');
  a.avr.state.levels[i] = 40;   // l'ampli la dit à un autre niveau que celui demandé
  await a.post('/api/solo', { index: i }); await quiet(a);
  assert.ok(writesTo(a.written.slice(from), 'SBL').length);
  await a.post('/api/solo', { restore: true }); stop(a);
});
test('enceintes choisies coup sur coup : une vraie enceinte n\'est jamais prise pour une muette', async () => {
  const a = rig({ profile: 'modern', reply: deaf });
  a.avr.connect('x', 8102); await a.synced();
  for (let n = 0; n < 3; n++) {
    await a.post('/api/solo', { index: 0 }); await wait(200);
    await a.post('/api/solo', { index: 1 }); await wait(4300); await quiet(a);
  }
  const from = a.written.length;
  await a.post('/api/solo', { index: 2 }); await quiet(a);
  assert.ok(writesTo(a.written.slice(from), 'C__').includes('C__26CLV'), 'la centrale redescend');
  await a.post('/api/solo', { restore: true }); stop(a);
});
test('enceinte réelle dont l\'écriture est refusée une fois : réécrite à l\'essai suivant', async () => {
  let refuse = false;
  const a = rig({ profile: 'modern', reply: (c, l) => (refuse && /^SR_\d\dCLV$/.test(c) ? ['E02'] : refuse && c === '?SR_CLV' ? ['CLVSR_50'] : l) });
  a.avr.connect('x', 8102); await a.synced();
  refuse = true; await a.post('/api/solo', { index: 0 }); await wait(4300); await quiet(a); refuse = false;
  const from = a.written.length;
  await a.post('/api/solo', { index: 1 }); await quiet(a);
  assert.ok(writesTo(a.written.slice(from), 'SR_').includes('SR_26CLV'));
  await a.post('/api/solo', { restore: true }); stop(a);
});
