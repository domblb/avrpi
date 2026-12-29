'use strict';
// Sauvegarde Solo restée d'un autre ampli ou d'un autre plan de canaux : elle bloquait pour de bon toute écoute isolée.
// Elle se résout maintenant à la main, sur confirmation donnée pour la sauvegarde et la liaison affichées, sans jamais
// rien envoyer au mauvais appareil. Ampli sans « ?SVB » : sa MAC est relue par UPnP sur la liaison actuelle.
const test = require('./_together');
const assert = require('node:assert/strict');
const { rig, stop, until, createDevice } = require('./_rig');
const { load, tick } = require('./_dom');

const MAC = '00E036AA0001';   // MAC donnée par le faux ampli à « ?SVB »
const ORIGINAL = [54, 50, 52, ...Array(14).fill(50)];
const levelWrites = (a) => a.written.filter((c) => /^\d{14,}ILV$/.test(c));
const backup = (over = {}) => ({ id: 'b1', host: 'x', mac: MAC, mode: 'ILV', levels: [...ORIGINAL], ...over });
const storeWith = (soloBackup) => ({ cfg: { commandDelay: 30, host: 'x', port: 8102, ...(soloBackup ? { soloBackup } : {}) } });
async function connected(store, dev = createDevice({ demo: true, profile: 'fy11' })) {
  const a = rig({ dev, store });
  a.avr.connect('x', 8102); await a.synced();
  return a;
}
const judged = (a) => until(() => a.avr.state.soloKey != null, 5000);

test('sauvegarde d\'un autre ampli : Solo refusé sans rien écrire, oubliée seulement sur confirmation valable', async () => {
  const store = storeWith(backup({ host: '10.0.0.9', mac: 'AABBCCDDEEFF' }));
  const a = await connected(store);
  await judged(a);
  assert.equal(a.avr.state.soloBlocked, 'host');
  assert.equal(a.avr.state.soloPending, false);
  assert.equal((await a.post('/api/solo', { index: 0 })).status, 409);
  assert.equal((await a.post('/api/solo', { recover: true, key: a.avr.state.soloKey })).status, 409, 'jamais récupérée ici');
  assert.equal((await a.post('/api/solo', { discard: true })).status, 409, 'sans clé');
  assert.equal((await a.post('/api/solo', { discard: true, key: 'autre.1' })).status, 409, 'autre clé');
  assert.ok(store.cfg.soloBackup, 'pas effacée sans confirmation valable');
  assert.equal((await a.post('/api/solo', { discard: true, key: a.avr.state.soloKey })).status, 200);
  assert.equal(store.cfg.soloBackup, undefined);
  assert.equal(a.avr.state.soloBlocked, null);
  assert.equal(a.avr.state.soloKey, null);
  assert.deepEqual(levelWrites(a), [], 'aucun niveau envoyé à cet ampli');
  assert.equal((await a.post('/api/solo', { index: 0 })).status, 200, 'Solo de nouveau possible');
  assert.equal(store.cfg.soloBackup.host, 'x');
  await a.post('/api/solo', { restore: true });
  stop(a);
});

test('même ampli, autre plan de canaux ou autre famille de niveaux : bloquée, rien d\'écrit, puis oubliée', async () => {
  for (const over of [{ levels: Array(9).fill(40) }, { mode: 'CLV' }]) {
    const store = storeWith(backup(over));
    const a = await connected(store);
    await judged(a);
    assert.equal(a.avr.state.soloBlocked, 'plan', JSON.stringify(over));
    assert.equal((await a.post('/api/solo', { index: 0 })).status, 409);
    assert.equal((await a.post('/api/solo', { discard: true, key: a.avr.state.soloKey })).status, 200);
    assert.deepEqual(levelWrites(a), []);
    assert.deepEqual(a.dev.state.levels, Array(17).fill(50), 'niveaux de l\'ampli intacts');
    assert.equal((await a.post('/api/solo', { index: 0 })).status, 200);
    await a.post('/api/solo', { restore: true });
    stop(a);
  }
});

test('confirmation périmée (autre sauvegarde, liaison précédente) : refusée, la sauvegarde reste', async () => {
  const store = storeWith(backup({ host: '10.0.0.9', mac: 'AABBCCDDEEFF' }));
  const a = await connected(store);
  await judged(a);
  const shown = a.avr.state.soloKey;
  // Sauvegarde remplacée entre l'affichage et la confirmation
  store.cfg = { ...store.cfg, soloBackup: backup({ id: 'b2', host: '10.0.0.9', mac: 'AABBCCDDEEFF' }) };
  assert.equal((await a.post('/api/solo', { discard: true, key: shown })).status, 409);
  assert.equal(store.cfg.soloBackup.id, 'b2');
  // Liaison refaite : la clé de la liaison précédente ne vaut plus
  const before = a.avr.state.soloKey;
  a.sock().destroy();
  await until(() => a.avr.status === 'connected' && a.avr.state.soloKey && a.avr.state.soloKey !== before, 15000);
  assert.equal((await a.post('/api/solo', { discard: true, key: before })).status, 409);
  assert.equal(store.cfg.soloBackup.id, 'b2');
  stop(a);
});

test('lecture gardée : l\'état Solo n\'y est jamais gardé, ni repris d\'une ancienne', async () => {
  const store = storeWith(backup({ host: '10.0.0.9', mac: 'AABBCCDDEEFF' }));
  const a = await connected(store);
  await until(() => !!store.cfg.cache && !store.cfg.cache.remaining, 8000);
  await judged(a);
  a.engine.flushCache();
  for (const f of ['soloPending', 'soloBlocked', 'soloKey']) assert.equal(f in store.cfg.cache.state, false, f);
  stop(a);
  // Lecture gardée d'une version précédente, avec l'état Solo d'une ancienne liaison ; sauvegarde oubliée depuis
  store.cfg.cache.state = { ...store.cfg.cache.state, soloPending: true, soloBlocked: 'plan', soloKey: 'vieux.1' };
  delete store.cfg.soloBackup;
  const b = rig({ dev: a.dev, store });
  b.avr.connect('x', 8102);
  assert.equal(b.avr.state.soloKey, undefined);
  assert.equal(b.avr.state.soloBlocked, undefined);
  assert.ok(!b.avr.state.soloPending);
  await b.synced();
  assert.equal((await b.post('/api/solo', { index: 0 })).status, 200);
  await b.post('/api/solo', { restore: true });
  stop(b);
});

// Ampli qui ne donne pas sa MAC par « ?SVB » (VSX-921) : appli fermée pendant un Solo, puis relancée. La MAC de la
// lecture gardée ne prouve rien sur la nouvelle liaison : elle est relue sur la page de description de l'ampli.
const noSvb = (c, l) => (c === '?SVB' ? ['E04'] : l);
const UPNP = '00E036A1B2C3';
async function closedDuringSolo() {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  dev.state.levels = [...ORIGINAL];
  const store = storeWith();
  const a = rig({ dev, store, reply: noSvb, extra: { upnpMacFn: async () => UPNP } });
  a.avr.connect('x', 8102); await a.synced();
  await until(() => a.avr.state.mac === UPNP && store.cfg.cache?.state?.mac === UPNP && !store.cfg.cache.remaining, 8000);
  assert.equal((await a.post('/api/solo', { index: 2 })).status, 200);
  await until(() => dev.state.levels[0] === 26, 5000);
  assert.equal(store.cfg.soloBackup.mac, UPNP);
  stop(a);
  return { dev, store };
}

test('sans « ?SVB » : MAC relue par UPnP sur la nouvelle liaison, niveaux d\'origine remis au même ampli', async () => {
  const { dev, store } = await closedDuringSolo();
  let asked = 0;
  const b = rig({ dev, store, reply: noSvb, extra: { upnpMacFn: async () => { asked++; return UPNP; } } });
  b.avr.connect('x', 8102);
  await until(() => !store.cfg.soloBackup, 10000);
  assert.deepEqual(dev.state.levels, ORIGINAL);
  assert.equal(asked, 1, 'relue pour cette liaison');
  assert.equal(b.avr.state.soloPending, false);
  stop(b);
});

test('sans « ?SVB » : autre MAC à la même adresse, la sauvegarde n\'est jamais envoyée', async () => {
  const { dev, store } = await closedDuringSolo();
  const b = rig({ dev, store, reply: noSvb, extra: { upnpMacFn: async () => 'AABBCCDDEE00' } });
  b.avr.connect('x', 8102); await b.synced();
  await until(() => b.avr.state.soloBlocked === 'identity', 5000);
  assert.equal(b.avr.state.soloPending, false);
  assert.deepEqual(levelWrites(b), []);
  assert.equal(dev.state.levels[0], 26, 'rien remis');
  assert.ok(store.cfg.soloBackup, 'gardée tant qu\'elle n\'est pas oubliée');
  stop(b);
});

test('interface : sauvegarde bloquée ou en attente, Solo désactivé, choix envoyés avec la clé montrée après confirmation', async () => {
  const L = load(['core.js', 'view-speakers.js']);
  L.run(`App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.meta.channelNames = {}; App.status = 'connected';
    App.state = { model: 'X', mode: '0001', levels: [56, 44, 56, 50, 50, 60], audio: null, ssc: {}, spk: 0, params: {}, soloPending: false, soloBlocked: 'host', soloKey: 'b1.3' };`);
  const App = L.run('App'), view = App.views.speakers;
  const btn = (t) => L.find(view.el, (d) => d.tag === 'button' && d.p.textContent === t);
  const soloCalls = () => L.calls.filter((c) => c.path === '/api/solo').map((c) => c.body);
  view.update(App.state);
  const solo = btn('Écouter seule'), forget = btn('Oublier la sauvegarde Solo'), recover = btn('Récupérer les niveaux avant Solo');
  assert.equal(solo._.p.disabled, true);
  assert.equal(forget._.p.hidden, false);
  assert.equal(recover._.p.hidden, true, 'jamais récupérable depuis un autre ampli');
  forget.fire('click'); await tick();
  L.dlgFind('Annuler').fire('click'); await tick();
  assert.deepEqual(soloCalls(), [], 'annulé : rien envoyé');
  forget.fire('click'); await tick();
  L.dlgFind('Confirmer').fire('click'); await tick();
  assert.deepEqual(soloCalls(), [{ discard: true, key: 'b1.3' }]);
  // Même ampli, identité non confirmée : récupérer ou oublier
  L.run(`App.state = { ...App.state, soloPending: true, soloBlocked: null, soloKey: 'b1.4' };`);
  view.update(App.state);
  assert.equal(recover._.p.hidden, false);
  assert.equal(forget._.p.hidden, false);
  recover.fire('click'); await tick();
  L.dlgFind('Confirmer').fire('click'); await tick();
  assert.deepEqual(soloCalls().at(-1), { recover: true, key: 'b1.4' });
  // Résolue : Solo de nouveau disponible
  L.run(`App.state = { ...App.state, soloPending: false, soloKey: null };`);
  view.update(App.state);
  assert.equal(solo._.p.disabled, false);
  assert.equal(forget._.p.hidden, true);
  assert.equal(recover._.p.hidden, true);
});

// Fin de Solo refusée par l'ampli : la sauvegarde n'est effacée que sur des niveaux relus. Elle reste, se récupère à la
// main, et n'est pas réécrite en boucle sur cette liaison.
test('fin de Solo refusée pour de bon : sauvegarde gardée, une seule écriture, récupération à la main', async () => {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  dev.state.levels = [...ORIGINAL];
  let refuse = false;
  const handle = dev.handle;
  dev.handle = (c) => (refuse && /^\d{14,}ILV$/.test(c) ? ['E04'] : handle(c));   // refusée, rien d'appliqué
  const store = storeWith();
  const a = rig({ dev, store });
  a.avr.connect('x', 8102); await a.synced();
  assert.equal((await a.post('/api/solo', { index: 2 })).status, 200);
  await until(() => dev.state.levels[0] === 26, 5000);
  refuse = true;
  const before = levelWrites(a).length;
  await a.post('/api/solo', { restore: true });
  await until(() => a.avr.state.soloPending === true, 16000);
  assert.ok(store.cfg.soloBackup, 'gardée : niveaux jamais relus');
  assert.equal(levelWrites(a).length - before, 1, 'pas de nouvelle écriture automatique');
  assert.ok(a.avr.state.soloKey);
  stop(a);
});

// Solo pressé avant que la liaison ait dit modèle et MAC : ils sont demandés d'abord. Relâché entre-temps, il ne démarre
// pas ; un ampli qui ne les dit jamais garde une sauvegarde sans identité, récupérable seulement à la main.
test('Solo relâché pendant l\'identification : rien ne démarre ; ampli sans identité : sauvegarde « host »', async () => {
  const store = storeWith();
  const a = rig({ store, reply: (c, l) => (c === '?RGD' || c === '?SVB' ? [] : l) });
  a.avr.connect('x', 8102); await a.synced();
  assert.equal(a.avr.live.model, undefined);
  const pressed = a.post('/api/solo', { index: 2 });
  await a.post('/api/solo', { restore: true });
  assert.deepEqual((await pressed).body, { cancelled: true });
  assert.deepEqual(levelWrites(a), []);
  assert.equal(store.cfg.soloBackup, undefined);
  assert.equal((await a.post('/api/solo', { index: 2 })).status, 200);
  assert.equal(store.cfg.soloBackup.identity, 'host');
  await a.post('/api/solo', { restore: true });
  stop(a);
});

// Relevé par la contre-expertise de Neon
test('interface : Solo désactivé pendant la remise des niveaux ; un appui le met en marche, une autre enceinte le suit, arrière-plan ou nouvel appui : niveaux remis', async () => {
  const L = load(['core.js', 'view-speakers.js']);
  L.run(`App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.meta.channelNames = {}; App.status = 'connected';
    App.state = { model: 'X', mode: '0001', levels: [56, 44, 56, 50, 50, 60], audio: null, ssc: {}, spk: 0, params: {}, soloRestoring: true };`);
  const App = L.run('App'), view = App.views.speakers;
  view.update(App.state);
  const solo = L.find(view.el, (d) => d.tag === 'button' && d.p.textContent === 'Écouter seule');
  assert.equal(solo._.p.disabled, true, 'remise en cours');
  L.run('App.state = { ...App.state, soloRestoring: false };');
  view.update(App.state);
  assert.equal(solo._.p.disabled, false);
  // Un appui long du téléphone ne passe plus par là : rien ne dépend du doigt gardé sur le bouton
  solo.fire('pointerdown', { pointerId: 1 }); solo.fire('pointercancel'); await tick();
  assert.equal(L.calls.filter((c) => c.path === '/api/solo').length, 0);
  solo.fire('click'); await tick(); view.update(App.state);
  assert.equal(solo._.p.textContent, 'Arrêter : retour normal');
  assert.equal(solo._.p.disabled, false);
  // Le centre touché dans le tableau : c'est lui qu'on écoute
  const rows = L.all(view.el).filter((e) => e._.tag === 'tr');
  rows[2].fire('click'); await tick();
  solo.fire('click'); await tick(); view.update(App.state);
  assert.equal(solo._.p.textContent, 'Écouter seule');
  solo.fire('click'); await tick();
  L.ctx.document.hidden = true;
  L.fireDoc('visibilitychange'); await tick();
  const calls = L.calls.filter((c) => c.path === '/api/solo').map((c) => c.body);
  assert.deepEqual(calls, [{ index: 0 }, { index: 1 }, { restore: true }, { index: 1 }, { restore: true }]);
});

// Relevés par la relecture de Neon
test('Solo par enceinte (CLV) : une enceinte relue ne vaut pas pour une autre, la sauvegarde reste', async () => {
  const dev = createDevice({ demo: true, profile: 'mid' });
  let phase = 'solo';
  const handle = dev.handle;
  // Avant gauche : isolée sans écho (l'appli la croit encore à son niveau), puis sa remise refusée
  dev.handle = (c) => {
    if (!/^L__\d{2}CLV$/.test(c)) return handle(c);
    if (phase === 'solo') { handle(c); return []; }
    return ['E04'];
  };
  const store = storeWith();
  const a = rig({ dev, store });
  a.avr.connect('x', 8102); await a.synced();
  assert.equal(a.avr.state.levelsMode, 'CLV');
  assert.equal((await a.post('/api/solo', { index: 1 })).status, 200);
  await until(() => dev.state.clv[0] === 26, 5000);
  phase = 'restore';
  await a.post('/api/solo', { restore: true });
  await until(() => a.avr.state.soloPending === true || !store.cfg.soloBackup, 16000);
  assert.ok(store.cfg.soloBackup, 'gardée : l\'avant gauche n\'a jamais été relu à son niveau');
  stop(a);
});

test('ampli à une autre adresse, même MAC, remise automatique refusée : récupérable à la main', async () => {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  dev.state.levels = ORIGINAL.map((v, i) => (i === 2 ? v : 26));   // resté isolé
  const handle = dev.handle;
  dev.handle = (c) => (/^\d{14,}ILV$/.test(c) ? ['E04'] : handle(c));
  const store = storeWith(backup({ host: '10.0.0.9' }));   // même MAC que l'ampli simulé
  const a = rig({ dev, store });
  a.avr.connect('x', 8102); await a.synced();
  await until(() => a.avr.state.soloPending === true || a.avr.state.soloBlocked, 20000);
  assert.equal(a.avr.state.soloBlocked ?? null, null);
  assert.equal(a.avr.state.soloPending, true);
  stop(a);
});

test('interface : le caisson n\'est jamais dit « Joue en ce moment », l\'ampli l\'annonce actif sans rien lui envoyer', () => {
  const L = load(['core.js', 'view-speakers.js']);
  L.run(`App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.meta.channelNames = {}; App.status = 'connected';
    App.state = { model: 'X', mode: '0001', levels: [50, 50, 50, 50, 50, 50], audio: { input: [], output: [1, 0, 1, 0, 0, 1] }, ssc: {}, spk: 0, params: {} };`);
  const App = L.run('App'), view = App.views.speakers;
  view.update(App.state);
  const badge = (t) => !!L.find(view.el, (d) => d.tag === 'span' && /badge/.test(d.a.class || '') && d.p.textContent === t);
  assert.ok(badge('Joue en ce moment'), 'avant gauche');
  const rows = L.all(view.el).filter((e) => e._.tag === 'tr');
  rows.at(-1).fire('click');   // le caisson, dernier du tableau
  assert.ok(badge('état inconnu'));
});
