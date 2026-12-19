'use strict';
// Amplis à jeu de commandes réduit (diagnostic d'un VSX-828) : ils accusent réception (« R ») de tout ce qu'ils ne
// connaissent pas. L'appli les reconnaît, écourte la lecture initiale et règle le volume pas à pas.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { createEngine } = require('../lib/engine');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };

function make(profile, intercept = () => null) {
  const dev = createDevice({ demo: true, profile });
  const written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      const lines = intercept(cmd) || dev.handle(cmd);
      // Rien à répondre : rien n'arrive (une trame vide passait pour une réponse)
      if (lines.length) setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 5);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5;
  return { avr, dev, written };
}
const synced = (avr) => until(() => avr.status === 'connected' && avr.state.model && !avr.lowQueue.length && !avr.timer);
const BASIC = ['?P', '?V', '?M', '?F', '?AP', '?ZV', '?ZS', '?Z2M', '?RGD', '?RGF'];

test('commandes réduites : reconnu aux accusés « R », la lecture initiale s\'arrête là', async () => {
  const { avr, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  const s = avr.state;
  assert.equal(s.limited, true);
  assert.equal(s.model, 'VSX-828');
  assert.deepEqual([s.power, s.volume, s.mute, s.input], [true, 91, false, '02']);
  assert.deepEqual([s.z2.power, s.z2.volume, s.z2.input], [false, 0, '02'], 'la zone 2 répond');
  assert.equal(s.mode, null, 'pas de mode d\'écoute : l\'ampli ne le dit pas');
  assert.equal(s.tuner.freq, null);
  assert.ok(written.length < 25, `lecture écourtée (${written.length} questions au lieu de plus de 200)`);
  assert.ok(!written.some((c) => c.startsWith('?RGB')), 'les noms d\'entrées ne sont pas demandés');
  avr.disconnect();
});

test('commandes réduites : une relecture ne pose que les questions connues, le diagnostic complet pose tout', async () => {
  const { avr, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  written.length = 0;
  avr.refresh(); await synced(avr);
  assert.deepEqual(written, BASIC, 'reconnexion : dix questions');
  written.length = 0;
  avr.refresh({ full: true }); await synced(avr);
  assert.ok(written.length > 200, 'diagnostic complet : toutes les questions, pour le rapport');
  for (const q of ['?RGC', '?RGF', '?GAP', '?GAH', '?ICA', '?SUM']) assert.ok(written.includes(q), `question d'exploration ${q}`);
  assert.equal(avr.state.limited, true);
  avr.disconnect();
});

test('commandes réduites : volume absolu accusé sans effet, réglage pas à pas', async () => {
  const { avr, dev, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  written.length = 0;
  // VSX-828 : connu pour refuser le volume absolu, les pas partent tout de suite
  avr.send('095VL');
  await until(() => dev.state.volume === 95);
  assert.ok(avr.isStepOnly());
  assert.deepEqual(written, ['VU', 'VU']);
  // Autre modèle du même genre, inconnu : la consigne part, revient avec un simple « R », et l'appli passe aux pas
  avr.state.model = 'VSX-999'; written.length = 0;
  assert.equal(avr.isStepOnly(), false);
  avr.send('097VL');
  await until(() => dev.state.volume === 97);
  assert.ok(avr.isStepOnly());
  assert.deepEqual(written, ['097VL', 'VU']);
  avr.disconnect();
});

test('commandes réduites : pas de questions de suivi après un changement d\'entrée', async () => {
  const { avr, dev, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  written.length = 0;
  avr.send('04FN');
  await until(() => dev.state.input === '04');
  await wait(1800);
  assert.deepEqual(written, ['04FN']);
  avr.disconnect();
});

test('ampli complet : jamais pris pour un ampli à commandes réduites', async () => {
  // Des touches de télécommande pressées pendant la lecture répondent « R » : sans conséquence
  const keys = make('fy11', (c) => (c === 'CUP' ? ['R'] : null));
  keys.avr.connect('x', 8102);
  await until(() => keys.avr.status === 'connected');
  for (let i = 0; i < 6; i++) keys.avr.send('CUP');
  await synced(keys.avr);
  assert.equal(keys.avr.state.limited, false);
  assert.ok(keys.avr.state.names['26'], 'la lecture est allée au bout');
  keys.avr.disconnect();
  // Un ampli qui dit son mode d'écoute reste complet, même si quelques questions reçoivent « R »
  const odd = make('fy11', (c) => (/^\?(BP|YV|ZT|Z3M|ZEP|HZV)$/.test(c) ? ['R'] : null));
  odd.avr.connect('x', 8102); await synced(odd.avr);
  assert.equal(odd.avr.state.limited, false);
  assert.equal(odd.avr.state.mode, '0010');
  odd.avr.disconnect();
});

test('allumage depuis la veille : un retour chariot seul réveille l\'ampli avant « PO »', async () => {
  const { avr, dev, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  avr.send('PF');
  await until(() => avr.state.power === false);
  await until(() => !avr.timer);
  written.length = 0;
  avr.send('PO');
  await until(() => avr.state.power === true && dev.state.power === true);
  assert.deepEqual(written.slice(0, 2), ['', 'PO']);
  // Ampli déjà allumé : pas de réveil
  await until(() => !avr.timer);
  written.length = 0;
  avr.send('PO');
  await until(() => written.length >= 1);
  assert.equal(written[0], 'PO');
  avr.disconnect();
});

test('famille VSX-1022 : « ?RGF » donne les entrées présentes', async () => {
  const { parseLine, mediaCommand } = require('../lib/protocol');
  // Réponse relevée sur un VSX-1022, avec la liste d'entrées que son propriétaire en a tirée
  const ev = parseLine('RGF0110112000100002020000000100000001000010010011110100000000000000');
  assert.equal(ev.path, 'inputsPresent');
  assert.deepEqual(ev.value, ['01', '02', '04', '05', '06', '10', '15', '17', '25', '33', '38', '41', '44', '45', '46', '47', '49']);
  const { avr } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  assert.deepEqual(avr.state.inputsPresent, ['01', '02', '04', '05', '06', '10', '15', '17', '25', '33', '38', '44', '45', '49']);
  avr.disconnect();
  // Ampli qui ne connaît pas la question : simple « R », la liste reste inconnue et rien ne casse
  const mute = make('limited', (c) => (c === '?RGF' ? ['R'] : null));
  mute.avr.connect('x', 8102); await synced(mute.avr);
  assert.equal(mute.avr.state.limited, true);
  assert.equal(mute.avr.state.inputsPresent, null);
  mute.avr.disconnect();
  // Touches de lecture : « PB » sur ces amplis pour le réseau et l'USB, familles habituelles ailleurs
  assert.equal(mediaCommand('38', 'play', true), '10PB');
  assert.equal(mediaCommand('17', 'next', true), '13PB');
  assert.equal(mediaCommand('44', 'stop', true), '20PB');
  assert.equal(mediaCommand('38', 'ff', true), null, 'pas d\'avance rapide dans ce jeu de touches');
  assert.equal(mediaCommand('33', 'play', true), '10BT');
  assert.equal(mediaCommand('38', 'play'), '10NW');
  assert.equal(mediaCommand('17', 'next', false), '04IP');
});

test('pas de 1 dB : le réglage s\'arrête sous la cible, le plafond n\'est jamais franchi', async () => {
  const { avr, dev, written } = make('limited');
  avr.connect('x', 8102); await synced(avr);
  assert.equal(avr.state.volumeStep, 2, 'famille connue : pas de 1 dB supposé dès la connexion');
  written.length = 0;
  avr.send('096VL');   // 91 -> 96 : deux pas de 2, puis arrêt à 95 plutôt que 97
  await until(() => dev.state.volume === 95);
  await wait(300);
  assert.deepEqual(written, ['VU', 'VU']);
  assert.equal(dev.state.volume, 95);
  avr.send('096VL'); await wait(300);
  assert.deepEqual(written, ['VU', 'VU'], 'à un demi-pas de la cible : rien ne part');
  // Plafond du moteur : à 95 avec un plafond de 96, un « + » de 2 unités le dépasserait
  let config = { maxVolume: 96 };
  const engine = createEngine({ avr, identifyFn: async () => null, discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  assert.equal((await engine.handle('POST', '/api/cmd', { name: 'volumeUp' })).status, 400);
  config = { maxVolume: 97 };
  assert.equal((await engine.handle('POST', '/api/cmd', { name: 'volumeUp' })).status, 200);
  await until(() => dev.state.volume === 97);
  // Même règle côté interface, pour ne pas envoyer un pas que le moteur refuserait
  const Zones = require('../public/zones');
  assert.equal(Zones.stepBlocked('volumeUp', { volume: 95, volumeStep: 2 }, { maxVolume: 96 }), true);
  assert.equal(Zones.stepBlocked('volumeUp', { volume: 95, volumeStep: 2 }, { maxVolume: 97 }), false);
  assert.equal(Zones.stepBlocked('volumeUp', { volume: 95 }, { maxVolume: 96 }), false);
  avr.disconnect();
  // Ampli de la famille dont un pas vaut une seule unité : la taille est relue sur le premier écho, la cible est atteinte
  let d1;
  const one = make('limited', (c) => {
    if (c !== 'VU' && c !== 'VD') return null;
    d1.state.volume += c === 'VU' ? 1 : -1;
    return [`VOL${String(d1.state.volume).padStart(3, '0')}`];
  });
  d1 = one.dev;
  one.avr.connect('x', 8102); await synced(one.avr);
  one.written.length = 0;
  one.avr.send('094VL');
  await until(() => d1.state.volume === 94);
  await wait(300);
  assert.equal(one.avr.state.volumeStep, 1);
  assert.deepEqual(one.written, ['VU', 'VU', 'VU']);
  one.avr.disconnect();
});

test('VSX-827 simulé : commandes réduites sans zone 2, « PWR2 » en veille', async () => {
  const { avr, dev, written } = make('limited12');
  avr.connect('x', 8102); await synced(avr);
  const s = avr.state;
  assert.equal(s.limited, true);
  assert.equal(s.model, 'VSX-827');
  assert.equal(s.z2.power, null, 'pas de zone 2 : l\'écran Zones ne s\'affiche pas');
  assert.ok(avr.isStepOnly());
  assert.ok(s.inputsPresent.includes('41') && !s.inputsPresent.includes('19'));
  avr.send('PF');
  await until(() => s.power === false);
  assert.equal(dev.handle('?P')[0], 'PWR2');
  await until(() => !avr.timer);
  written.length = 0;
  avr.send('PO');
  await until(() => s.power === true);
  assert.deepEqual(written.slice(0, 2), ['', 'PO']);
  avr.disconnect();
});

// Micro-chaîne réseau XC-HM72 (rapports du 19 décembre) : marche, volume, sourdine, entrée et modèle répondent ; tout le
// reste reste muet, sans « R » ni « E04 ». Lue comme un ampli complet, sa lecture de 235 questions repartait à chaque
// connexion et l'appli redemandait le mode d'écoute en boucle.
const SILENT_DEVICE = (c) => (/^\?(P|V|M|F|RGD)$/.test(c) ? (c === '?RGD' ? ['RGD<001><XC-HM72/SYXE8><E0>'] : null) : c.startsWith('?') ? [] : null);

test('commandes réduites : un appareil muet à presque tout est reconnu (XC-HM72)', async () => {
  const { avr, written } = make('limited', SILENT_DEVICE);
  avr.probeMs = 2000; avr.silentMs = 400;
  avr.connect('x', 8102);
  await until(() => avr.state.limited || avr.readDone, 10000);
  assert.equal(avr.state.limited, true, 'reconnu malgré l\'absence de « R »');
  assert.equal(avr.status, 'connected', 'la liaison reste ouverte');
  await synced(avr);
  assert.equal(avr.state.model, 'XC-HM72');
  assert.equal(avr.state.mode, null);
  written.length = 0;
  avr.refresh(); await synced(avr);
  // (plus un « ?P » de contrôle si le silence dure : l'appareil ne répond pas aux questions de zone 2)
  assert.deepEqual(written.filter((c, i) => i < BASIC.length || c !== '?P'), BASIC, 'reconnexion : dix questions seulement');
  avr.disconnect();
});

test('commandes réduites : une liaison muette n\'est pas prise pour un appareil réduit', async () => {
  // Après l'entrée, plus rien du tout (ni « ?P ») : c'est la liaison qui est morte, pas l'appareil qui se tait
  let dead = false;
  const { avr } = make('fy11', (c) => { if (c === '?F') { dead = true; return null; } return dead ? [] : null; });
  avr.probeMs = 300; avr.silentMs = 200;
  let links = 0; avr.on('link', () => links++);
  avr.connect('x', 8102);
  await until(() => dead);
  const first = links;
  await until(() => links > first || avr.state.limited, 15000);
  assert.equal(avr.state.limited, false);
  avr.disconnect();
});
