'use strict';
// Revue du 13 décembre 2026 (deux relectures externes, chaque point vérifié puis reproduit) : défauts du moteur.
// Le vrai moteur et la vraie liaison tournent ici sur un faux ampli en mémoire (test/_rig.js).
const test = require('./_together');
const assert = require('node:assert/strict');
const { rig, stop, wait, until, createDevice } = require('./_rig');
const { CHANNELS } = require('../lib/protocol');

const ch = (name) => CHANNELS.indexOf(name);
const newStore = () => ({ cfg: { commandDelay: 30, host: 'x', port: 8102 } });
// Première session : connexion, lecture complète, lecture gardée sur le téléphone
async function firstRun(dev, store) {
  const a = rig({ dev, store });
  a.avr.connect('x', 8102); await a.synced();
  await until(() => !!store.cfg.cache && !store.cfg.cache.remaining, 8000);
  return a;
}
// Relance de l'appli : même configuration gardée, même ampli
async function relaunch(dev, store) {
  const b = rig({ dev, store });
  b.avr.connect('x', 8102); await b.synced(); await wait(300);
  return b;
}

// ---------- Lecture gardée d'un lancement à l'autre ----------

test('relance : un réglage changé dans l\'appli après la lecture complète est retrouvé', async () => {
  // La lecture gardée n'était écrite qu'à la fin de la lecture complète : pendant un jour, l'appli relancée réaffichait
  // les niveaux et les options de ce moment-là, pas ceux réglés depuis.
  const dev = createDevice({ demo: true, profile: 'fy11' }), store = newStore();
  const a = await firstRun(dev, store);
  const lv = [...a.avr.state.levels]; lv[ch('FL')] = 58;
  await a.post('/api/levels', { values: lv }); await a.post('/api/set', { code: 'ATH', value: '3' });
  await until(() => dev.state.levels[ch('FL')] === 58 && a.avr.state.params.ATH === 3, 5000);
  a.engine.flushCache();   // l'appli passe en arrière-plan, puis Android la ferme
  stop(a);
  const b = await relaunch(dev, store);
  assert.equal(b.avr.state.levels[ch('FL')], 58, 'niveau réglé pendant la session précédente');
  assert.equal(b.avr.state.params.ATH, 3);
  stop(b);
});

test('relance : niveaux et égaliseur changés sur l\'ampli entre-temps sont relus avant toute écriture', async () => {
  // Sur les amplis à bloc de niveaux (VSX-921/1021), bouger une enceinte réécrit tout le bloc : parti de valeurs
  // périmées, il remettait les autres enceintes à leurs anciens niveaux (calibrage MCACC refait, télécommande).
  const dev = createDevice({ demo: true, profile: 'fy11' }), store = newStore();
  const a = await firstRun(dev, store);
  stop(a);
  dev.state.levels[ch('FL')] = 60; dev.state.eq[3] = 56;   // réglés sur l'ampli lui-même, appli fermée
  const b = await relaunch(dev, store);
  assert.equal(b.avr.state.levels[ch('FL')], 60);
  assert.equal(b.avr.state.eq[3], 56);
  const lv = [...b.avr.state.levels]; lv[ch('C')] = 52;   // ce qu'envoie le curseur du centre
  await b.post('/api/levels', { values: lv });
  await until(() => dev.state.levels[ch('C')] === 52, 5000);
  assert.equal(dev.state.levels[ch('FL')], 60, 'l\'avant gauche garde le niveau réglé sur l\'ampli');
  // La relance reste courte : état courant, niveaux, égaliseur ; pas de relecture des noms d'entrées ni des réglages
  const asked = b.written.filter((c) => c.startsWith('?'));
  assert.ok(asked.length < 20, `questions posées : ${asked.join(' ')}`);
  stop(b);
});

test('lecture gardée : elle suit un réglage en 2 s sans attendre l\'arrière-plan, et garde son âge', async () => {
  const dev = createDevice({ demo: true, profile: 'fy11' }), store = newStore();
  const a = await firstRun(dev, store);
  const at = store.cfg.cache.at;
  const before = JSON.stringify(store.cfg.cache.state.params);
  await a.post('/api/set', { code: 'ATH', value: '3' });
  await until(() => store.cfg.cache.state.params.ATH === 3, 6000);
  assert.notEqual(JSON.stringify(store.cfg.cache.state.params), before);
  assert.equal(store.cfg.cache.at, at, 'au bout d\'un jour après la lecture complète, tout est relu');
  // L'afficheur et le volume bougent tout seuls : ils ne font pas réécrire la configuration
  const kept = store.cfg.cache;
  a.sock().emit('data', 'VOL101\r\nFL022020414243\r\n'); await wait(2600);
  assert.equal(store.cfg.cache, kept, 'aucune écriture pour un volume ou un afficheur');
  stop(a);
});

// ---------- Niveaux par enceinte des amplis récents (commande CLV) ----------

// Ampli récent sans Atmos (SC-LX87, VSX-830, VSX-923 des rapports reçus) : il refuse les questions sur les enceintes de
// plafond et le second caisson. trims : niveaux réglés sur l'ampli. lost : questions restées sans réponse.
const NO_ATMOS = ['?TMLCLV', '?TMRCLV', '?TRLCLV', '?TRRCLV', '?SW2CLV'];
function clvReceiver({ trims = {}, lost = [] } = {}) {
  const dev = createDevice({ demo: true, profile: 'mid' });
  for (const [c, v] of Object.entries(trims)) dev.state.clv[ch(c)] = v;
  const reply = (cmd, lines) => (lost.includes(cmd) ? [] : NO_ATMOS.includes(cmd) ? ['E06'] : lines);
  return { dev, reply };
}
const TRIMS = { FL: 54, SL: 60, SR: 60, SW: 44 };

test('niveaux par enceinte : une enceinte que l\'ampli n\'a pas donnée reste inconnue, pas à 0 dB', async () => {
  // La première réponse créait la liste entière à 0 dB : une enceinte jamais lue (réponse perdue, enceinte que le
  // modèle n'a pas) passait pour réglée à 0 dB, et tout ce qui écrit les niveaux partait de cette valeur inventée.
  const { dev, reply } = clvReceiver({ trims: TRIMS, lost: ['?SL_CLV'] });
  const a = rig({ dev, reply, store: newStore() });
  a.avr.connect('x', 8102); await a.synced();
  const lv = a.avr.state.levels;
  assert.equal(lv[ch('FL')], 54);
  assert.equal(lv[ch('SL')], null, 'réponse perdue');
  assert.deepEqual(['TML', 'TMR', 'TRL', 'TRR', 'SW2', 'SB'].map((c) => lv[ch(c)]), [null, null, null, null, null, null], 'enceintes que ce modèle n\'a pas');
  stop(a);
});

test('Solo : une enceinte au niveau inconnu n\'est ni baissée ni réécrite', async () => {
  const { dev, reply } = clvReceiver({ trims: TRIMS, lost: ['?SL_CLV'] });
  const a = rig({ dev, reply, store: newStore() });
  a.avr.connect('x', 8102); await a.synced();
  assert.equal((await a.post('/api/solo', { index: ch('FL') })).status, 200);
  await until(() => dev.state.clv[ch('SR')] === 26, 5000);
  await until(() => !a.avr.queue.length, 5000); await wait(200);
  assert.equal(dev.state.clv[ch('SL')], 60, 'pendant le Solo : pas touchée');
  assert.equal(a.written.some((c) => /^(TML|TMR|TRL|TRR|SW2|undefined)\d\dCLV$/.test(c)), false, 'rien d\'écrit aux enceintes absentes');
  await a.post('/api/solo', { restore: true });
  await until(() => dev.state.clv[ch('SR')] === 60 && dev.state.clv[ch('SW')] === 44, 5000);
  assert.equal(dev.state.clv[ch('SL')], 60, 'après le Solo : niveau d\'origine intact');
  stop(a);
});

test('« Tous à 0 dB » : seules les enceintes connues sont écrites', async () => {
  const { dev, reply } = clvReceiver({ trims: TRIMS, lost: ['?SL_CLV'] });
  const a = rig({ dev, reply, store: newStore() });
  a.avr.connect('x', 8102); await a.synced();
  const n = a.avr.state.levels.length;
  assert.equal((await a.post('/api/levels', { values: Array(n).fill(50) })).status, 200);
  await until(() => dev.state.clv[ch('SW')] === 50 && dev.state.clv[ch('FL')] === 50, 5000);
  await until(() => !a.avr.queue.length, 5000);
  assert.equal(dev.state.clv[ch('SL')], 60);
  assert.equal(a.written.some((c) => /^(TML|TMR|TRL|TRR|SW2|SL_|undefined)\d\dCLV$/.test(c)), false);
  // Le curseur d'une enceinte renvoie la liste telle qu'il l'a reçue, inconnues comprises
  const lv = [...a.avr.state.levels]; lv[ch('C')] = 56;
  assert.equal((await a.post('/api/levels', { values: lv })).status, 200);
  await until(() => dev.state.clv[ch('C')] === 56, 5000);
  // Une valeur donnée à la place d'un nombre reste refusée
  lv[ch('FL')] = null;
  assert.equal((await a.post('/api/levels', { values: lv })).status, 400);
  stop(a);
});

test('niveaux par enceinte : le bloc factice « ILV » d\'un ampli récent ne remplace pas les niveaux lus', async () => {
  // SC-LX87, VSX-830, VSX-924 des rapports : « ?ILV » rend un bloc tout à 0 dB. Arrivé après les réponses par enceinte
  // (réponses en retard du SC-LX58), il les remplaçait toutes et faisait repasser l'ampli pour un modèle à bloc.
  const { dev, reply } = clvReceiver({ trims: TRIMS });
  const a = rig({ dev, reply, store: newStore() });
  a.avr.connect('x', 8102); await a.synced();
  a.sock().emit('data', `ILV${'50'.repeat(20)}\r\n`); await wait(150);
  assert.equal(a.avr.state.levelsMode, 'CLV');
  assert.equal(a.avr.state.levels[ch('SL')], 60);
  assert.equal(a.avr.state.levels.length, CHANNELS.length);
  stop(a);
});

test('Solo : appli fermée pendant un Solo, les niveaux d\'origine sont remis à la relance', async () => {
  // À la relance l'appli reprenait la lecture gardée, où les enceintes étaient encore à leur niveau d'origine : elle ne
  // voyait aucune différence, n'écrivait rien, effaçait la sauvegarde, et les enceintes restaient à −12 dB.
  const { dev, reply } = clvReceiver({ trims: TRIMS });
  const store = newStore();
  const a = rig({ dev, reply, store });
  a.avr.connect('x', 8102); await a.synced();
  await until(() => !!store.cfg.cache && !store.cfg.cache.remaining, 8000);
  await a.post('/api/solo', { index: ch('FL') });
  await until(() => dev.state.clv[ch('SW')] === 26 && dev.state.clv[ch('SL')] === 26, 5000);
  assert.ok(store.cfg.soloBackup, 'niveaux d\'origine gardés avec la configuration');
  stop(a);   // Android ferme l'appli, doigt encore sur le bouton
  const b = rig({ dev, reply, store });
  b.avr.connect('x', 8102); await b.synced();
  await until(() => !store.cfg.soloBackup, 8000);
  assert.deepEqual(['FL', 'C', 'SL', 'SR', 'SW'].map((c) => dev.state.clv[ch(c)]), [54, 50, 60, 60, 44]);
  stop(b);
});

test('Solo : liaison coupée pendant le retour, la sauvegarde reste et la reconnexion termine', async () => {
  // La sauvegarde était effacée dès la demande de retour, avant que les écritures partent (une douzaine sur un ampli
  // récent, jusqu'à 10 s d'attente quand l'ampli affiche son menu) : une coupure laissait les enceintes à −12 dB.
  const { dev, reply } = clvReceiver({ trims: TRIMS });
  const store = { cfg: { commandDelay: 80, host: 'x', port: 8102 } };
  const a = rig({ dev, reply, store });
  a.avr.connect('x', 8102); await a.synced();
  await a.post('/api/solo', { index: ch('FL') });
  await until(() => dev.state.clv[ch('SW')] === 26, 8000);
  await until(() => !a.avr.queue.length, 8000);
  await a.post('/api/solo', { restore: true });
  assert.ok(a.avr.queue.length > 5, 'écritures encore en attente');
  await wait(120); a.sock().destroy();   // coupure Wi-Fi
  await wait(100);
  assert.ok(store.cfg.soloBackup, 'sauvegarde encore là après la coupure');
  await until(() => a.avr.status === 'connected', 15000);
  await until(() => !store.cfg.soloBackup, 15000);
  assert.deepEqual(['FL', 'C', 'SL', 'SR', 'SW'].map((c) => dev.state.clv[ch(c)]), [54, 50, 60, 60, 44]);
  stop(a);
});

test('preset fait sur un autre ampli : aucune commande pour une enceinte que l\'ampli récent n\'a pas', () => {
  const { buildCommands } = require('../lib/presets-core');
  const levels = Array(17).fill(50); levels[ch('SB')] = 56; levels[ch('C')] = 58;   // preset d'un VSX-1021 avec arrière centre
  const current = Array(CHANNELS.length).fill(null); for (const c of ['FL', 'C', 'FR', 'SL', 'SR', 'SW']) current[ch(c)] = 50;
  assert.deepEqual(buildCommands({ levels }, { levelsMode: 'CLV', currentLevels: current }), ['C__58CLV']);
});

// ---------- Volume pas à pas (famille VSX-828) ----------

test('preset avec volume principal et volume de zone 2 sur un ampli à volume pas à pas : les deux arrivent', async () => {
  // Ces amplis n'acceptent que « + » et « − » : l'appli avance pas à pas jusqu'à la cible. Elle ne suivait qu'une cible à
  // la fois : celle du volume principal remplaçait celle de la zone 2, qui ne bougeait que d'un pas (1 dB).
  const store = newStore();
  const a = rig({ profile: 'limited', store });
  a.avr.connect('x', 8102); await a.synced();
  assert.equal(a.avr.isStepOnly(), true);
  const dev = a.dev.state;
  dev.z2.power = true; a.avr.send('?AP', { low: true });
  await until(() => a.avr.state.z2.power === true, 5000);
  const main = dev.volume;
  await a.post('/api/presets', { name: 'p', data: { volume: main + 10, z2: { power: true, input: '04', volume: 12 } } });
  const r = await a.post(`/api/presets/${store.presets[0].id}/apply`, {});
  assert.equal(r.status, 200);
  await until(() => dev.z2.volume === 12 && dev.volume >= main + 9, 15000).catch(() => {});
  assert.equal(dev.z2.volume, 12, 'zone 2 à sa cible');
  assert.ok(dev.volume >= main + 9 && dev.volume <= main + 10, `volume principal ${main} -> ${dev.volume}`);
  stop(a);
});

// ---------- Limite de volume ----------

test('limite de volume : volume encore inconnu, « + » ne la dépasse pas durablement, même répété', async () => {
  // Juste après une reconnexion le volume peut être inconnu (« ?V » resté sans réponse) : chaque « + » passait alors sans
  // contrôle. Désormais un seul pas à la fois tant que le volume est inconnu, et s'il se révèle au-dessus de la limite,
  // le pas est annulé.
  for (const [echoMs, every, presses] of [[15, 160, 6], [400, 60, 12]]) {
    const a = rig({ store: { cfg: { commandDelay: 30, maxVolume: 121 } }, reply: (c, l) => (c === '?V' ? [] : l), echoMs });
    a.avr.connect('x', 8102);
    await until(() => a.avr.status === 'connected' && a.avr.state.power === true);
    assert.equal(a.avr.state.volume, null); assert.equal(a.dev.state.volume, 121);
    let top = 0;
    for (let i = 0; i < presses; i++) { await a.post('/api/cmd', { name: 'volumeUp' }).catch(() => {}); top = Math.max(top, a.dev.state.volume); await wait(every); }
    await wait(echoMs * 3 + 600); top = Math.max(top, a.dev.state.volume);
    assert.ok(top <= 123, `jamais plus d'un pas (1 dB sur cet ampli simulé) au-dessus, écho ${echoMs} ms : ${top}`);
    assert.equal(a.dev.state.volume, 121, `revenu à la limite (écho ${echoMs} ms)`);
    stop(a);
  }
});

test('limite de volume : molette amenée à la limite puis « + » avant la réponse de l\'ampli', async () => {
  const a = rig({ store: { cfg: { commandDelay: 80, maxVolume: 141 } } });
  a.avr.connect('x', 8102); await a.synced();
  const mark = a.written.length;
  assert.equal((await a.post('/api/cmd', { name: 'volumeSet', arg: 141 })).status, 200);
  await a.post('/api/cmd', { name: 'volumeUp' });
  await wait(700);
  assert.equal(a.dev.state.volume, 141);
  assert.equal(a.written.slice(mark).includes('VU'), false, 'le pas n\'est pas parti');
  stop(a);
});

// ---------- Revue du 14 décembre 2026 : recapturer un preset ----------

test('preset recapturé : un réglage demandé que l\'ampli ne dit pas à cet instant garde sa valeur enregistrée', async () => {
  const store = { cfg: { commandDelay: 30 }, presets: [{ id: 'p1', name: 'Radio', data: { input: '02', tunerPreset: 'A03', volume: 90 } }] };
  const a = rig({ store });
  a.avr.connect('x', 8102); await a.synced();
  a.avr.state.tuner.preset = null;   // l'ampli n'est pas sur la radio : station illisible
  const r = await a.post('/api/presets', { id: 'p1', name: 'Radio', fields: ['input', 'tunerPreset', 'constructor'] });
  assert.equal(r.status, 200);
  const d = store.presets[0].data;
  assert.equal(d.tunerPreset, 'A03', 'la station du preset est gardée');
  assert.equal(d.input, a.avr.state.input, 'l\'entrée est recapturée');
  assert.deepEqual(Object.keys(d).sort(), ['input', 'tunerPreset'], 'le volume, décoché, est retiré ; aucun champ inconnu');
  await a.post('/api/presets', { id: 'p1', name: 'Radio', fields: ['input'] });
  assert.deepEqual(Object.keys(store.presets[0].data), ['input'], 'station décochée : retirée');
  stop(a);
});

test('preset recapturé : zone 2 dont l\'ampli ne dit que l\'allumage, niveau d\'une enceinte resté sans réponse, réglage audio non relu', async () => {
  // La valeur du preset était remplacée par « inconnu » dès qu'une partie du réglage manquait (zone 2 juste après une
  // reconnexion : allumée, volume pas encore relu) : le preset perdait son volume de zone sans rien dire.
  const store = { cfg: { commandDelay: 30 }, presets: [{ id: 'p1', name: 'Soir', data: { z2: { power: true, input: '04', volume: 40 }, levels: [50, 52, 50, 48, 48, 50, 50, 50, 50, 50], params: { ATH: 2 } } }] };
  const a = rig({ store });
  a.avr.connect('x', 8102); await a.synced();
  a.avr.state.z2 = { ...a.avr.state.z2, power: true, input: null, volume: null };
  const live = [...a.avr.state.levels];
  a.avr.state.levels[1] = null;
  delete a.avr.state.params.ATH;
  const r = await a.post('/api/presets', { id: 'p1', name: 'Soir', fields: ['z2', 'levels', 'params'] });
  assert.equal(r.status, 200);
  const d = store.presets[0].data;
  assert.deepEqual(d.z2, { power: true, input: '04', volume: 40 }, 'entrée et volume de zone gardés');
  assert.equal(d.levels[1], 52, 'niveau inconnu : celui du preset est gardé');
  assert.equal(d.levels[0], live[0], 'les niveaux lus sont recapturés');
  assert.equal(d.params.ATH, 2, 'réglage non relu : gardé');
  // Ce que l'ampli dit remplace toujours ce que le preset contenait
  a.avr.state.z2 = { ...a.avr.state.z2, power: true, input: '05', volume: 22 };
  await a.post('/api/presets', { id: 'p1', name: 'Soir', fields: ['z2'] });
  assert.deepEqual(store.presets[0].data, { z2: { power: true, input: '05', volume: 22 } });
  stop(a);
});

// ---------- Revue Codex du 14 décembre 2026 : quatre défauts de volume du moteur ----------

// Ampli qui ne connaît que « + / − » (1 dB par pas), démarré à 91
async function stepAmp(extra = {}) {
  const store = { cfg: { commandDelay: 30, maxVolume: 161 }, presets: [] };
  const a = rig({ profile: 'limited', store, ...extra });
  a.avr.connect('x', 8102); await a.synced();
  return a;
}

// Le moteur attend avec des minuteries qui ne retiennent pas le processus : le test le garde en vie pendant l'appel
async function applyFirst(a) {
  const alive = setInterval(() => {}, 20);
  try { return await a.post(`/api/presets/${a.store.presets[0].id}/apply`, {}); } finally { clearInterval(alive); }
}

test('volume pas à pas : « − » pendant une montée l\'arrête', async () => {
  // La montée continuait jusqu'à sa cible : de 91 vers 117, « − » pressé à 95, arrivée à 117 quand même.
  const a = await stepAmp();
  const start = a.dev.state.volume;
  await a.post('/api/cmd', { name: 'volumeSet', arg: start + 26 });
  await until(() => a.dev.state.volume >= start + 4, 8000);
  await a.post('/api/cmd', { name: 'volumeDown' });
  const at = a.dev.state.volume;
  await wait(1500);
  assert.ok(a.dev.state.volume <= at, `montée arrêtée : ${at}, puis ${a.dev.state.volume}`);
  assert.equal(a.avr.stepping, null, 'plus aucune avance en cours');
  stop(a);
});

test('volume pas à pas : « + » ne coupe pas une descente, « + » ne coupe pas une montée', async () => {
  const a = await stepAmp();
  const start = a.dev.state.volume;
  await a.post('/api/cmd', { name: 'volumeSet', arg: start - 20 });
  await until(() => a.dev.state.volume <= start - 4, 8000);
  await a.post('/api/cmd', { name: 'volumeUp' });
  await until(() => !a.avr.stepping && !a.avr.queue.length, 8000);
  await wait(200);
  assert.ok(a.dev.state.volume <= start - 18, `descente menée à son terme : ${a.dev.state.volume}`);
  const low = a.dev.state.volume;
  await a.post('/api/cmd', { name: 'volumeSet', arg: low + 20 });
  await until(() => a.dev.state.volume >= low + 4, 8000);
  await a.post('/api/cmd', { name: 'volumeUp' });
  await until(() => !a.avr.stepping && !a.avr.queue.length, 8000);
  await wait(200);
  assert.ok(a.dev.state.volume >= low + 18 && a.dev.state.volume <= low + 20, `montée menée à son terme, sans dépasser : ${a.dev.state.volume}`);
  stop(a);
});

test('preset qui baisse le volume et retire la sourdine, ampli pas à pas : le son ne revient qu\'une fois le volume baissé', async () => {
  // « MF » partait après le premier pas de la descente : de 91 vers 79, le son revenait à 89.
  const unmutedAt = [];
  const a = await stepAmp({ reply: (c, l) => { if (c === 'MF') unmutedAt.push(a.dev.state.volume); return l; } });
  await a.post('/api/cmd', { name: 'muteOn' }); await until(() => a.avr.state.mute === true, 5000);
  const start = a.dev.state.volume;
  await a.post('/api/presets', { name: 'Soir', data: { volume: start - 12, mute: false } });
  const r = await applyFirst(a);
  await until(() => a.dev.state.mute === false, 8000);
  assert.deepEqual(unmutedAt, [start - 12], 'son rétabli au volume du preset');
  assert.equal(r.body.complete, true);
  assert.equal(r.body.muteKept, undefined);
  assert.ok(r.body.sent.includes('MF'), 'la sourdine retirée fait partie des commandes envoyées');
  stop(a);
});

test('preset qui baisse le volume et retire la sourdine : volume resté au-dessus, la sourdine est gardée et la réponse le dit', async () => {
  // L'ampli n'exécute plus les « VD » (il répond toujours le même volume) : la descente s'arrête, le son ne revient pas
  const a = await stepAmp({ reply: (c, l) => (c === 'VD' ? (a.dev.state.volume += 2, []) : l) });
  await a.post('/api/cmd', { name: 'muteOn' }); await until(() => a.avr.state.mute === true, 5000);
  const start = a.dev.state.volume;
  await a.post('/api/presets', { name: 'Soir', data: { volume: start - 12, mute: false } });
  const mark = a.written.length;
  const r = await applyFirst(a);
  assert.equal(r.status, 200);
  assert.equal(r.body.muteKept, true);
  assert.equal(a.written.slice(mark).includes('MF'), false, 'sourdine gardée');
  assert.equal(a.dev.state.mute, true);
  stop(a);
});

test('preset qui retire la sourdine : ampli à volume absolu, ou ampli qui n\'était pas en sourdine, rien ne change', async () => {
  const store = { cfg: { commandDelay: 30, maxVolume: 161 }, presets: [] };
  const unmutedAt = [];
  const a = rig({ store, reply: (c, l) => { if (c === 'MF') unmutedAt.push(a.dev.state.volume); return l; } });
  a.avr.connect('x', 8102); await a.synced();
  const start = a.dev.state.volume;
  await a.post('/api/presets', { name: 'Soir', data: { volume: start - 30, mute: false } });
  // Pas en sourdine : les commandes partent d'un trait, comme avant
  let mark = a.written.length;
  let r = await applyFirst(a);
  assert.deepEqual(a.written.slice(mark).filter((c) => !c.startsWith('?')), [`${String(start - 30).padStart(3, '0')}VL`, 'MF']);
  assert.equal(r.body.complete, true);
  // En sourdine, plus fort : le son revient une fois le volume du preset confirmé
  await a.post('/api/cmd', { name: 'volumeSet', arg: start }); await until(() => a.avr.state.volume === start, 5000);
  await a.post('/api/cmd', { name: 'muteOn' }); await until(() => a.avr.state.mute === true, 5000);
  unmutedAt.length = 0; mark = a.written.length;
  r = await applyFirst(a);
  await until(() => a.dev.state.mute === false, 5000);
  assert.deepEqual(unmutedAt, [start - 30]);
  assert.equal(r.body.complete, true);
  stop(a);
});

test('limite de sécurité abaissée pendant une montée pas à pas : la montée s\'arrête à la nouvelle limite', async () => {
  // Elle continuait vers l'ancienne cible : de 91 vers 117, limite ramenée à 97, le volume montait toujours.
  const a = await stepAmp();
  const start = a.dev.state.volume;
  await a.post('/api/cmd', { name: 'volumeSet', arg: start + 26 });
  await until(() => a.dev.state.volume >= start + 4, 8000);
  assert.equal((await a.post('/api/config', { maxVolume: start + 6 })).status, 200);
  await wait(1500);
  assert.ok(a.dev.state.volume <= start + 8, `au plus un pas déjà parti au-dessus de la limite : ${a.dev.state.volume}`);
  assert.equal(a.avr.stepping, null);
  stop(a);
});

test('limite de sécurité : premier « + » de la session, taille du pas pas encore connue, la limite n\'est pas dépassée', async () => {
  // Pas supposé de 0,5 dB alors que cet ampli avance de 1 dB : à 121 pour une limite de 122, « + » menait à 123.
  const a = rig({ store: { cfg: { commandDelay: 30, maxVolume: 122 } } });
  a.avr.connect('x', 8102); await a.synced();
  assert.equal(a.dev.state.volume, 121); assert.ok(!a.avr.stepLearned, 'taille du pas pas encore lue sur un écho');
  await a.post('/api/cmd', { name: 'volumeUp' });
  await wait(400);
  assert.equal(a.dev.state.volume, 121, 'le pas n\'est pas parti');
  stop(a);
});

test('limite de sécurité : pas de 0,5 dB une fois connu, « + » mène jusqu\'à la limite', async () => {
  // Ampli simulé à pas de 0,5 dB : la taille du pas s'apprend au premier écho, la limite s'atteint ensuite exactement
  const one = (c, l) => { if (c !== 'VU' && c !== 'VD') return l; a.dev.state.volume += c === 'VU' ? -1 : 1; return [`VOL${String(a.dev.state.volume).padStart(3, '0')}`]; };
  const a = rig({ store: { cfg: { commandDelay: 30, maxVolume: 122 } }, reply: one });
  a.avr.connect('x', 8102); await a.synced();
  await a.post('/api/cmd', { name: 'volumeDown' }); await until(() => a.avr.state.volume === 120, 3000);
  for (let i = 0; i < 4; i++) { await a.post('/api/cmd', { name: 'volumeUp' }).catch(() => {}); await wait(250); }
  assert.equal(a.dev.state.volume, 122, 'la limite est atteinte, pas dépassée');
  stop(a);
});

// ---------- Revue Codex du 14 décembre 2026, suite : la page sait si le moteur lit encore l'ampli ----------

// Une page ouverte pendant la lecture n'a pas vu l'événement « sync » du début : sans ce témoin, une touche de volume
// du téléphone réglée sur la zone 2 pilotait la pièce principale tant que la zone n'était pas annoncée.
test('état remis à une page qui s\'ouvre : dit si la lecture de l\'ampli est en cours', async (t) => {
  const a = rig({ profile: 'fy11' });
  t.after(() => stop(a));
  a.avr.connect('x', 8102);
  await until(() => a.avr.status === 'connected' && a.avr.state.power != null);
  assert.equal(a.engine.snapshot().reading, true, 'lecture en cours');
  await a.synced();
  assert.equal(a.engine.snapshot().reading, false, 'lecture finie');
});

// ---------- Revue Copilot du 14 décembre 2026 : quatre lacunes des correctifs précédents ----------

test('volume pas à pas : cible changée pendant un pas, puis « − » avant son écho, la montée s\'arrête', async () => {
  // Cible déplacée pendant qu'un pas est en route : le sens de l'avance est remis à zéro, et « − » ne voyait plus de
  // montée à arrêter (molette poussée plus haut, « − » aussitôt : montée jusqu'à la cible quand même).
  let hold = false; const held = [];
  const a = await stepAmp({ reply: (c, l) => (hold && c === 'VU' ? (held.push(...l), []) : l) });
  const start = a.dev.state.volume;
  hold = true;
  await a.post('/api/cmd', { name: 'volumeSet', arg: start + 10 });
  await until(() => held.length, 5000);                               // premier pas écrit, son écho retenu
  await a.post('/api/cmd', { name: 'volumeSet', arg: start + 30 });   // la molette continue
  await a.post('/api/cmd', { name: 'volumeDown' });
  hold = false;
  a.sock().emit('data', held.map((l) => l + '\r\n').join(''));
  await until(() => !a.avr.stepping && !a.avr.queue.length, 8000);
  await wait(600);
  assert.ok(a.dev.state.volume <= start + 2, `montée arrêtée : parti de ${start}, arrivé à ${a.dev.state.volume}`);
  stop(a);
});

test('lecture de l\'ampli : dite « en cours » tant qu\'il reste des questions à poser, pas au-delà', async () => {
  // Dernière question partie, l'état initial disait encore « lecture en cours » pendant la vérification de fin : une
  // page ouverte à cet instant ne recevait plus aucun avancement et gardait les touches de volume en attente pour de bon.
  const a = rig({ profile: 'fy11' });
  const seen = [];
  a.avr.on('sync', (p) => { if (p.remaining === 0) seen.push(a.engine.snapshot().reading); });
  a.avr.connect('x', 8102); await a.synced();
  assert.ok(seen.length > 0, 'une fin de lecture a été annoncée');
  assert.deepEqual([...new Set(seen)], [false]);
  stop(a);
});

test('« + » un cran sous la limite, taille du pas pas encore lue : écarté sans erreur, la réponse dit la limite', async () => {
  // Pas supposé de 1 dB tant qu'aucun écho ne l'a montré : à un cran de la limite, « + » revenait en erreur (alerte et
  // ligne au journal à chaque appui) alors que l'écran, lui, le laissait partir.
  const store = { cfg: { commandDelay: 30, maxVolume: 121 }, presets: [] };
  const a = rig({ profile: 'fy11', store });
  a.avr.connect('x', 8102); await a.synced();
  await a.post('/api/cmd', { name: 'volumeSet', arg: 120 }); await until(() => a.avr.state.volume === 120, 5000);
  assert.equal(!!a.avr.stepLearned, false, 'taille du pas pas encore lue');
  const mark = a.written.length;
  const r = await a.post('/api/cmd', { name: 'volumeUp' });
  assert.deepEqual([r.status, r.body.skipped, r.body.limit], [200, true, true]);
  await wait(200);
  assert.equal(a.written.slice(mark).includes('VU'), false, 'rien n\'est parti');
  // À la limite même : toujours un refus
  await a.post('/api/cmd', { name: 'volumeSet', arg: 121 }); await until(() => a.avr.state.volume === 121, 5000);
  assert.equal((await a.post('/api/cmd', { name: 'volumeUp' })).status, 400);
  stop(a);
});

test('deux presets à la suite : le premier, qui attend encore son volume, ne retire pas la sourdine mise par le second', async () => {
  const a = await stepAmp();
  await a.post('/api/cmd', { name: 'muteOn' }); await until(() => a.avr.state.mute === true, 5000);
  const start = a.dev.state.volume;
  await a.post('/api/presets', { name: 'Soir', data: { volume: start - 12, mute: false } });
  await a.post('/api/presets', { name: 'Nuit', data: { volume: start - 24, mute: true } });
  const id = (name) => a.store.presets.find((p) => p.name === name).id;
  const alive = setInterval(() => {}, 20);
  try {
    const first = a.post(`/api/presets/${id('Soir')}/apply`, {});
    await until(() => a.dev.state.volume <= start - 4, 8000);
    const second = a.post(`/api/presets/${id('Nuit')}/apply`, {});
    const [r1] = await Promise.all([first, second]);
    await until(() => !a.avr.stepping && !a.avr.queue.length, 8000);
    await wait(300);
    assert.equal(a.dev.state.mute, true, 'sourdine du second preset gardée');
    assert.equal(r1.body.replaced, true, 'la réponse du premier dit qu\'il a été remplacé');
  } finally { clearInterval(alive); }
  stop(a);
});

// ---------- Revue Copilot du 14 décembre 2026, suite : cinq points nouveaux ----------

test('preset qui retire la sourdine : l\'ampli ne dit pas son volume, la sourdine est gardée et la réponse le dit', async () => {
  // Plus rien en route et volume toujours inconnu : le son revenait quand même, à un volume que personne ne connaissait.
  const a = await stepAmp({ reply: (c, l) => l.filter((x) => !x.startsWith('VOL')) });
  assert.equal(a.avr.state.volume, null, 'volume jamais annoncé');
  await a.post('/api/cmd', { name: 'muteOn' }); await until(() => a.avr.state.mute === true, 5000);
  await a.post('/api/presets', { name: 'Soir', data: { volume: 79, mute: false } });
  const mark = a.written.length;
  const r = await applyFirst(a);
  assert.deepEqual([r.status, r.body.muteKept, r.body.volumeUnknown], [200, true, true]);
  await wait(300);
  assert.equal(a.written.slice(mark).includes('MF'), false, 'sourdine gardée');
  assert.equal(a.dev.state.mute, true);
  stop(a);
});

test('taille du pas de volume : un pas arrêté par la butée basse n\'apprend rien', async () => {
  // Ampli à pas de 1 dB, volume à 0,5 dB de la butée : « − » ne descend que d'un demi-pas, et le pas passait pour
  // 0,5 dB (le « + » suivant, contrôlé avec cette taille, pouvait franchir la limite d'un cran).
  const dev = createDevice({ demo: true, profile: 'limited' }); dev.state.volume = 1;
  const a = rig({ dev, store: { cfg: { commandDelay: 30, maxVolume: 161 } } });
  a.avr.connect('x', 8102); await a.synced();
  assert.deepEqual([a.avr.state.volume, a.avr.state.volumeStep], [1, 2]);
  await a.post('/api/cmd', { name: 'volumeDown' }); await until(() => a.avr.state.volume === 0, 3000);
  assert.deepEqual([a.avr.state.volumeStep, !!a.avr.stepLearned], [2, false]);
  stop(a);
});

test('taille du pas de volume : un pas parti d\'un volume inconnu n\'apprend rien', async () => {
  // Volume pas encore relu (reconnexion), premier écho à 3 : l'écart avec « rien » passait pour un pas de 3 unités.
  const dev = createDevice({ demo: true, profile: 'fy11' }); dev.state.volume = 5;
  const a = rig({ dev, store: { cfg: { commandDelay: 30, maxVolume: 161 } }, reply: (c, l) => (c === '?V' ? [] : l) });
  a.avr.connect('x', 8102);
  await until(() => a.avr.status === 'connected' && a.avr.state.power === true);
  assert.equal(a.avr.state.volume, null);
  await a.post('/api/cmd', { name: 'volumeDown' }); await until(() => a.avr.state.volume === 3, 3000);
  assert.deepEqual([a.avr.state.volumeStep, !!a.avr.stepLearned], [1, false]);
  stop(a);
});

test('ampli reconnu « + / − » en cours de route : la première avance ne dépasse pas la limite de sécurité', async () => {
  // Volume absolu refusé deux fois : l'appli passe au pas à pas, taille du pas pas encore lue. Supposé de 0,5 dB alors
  // que l'ampli avance de 1 dB : pour une cible à 0,5 dB (ici la limite), le pas partait et la dépassait.
  let keep = null;
  const store = { cfg: { commandDelay: 30, maxVolume: 122 }, presets: [] };
  const a = rig({ profile: 'fy11', store, reply: (c, l) => { if (/^\d{3}VL$/.test(c)) { a.dev.state.volume = keep; return ['E04']; } keep = a.dev.state.volume; return l; } });
  a.avr.connect('x', 8102); await a.synced();
  assert.equal(a.dev.state.volume, 121);
  await a.post('/api/cmd', { name: 'volumeSet', arg: 122 });
  await until(() => a.avr.isStepOnly(), 8000);
  await until(() => !a.avr.stepping && !a.avr.queue.length, 8000);
  await wait(400);
  assert.ok(a.dev.state.volume <= 122, `limite à 122, volume arrivé à ${a.dev.state.volume}`);
  stop(a);
});

test('zone 2 allumée depuis l\'appli : son volume, resté sans réponse, est redemandé une fois', async () => {
  // L'ampli qui vient d'allumer une zone laisse parfois la première question sans réponse : le volume de la zone
  // restait inconnu, et son curseur inactif, jusqu'au premier « − / + ».
  let lose = true;
  const a = rig({ profile: 'fy11', reply: (c, l) => (c === '?ZV' && lose ? [] : l) });
  a.avr.connect('x', 8102); await a.synced();
  assert.deepEqual([a.avr.state.z2.power, a.avr.state.z2.volume], [false, null]);
  const mark = a.written.length;
  await a.post('/api/cmd', { name: 'z2PowerOn' });
  await until(() => a.written.slice(mark).includes('?ZV'), 5000);   // la question qui suit l'allumage, perdue
  lose = false;
  await until(() => a.avr.state.z2.volume === a.dev.state.z2.volume, 6000);
  await wait(2500);
  assert.equal(a.written.slice(mark).filter((c) => c === '?ZV').length, 2, 'redemandé une seule fois');
  stop(a);
});

test('preset qui allume la zone 2 : la zone est allumée avant de recevoir sa source et son volume', async () => {
  // Volume envoyé avant l'allumage : un ampli qui ne l'écoute pas tant que la zone est éteinte l'allumait à son
  // ancien volume, et celui du preset était perdu.
  const { buildCommands } = require('../lib/presets-core');
  assert.deepEqual(buildCommands({ z2: { power: true, input: '04', volume: 30 } }), ['APO', '04ZS', '30ZV']);
  let was = null;
  const store = { cfg: { commandDelay: 30 }, presets: [] };
  const a = rig({ profile: 'fy11', store, reply: (c, l) => { if (/^\d{2}ZV$/.test(c) && !a.dev.state.z2.power) { a.dev.state.z2.volume = was; return []; } was = a.dev.state.z2.volume; return l; } });
  a.avr.connect('x', 8102); await a.synced();
  a.dev.state.z2.volume = 60; was = 60;   // zone éteinte, restée sur un volume fort
  await a.post('/api/presets', { name: 'Terrasse', data: { z2: { power: true, input: '04', volume: 30 } } });
  const r = await applyFirst(a);
  assert.equal(r.status, 200);
  await until(() => a.dev.state.z2.power === true, 5000);
  await wait(500);
  assert.equal(a.dev.state.z2.volume, 30, 'volume du preset sur la zone allumée');
  stop(a);
});

test('zone 2 trouvée allumée à la connexion : son volume, resté sans réponse pendant la lecture, est redemandé', async () => {
  // Même effet à l'écran (curseur de la zone inactif), autre origine : la question se perd pendant la première lecture.
  let lost = 0;
  const dev = createDevice({ demo: true, profile: 'fy11' }); dev.state.z2.power = true;
  const a = rig({ dev, reply: (c, l) => (c === '?ZV' && !lost++ ? [] : l) });
  a.avr.connect('x', 8102); await a.synced();
  await until(() => a.avr.state.z2.volume === dev.state.z2.volume, 6000);
  assert.equal(a.avr.state.z2.power, true);
  stop(a);
});
