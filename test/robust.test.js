'use strict';
// Robustesse face aux réponses d'erreur de l'ampli (B00, E02, E04) et encodages vérifiés sur les documents Pioneer.
const test = require('./_together');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { CMD, parseLine } = require('../lib/protocol');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };

// Récepteur simulé en mémoire ; intercept(cmd) peut remplacer la réponse (null = comportement normal),
// delay(cmd, lignes) donne le temps de réponse. `volumes` : volume de l'ampli après chaque commande reçue.
function make(profile, intercept = () => null, delay = () => 5) {
  const dev = createDevice({ demo: true, profile });
  const written = [], volumes = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      const lines = intercept(cmd) || dev.handle(cmd);
      volumes.push(dev.state.volume);
      setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), delay(cmd, lines));
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5;
  return { avr, dev, written, volumes };
}
const synced = (avr, ms) => until(() => avr.status === 'connected' && avr.state.model && !avr.lowQueue.length && !avr.timer, ms);

test('B00 / E02 : la commande est renvoyée, puis acceptée', async () => {
  let busy = 2;
  const { avr, dev, written } = make('fy11', (c) => (c === '19FN' && busy-- > 0 ? ['B00'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('19FN');
  await until(() => dev.state.input === '19', 6000);
  assert.equal(written.filter((c) => c === '19FN').length, 3);
  assert.deepEqual(rejected, []);
  avr.disconnect();
});

test('E04 : refus signalé, sans nouvel essai ; une bascule (VU) n\'est jamais renvoyée', async () => {
  const { avr, written } = make('fy11', (c) => (c === '1ZZZ' || c === 'VU' ? ['E04'] : null));
  avr.connect('x', 23); await synced(avr);
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.send('1ZZZ'); await until(() => rejected.length === 1);
  assert.deepEqual(rejected[0], { cmd: '1ZZZ', code: 'E04' });
  avr.send('VU'); await until(() => rejected.length === 2);
  await wait(300);
  assert.equal(written.filter((c) => c === 'VU').length, 1);
  avr.disconnect();
});

test('volume absolu refusé (VSX-S510, VSX-528) : bascule en pas à pas jusqu\'à la cible', async () => {
  const { avr, dev, written } = make('fy11', (c) => (/^\d{3}VL$/.test(c) ? ['E04'] : null));
  avr.connect('x', 23); await synced(avr);
  const start = avr.state.volume;
  avr.send(CMD.volumeSet(start + 10));
  await until(() => avr.state.volume >= start + 10);
  assert.equal(avr.isStepOnly(), true);
  assert.ok(written.filter((c) => c === 'VU').length >= 5);
  avr.send(CMD.volumeSet(start)); await until(() => avr.state.volume <= start);
  assert.equal(written.filter((c) => /^\d{3}VL$/.test(c)).length, 2, 'un refus, sa confirmation, puis plus de VL');
  assert.equal(dev.state.volume, avr.state.volume);
  avr.disconnect();
});

// Relevé sur un VSX-921 (qui accepte « VL ») : après une connexion où l'ampli n'avait pas répondu tout de suite, l'appli
// réglait le volume pas à pas, et le curseur l'a fait monter de −59 à −11 dB par salves de « VU ».
test('volume : une erreur isolée après une consigne ne fait pas passer au réglage pas à pas', async () => {
  let once = 1;
  const { avr, dev, written } = make('fy11', (c) => (/^\d{3}VL$/.test(c) && once-- > 0 ? ['E04'] : null));
  avr.connect('x', 23); await synced(avr);
  const stepOnly = []; avr.on('stepOnly', () => stepOnly.push(1));
  const start = avr.state.volume;
  avr.send(CMD.volumeSet(start + 10));
  await until(() => dev.state.volume === start + 10, 3000);
  assert.equal(avr.isStepOnly(), false);
  assert.deepEqual(stepOnly, []);
  assert.equal(written.filter((c) => c === 'VU').length, 0);
  avr.disconnect();
});

test('réponse tardive à une question de fond : elle n\'est pas attribuée à la commande suivante de l\'utilisateur', async () => {
  // Les « E04 » des questions que le modèle ne connaît pas arrivent après le délai entre deux commandes ; à chaque
  // fois, l'utilisateur envoie une commande juste derrière (volume ou entrée, en alternance).
  let n = 0, user = null;
  const { avr } = make('fy11', () => null, (cmd, lines) => {
    if (!cmd.startsWith('?') || !lines.includes('E04')) return 2;
    if (user && n < 8) setTimeout(() => avr.send(user[n++ % 2]), 1);
    return 40;
  });
  const rejected = []; avr.on('rejected', (r) => rejected.push(r));
  avr.connect('x', 23);
  await until(() => avr.state.volume != null && avr.state.input != null);
  user = [CMD.volumeSet(avr.state.volume - 1), `${avr.state.input}FN`];
  await synced(avr, 25000);   // lecture ralentie par les réponses tardives : environ 8 s
  assert.equal(n, 8, 'huit commandes envoyées derrière une question à réponse tardive');
  assert.deepEqual(rejected, []);
  assert.equal(avr.isStepOnly(), false);
  avr.disconnect();
});

test('pas à pas : un curseur déplacé pendant une lecture ne fait jamais dépasser la cible', async () => {
  const { avr, dev, volumes } = make('fy11', (c) => (/^\d{3}VL$/.test(c) ? ['E04'] : null));
  avr.connect('x', 23); await synced(avr);
  avr.send(CMD.volumeSet(avr.state.volume - 2));
  await until(() => avr.isStepOnly() && !avr.stepping && !avr.queue.length, 4000);
  avr.refresh();   // lecture en cours : les pas alternent avec les questions de fond
  const from = dev.state.volume; let target = from;
  volumes.length = 0;
  for (let i = 0; i < 20; i++) { target = from + i + 1; avr.send(CMD.volumeSet(target)); await wait(15); }
  await until(() => !avr.stepping && !avr.queue.length, 15000);
  await wait(150);
  assert.ok(Math.max(...volumes) <= target, `volume monté à ${Math.max(...volumes)} pour une cible de ${target}`);
  assert.ok(dev.state.volume >= target - 2, `arrêt à ${dev.state.volume}, cible ${target}`);
  // Retour : jamais sous la cible non plus
  volumes.length = 0;
  for (let i = 0; i < 10; i++) { target = from + 20 - 2 * (i + 1); avr.send(CMD.volumeSet(target)); await wait(15); }
  await until(() => !avr.stepping && !avr.queue.length, 15000);
  await wait(150);
  assert.ok(Math.min(...volumes) >= target, `volume descendu à ${Math.min(...volumes)} pour une cible de ${target}`);
  avr.disconnect();
});

// Relevé sur un VSX-921 : aucune réponse aux 31 premières questions après la connexion. Zone 2, égaliseur et état des
// canaux restaient inconnus (écran Zones absent, égaliseur et point d'écoute sans effet), le volume aussi.
test('ampli muet juste après la connexion : la lecture attend sa première réponse, puis rien ne manque', async () => {
  let t0 = 0;
  const { avr, written } = make('fy11', () => { t0 ||= Date.now(); return Date.now() - t0 < 400 ? [] : null; });
  avr.helloMs = 60;
  avr.connect('x', 23); await synced(avr);
  const s = avr.state;
  assert.equal(s.power, true);
  assert.ok(s.volume != null && s.input && s.mode, 'marche, volume, entrée, mode');
  assert.ok(s.z2.power != null, 'zone 2');
  assert.ok(s.eq, 'égaliseur'); assert.ok(s.audio, 'état des canaux'); assert.ok(s.levels, 'niveaux');
  assert.notEqual(s.params.ATH, undefined, 'réglages audio');
  // Pendant le silence, seule la première question est reposée
  const silent = written.slice(0, written.findIndex((c) => c !== '?P'));
  assert.ok(silent.length >= 3 && silent.length <= 9, `« ?P » répété ${silent.length} fois`);
  avr.disconnect();
});

test('nouvelle connexion : rien n\'est gardé de l\'état précédent, le volume est inconnu tant que l\'ampli ne l\'a pas redit', async () => {
  const { avr } = make('fy11');
  avr.connect('x', 23); await synced(avr);
  assert.ok(avr.state.volume != null);
  // Coupure puis reconnexion automatique : le reste de l'état est conservé, pas le volume
  let seen = []; avr.on('state', (s) => seen.push(s.volume));
  avr.sock.destroy();
  await until(() => avr.status === 'connected' && avr.state.volume != null && seen.includes(null), 10000);
  assert.ok(seen.slice(seen.indexOf(null)).some((v) => v != null), 'volume inconnu, puis relu');
  assert.ok(avr.state.model, 'le modèle reste connu');
  // Connexion demandée (autre ampli, bouton Reconnecter) : l'interface reçoit tout de suite un état vide
  await synced(avr);
  seen = [];
  const models = []; avr.on('state', (s) => models.push(s.model));
  avr.connect('x', 23);
  assert.equal(models[0], null);
  assert.equal(seen[0], null);
  await synced(avr);
  avr.disconnect();
});

test('ampli muet plus longtemps que l\'attente : la lecture est refaite une fois qu\'il répond', async () => {
  let t0 = 0;
  const { avr } = make('fy11', () => { t0 ||= Date.now(); return Date.now() - t0 < 600 ? [] : null; });
  avr.helloMs = 15;
  avr.connect('x', 23);
  await until(() => avr.state.power === true && avr.state.z2.power != null && avr.state.eq && avr.state.audio && avr.state.params.ATH !== undefined, 15000);
  await synced(avr);
  avr.disconnect();
});

test('niveaux CLV : 50 = 0 dB et codes de canaux LH_/RH_ (documents FY14/FY16)', () => {
  assert.equal(CMD.clvSet('FL', 50), 'L__50CLV');
  assert.equal(CMD.clvSet('FHL', 52), 'LH_52CLV');
  assert.equal(CMD.clvSet('FWR', 26), 'RW_26CLV');
  assert.deepEqual(parseLine('CLVC__72').value, { ch: 'C', unit: 72 });
  assert.deepEqual(parseLine('CLVSW148').value, { ch: 'SW', unit: 48 });
});

test('vidéo : la démo accepte les codes documentés (résolution sur 2 chiffres)', async () => {
  const { avr } = make('fy11');
  avr.connect('x', 23); await synced(avr);
  await until(() => avr.state.video.C !== undefined);
  avr.send('06VTC'); await until(() => +avr.state.video.C === 6);
  avr.send('2VTD'); await until(() => +avr.state.video.D === 2);
  avr.disconnect();
});

test('HDZone (SC-LX79) : alimentation, volume (réponse XV), entrée, sourdine', async () => {
  const { avr } = make('modern');
  avr.connect('x', 23); await synced(avr);
  await until(() => avr.state.hdz.power === false);
  avr.send(CMD.hdzPowerOn); avr.send(CMD.hdzVolSet(40)); avr.send(CMD.hdzInputSet('19')); avr.send(CMD.hdzMuteOn);
  await until(() => avr.state.hdz.power && avr.state.hdz.volume === 40 && avr.state.hdz.input === '19' && avr.state.hdz.mute);
  assert.deepEqual(parseLine('HZV25'), { path: 'hdz.volume', value: 25 });
  avr.disconnect();
});

test('lecture : la famille de commande suit la source (réseau NW, iPod/USB IP, Bluetooth BT)', () => {
  const { mediaCommand } = require('../lib/protocol');
  assert.equal(mediaCommand('38', 'play'), '10NW');
  assert.equal(mediaCommand('53', 'next'), '13NW');
  assert.equal(mediaCommand('17', 'pause'), '01IP');
  assert.equal(mediaCommand('33', 'stop'), '12BT');
  assert.equal(mediaCommand('19', 'play'), null, 'pas de lecture sur une entrée HDMI');
});

test('modes d\'écoute : noms et liste propres au VSX-930, modes absents du SC-LX79', () => {
  const { MODE_RULES } = require('../lib/protocol');
  const rule = (m) => MODE_RULES.models.find((r) => new RegExp(r.re).test(m)) || {};
  assert.equal(rule('VSX-930').names['0040'], 'Dolby Surround');
  assert.ok(rule('VSX-930').only.includes('0100'));
  assert.ok(rule('SC-LX79').off.includes('0004'));
  assert.ok(rule('VSX-923').off.includes('0201'));
  assert.deepEqual(rule('VSX-1021'), {});
  assert.deepEqual(rule('VSX-921').off, ['0037', '0038', '0039', '0200'], 'refusés par un VSX-921 réel (E06)');
  assert.ok(MODE_RULES.twoCh.includes('0013') && MODE_RULES.multi.includes('0022'));
});

test('LFE ATT (ATM) : 1 chiffre en 2011, 2 chiffres (50 = coupé) à partir de FY14', () => {
  const { newState, applyEvent, paramCommand } = require('../lib/protocol');
  const s = newState();
  applyEvent(s, parseLine('ATM2'));
  assert.equal(s.params.ATM, 2); assert.equal(paramCommand('ATM', 5, s.wide), '5ATM');
  applyEvent(s, parseLine('ATM50'));
  assert.equal(s.params.ATM, 5, '50 = coupé'); assert.equal(paramCommand('ATM', 1, s.wide), '05ATM');
});

test('niveau d\'entrée (ILA), pas AM (SUQ) et sortie audio détaillée (AST long)', async () => {
  const { avr } = make('modern');
  avr.connect('x', 23); await synced(avr);
  await until(() => avr.state.inputLevels['25'] === 50 && avr.state.tuner.amStep === 9);
  avr.send(CMD.inputLevelSet(['25', 56])); await until(() => avr.state.inputLevels['25'] === 56);
  assert.equal(CMD.inputLevelSet(['25', 99]), '2574ILA', 'borné à +12 dB');
  assert.equal(avr.state.audio.outFreq, '04'); assert.equal(avr.state.audio.outBits, 24);
  avr.disconnect();
});

test('premières questions sans réponse (ampli qui sort de veille) : reposées en fin de lecture', async () => {
  let lost = 0;
  // Les 5 premières questions de base se perdent, comme constaté sur un VSX-921
  const { avr } = make('fy11', (c) => (['?P', '?V', '?M', '?F', '?S'].includes(c) && lost++ < 5 ? [] : null));
  avr.connect('x', 23);
  await until(() => avr.state.power === true && avr.state.volume != null && avr.state.input != null && avr.state.mode != null, 8000);
  avr.disconnect();
});

test('consigne perdue (ampli occupé) : renvoyée ; une consigne plus récente du même réglage n\'est pas écrasée', async () => {
  let drop = 1;
  const { avr, dev, written } = make('mid', (c) => (c === 'C__32CLV' && drop-- > 0 ? [] : null));
  avr.connect('x', 23); await synced(avr);
  avr.send('C__32CLV');
  await until(() => dev.state.levels?.[1] === 32 || avr.state.levels?.[1] === 32, 5000);
  assert.equal(written.filter((c) => c === 'C__32CLV').length, 2);
  // Deux valeurs successives, la première perdue : seule la dernière doit rester
  drop = 1;
  avr.send('C__32CLV'); avr.send('C__36CLV');
  await wait(1800);
  assert.equal(avr.state.levels[1], 36);
  assert.equal(written.filter((c) => c === 'C__32CLV').length, 3);
  avr.disconnect();
});

test('menu des réglages audio ouvert (APA) : les niveaux de canal attendent, le volume passe tout de suite', async () => {
  let apaAt = 0;
  const { avr, dev, written } = make('mid', (c) => {
    if (/^\dATH$/.test(c)) { apaAt = Date.now(); return ['APA', `ATH${c[0]}`]; }
    // Comme le VSX-921 : niveau ignoré tant que le menu reste affiché
    if (/CLV$/.test(c) && !c.startsWith('?') && Date.now() - apaAt < 10000) return [];
    return null;
  });
  avr.connect('x', 23); await synced(avr);
  avr.send('0ATH'); await until(() => avr.apaAt);
  avr.send('C__32CLV');
  const v = avr.state.volume; avr.send(`${String(v - 1).padStart(3, '0')}VL`);
  await until(() => avr.state.volume === v - 1, 1500);
  assert.equal(written.includes('C__32CLV'), false);
  await until(() => avr.state.levels?.[1] === 32, 14000);
  assert.equal(written.filter((c) => c === 'C__32CLV').length, 1);
  avr.disconnect();
});
