'use strict';
// Revue du 13 décembre 2026 (deux relectures externes, chaque point vérifié puis reproduit) : défauts de l'interface.
// Les scripts de public/ tournent ici sur un faux DOM (test/_dom.js), sans navigateur.
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, tick } = require('./_dom');

// ---------- Fenêtre partagée <dialog id="dlg"> ----------

test('sauvegarde : « Restaurer » puis « Confirmer » restaure vraiment', async () => {
  // Le bouton fermait la fenêtre puis demandait confirmation dans la même tâche : l'événement « close » de la première
  // fermeture, mis en file par le navigateur, arrivait sur la confirmation et y répondait « non » avant tout clic.
  // « Confirmer » ne faisait alors plus rien (vérifié dans Chrome : aucun appel, aucun message).
  const L = load(['core.js', 'diag.js', 'view-more.js']);
  L.run('backupDialog()');
  const area = L.find(L.dlg.kids, (d) => d.tag === 'textarea');
  area.value = JSON.stringify({ app: 'pioneer-remote', presets: [], config: { maxVolume: 140 }, local: { theme: 'light' } });
  L.dlgFind('Restaurer').fire('click');
  await tick();
  assert.equal(L.dlg.open, true, 'la confirmation est affichée');
  L.dlgFind('Confirmer').fire('click');
  await tick();
  assert.deepEqual(L.calls.filter((c) => c.path.startsWith('/api/config')).map((c) => c.body), [{ maxVolume: 140 }]);
  assert.equal(L.mem['pr:theme'], JSON.stringify('light'));
});

test('confirmation : fermée par Échap, elle répond toujours « non »', async () => {
  const L = load(['core.js']);
  L.run("var answer = 'pending'; confirmDialog('Titre', 'Texte').then((v) => { answer = v; });");
  await tick();
  assert.equal(L.run('answer'), 'pending');
  L.dlg.close();   // Échap ou clic hors de la fenêtre
  await tick();
  assert.equal(L.run('answer'), false);
});

test('fiche de l\'ampli ouverte juste après la fermeture d\'une autre fenêtre : elle reste suivie en direct', async () => {
  // Même cause : après l'accord à la vérification de compatibilité, la fenêtre d'accord se ferme et la fiche s'ouvre
  // dans la même tâche. Le « close » en retard coupait le rafraîchissement de la fiche, qui restait figée.
  const L = load(['core.js', 'diag.js']);
  L.run("$('#dlg').showModal(); $('#dlg').onclose = null; $('#dlg').close(); ampDialog();");
  await tick();
  assert.equal(L.dlg.open, true);
  assert.equal(L.run("typeof ampRefresh === 'function'"), true, 'rafraîchissement toujours branché');
  assert.equal(L.dlg.dataset.sheet, 'amp');
  L.dlg.close();   // vraie fermeture : tout est débranché
  await tick();
  assert.equal(L.run('ampRefresh'), null);
});

// ---------- Enceintes ----------

test('enceintes : après « 0 dB », le curseur suit de nouveau l\'enceinte choisie', async () => {
  // Le bouton envoyait « input » sans « change » : le curseur se croyait encore tenu et n'était plus mis à jour, il
  // affichait 0 dB pour toutes les enceintes choisies ensuite.
  const L = load(['core.js', 'view-speakers.js']);
  L.run(`App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.meta.channelNames = {}; App.status = 'connected';
    App.state = { model: 'X', mode: '0001', levels: [56, 44, 56, 50, 50, 60], audio: null, ssc: {}, spk: 0, params: {} };`);
  const App = L.run('App'), view = App.views.speakers;
  view.update(App.state);
  const slider = L.find(view.el, (d) => d.tag === 'input' && d.a['aria-label'] === "Niveau de l'enceinte");
  const rows = L.all(view.el).filter((e) => e._.tag === 'tr' && e._.on.click);
  assert.equal(+slider._.p.value, 56, 'FL choisie au départ');
  L.find(view.el, (d) => d.tag === 'button' && d.p.textContent === '0 dB').fire('click');
  await tick(200);
  assert.deepEqual(L.calls.at(-1)?.body.values.slice(0, 2), [50, 44], '0 dB envoyé pour FL seulement');
  rows[1].fire('click');   // canal C, niveau réel 44 (−3 dB)
  assert.equal(+slider._.p.value, 44);
});

// ---------- Aide ----------

test('aide : la recherche trouve aussi les mots de la langue affichée', async () => {
  // Elle ne cherchait que dans les textes français d'origine : en anglais, « subwoofer » ne trouvait aucune des entrées
  // qui l'affichent (mesuré sur le vrai dictionnaire anglais : 0 entrée sur 11).
  const en = { 'Caisson': 'Subwoofer', 'Enceinte des graves.': 'The speaker for low frequencies.', 'Dialogue': 'Dialogue', 'Renforce les voix.': 'Makes voices clearer.' };
  const L = load(['core.js', 'view-help.js'], { extra: { I18N: { LANGS: {}, lang: 'en', t: (s) => en[s] || s, set() {} } } });
  L.run("App.meta.glossary = [{ title: 'Son', items: [['Caisson', 'Enceinte des graves.'], ['Dialogue', 'Renforce les voix.']] }]; App.meta.params = {};");
  const view = L.run('App').views.help;
  const search = L.find(view.el, (d) => d.tag === 'input');
  const terms = () => L.all(view.el).filter((e) => e._.tag === 'dt').map((e) => e._.p.textContent);
  const type = (text) => { search.value = text; search.fire('input'); return terms(); };
  assert.deepEqual(type('subwoofer'), ['Caisson'], 'mot anglais lu à l\'écran');
  assert.deepEqual(type('voices'), ['Dialogue']);
  assert.deepEqual(type('graves'), ['Caisson'], 'le texte français d\'origine reste trouvé');
  assert.deepEqual(type('zzz'), []);
});

// ---------- Carte « Voix et basses » ----------

const cmds = (L) => L.calls.filter((c) => c.path === '/api/cmd').map((c) => c.body);

function emphasis() {
  const L = load(['core.js', 'emphasis.js']), App = L.run('App');
  L.run(`App.meta.channels = ['FL', 'C', 'FR', 'SL', 'SR', 'SW']; App.status = 'connected';
    App.meta.params = { ATH: { type: 'enum', label: 'Dialog Enhancement', options: { 0: 'Off', 1: 'Flat', 2: 'Up 1', 3: 'Up 2', 4: 'Up 3', 5: 'Up 4' } }, ATM: { type: 'enum', label: 'LFE', options: { 0: '0 dB', 1: '-5 dB' } } };
    App.state = { model: 'VSX-921', levels: [50, 30, 50, 50, 50, 44], params: { ATH: 0, ATM: 0 }, bass: 0, tone: false };`);
  const card = L.run('EmphasisCard()');
  card.update(App.state);
  const slider = (label) => L.find(card.el, (d) => d.tag === 'input' && d.a['aria-label'] === label);
  // Pas au clavier : ni appui ni glissement, la valeur passe telle quelle
  const move = async (label, v) => { const r = slider(label); r.value = v; r.fire('input'); r.fire('change'); await tick(200); };
  const tap = async (label) => { L.find(card.el, (d) => d.tag === 'button' && d.p.textContent === label).fire('click'); await tick(100); };
  // [centre, caisson] de la dernière écriture de niveaux
  const written = () => { const c = L.calls.filter((x) => x.path === '/api/levels').pop(); return c ? [c.body.values[1], c.body.values[5]] : null; };
  return { L, App, card, slider, move, tap, written };
}

test('voix et basses : relatifs au réglage d\'origine, que « Réglage d\'origine » rétablit', async () => {
  const { move, tap, written } = emphasis();
  await move('Voix', 6); assert.deepEqual(written(), [36, 44], 'centre +3 dB depuis son réglage (−10 dB)');
  await move('Basses', 6); assert.deepEqual(written(), [36, 50], 'caisson +3 dB, centre gardé');
  await move('Voix', 0); assert.deepEqual(written(), [30, 50]);
  await tap("Réglage d'origine"); assert.deepEqual(written(), [30, 44], 'réglage d\'origine');
});

test('voix et basses : un calibrage refait ailleurs devient le réglage d\'origine', async () => {
  // Une fois la carte utilisée, un calibrage MCACC ou un réglage à la main : sans cela, le geste suivant et « Réglage
  // d'origine » réécrivaient les anciens niveaux.
  const { L, App, card, slider, move, tap, written } = emphasis();
  await move('Voix', 6); assert.deepEqual(written(), [36, 44]);
  App.state = { ...App.state, levels: [50, 46, 50, 50, 50, 52] };   // calibrage refait : centre −2 dB, caisson +1 dB
  // Bien après la dernière écriture de la carte (pas l'écho de ses propres niveaux)
  const now = Date.now; L.ctx.Date = class extends Date { static now() { return now() + 60000; } };
  card.update(App.state); L.ctx.Date = Date;
  assert.equal(+slider('Voix').value, 0, 'curseurs revenus à 0 sur le nouveau réglage');
  await move('Basses', 6); assert.deepEqual(written(), [46, 58], 'caisson +3 dB depuis le nouveau calibrage');
  await tap("Réglage d'origine"); assert.deepEqual(written(), [46, 52], 'retour au nouveau calibrage, pas à l\'ancien');
});

test('voix et basses : rien n\'est écrit sur un niveau inconnu', async () => {
  const { L, App, card, move, written } = emphasis();
  App.state = { ...App.state, levels: [50, null, 50, 50, 50, 44] };
  card.update(App.state);
  assert.equal(L.find(card.el, (d) => d.a.class === 'emph-row')._.p.hidden, true, 'pas d\'enceinte du milieu connue : curseur Voix masqué');
  await move('Basses', 2); assert.deepEqual(written(), [null, 46], 'le centre inconnu n\'est pas inventé');
  App.state = { ...App.state, levels: null };
  card.update(App.state);
  const before = L.calls.length;
  await move('Basses', 4);
  assert.equal(L.calls.filter((c, i) => i >= before && c.path === '/api/levels').length, 0, 'niveaux pas encore lus : aucune écriture');
});

test('voix et basses : en mode Stéréo, la voix ne passe pas par l\'enceinte du milieu ; un geste pour passer en mode Film', async () => {
  const { L, App, card } = emphasis();
  App.meta.modes = { '0001': 'STEREO', '0006': 'AUTO SURROUND', '0010': 'STANDARD', '0013': 'PRO LOGIC2 MOVIE' };
  const box = () => L.find(card.el, (d) => /emph-stereo/.test(d.a.class || ''))._.p;
  App.state = { ...App.state, mode: '0001' }; card.update(App.state);
  assert.equal(box().hidden, false, 'avertissement en Stéréo');
  L.find(card.el, (d) => d.tag === 'button' && d.p.textContent === 'Passer en mode Film').fire('click');
  await tick(100);
  assert.deepEqual(cmds(L).at(-1), { name: 'modeSet', arg: '0013' });
  App.state = { ...App.state, mode: '0013' }; card.update(App.state);
  assert.equal(box().hidden, true, 'rien à dire hors Stéréo');
});

// ---------- Lien de soutien ----------

test('lien de soutien : son nom, lu sur le site, est affiché comme du texte, jamais comme du HTML', async () => {
  // Le nom était collé dans innerHTML : un site passé en d'autres mains pouvait faire exécuter du code dans l'appli
  // (changer la limite de volume, par exemple). L'adresse, elle, était déjà contrôlée.
  const L = load(['core.js', 'diag.js']);
  const trap = '<img src=x onerror="fetch(\'/api/config\',{method:\'POST\'})">';
  L.mem['pr:supportLink'] = JSON.stringify({ url: 'https://ko-fi.com/someone', name: trap });
  const card = L.run('AboutCard()');
  const btn = L.find(card, (d) => d.tag === 'button' && /primary/.test(d.a.class || d.p.className || ''));
  assert.ok(btn, 'bouton de soutien présent');
  assert.equal(btn._.p.hidden, false);
  assert.ok(!String(btn._.p.innerHTML || '').includes('onerror'), 'rien du site dans innerHTML');
  const label = L.all(btn).map((e) => e._.p.textContent).find((t) => t && t.startsWith('Soutenir sur '));
  assert.equal(label, `Soutenir sur ${trap}`, 'le nom est un texte, montré tel quel');
});

// ---------- Rapport : confidentialité ----------

const Diag = require('../public/journal');
const Guided = require('../public/guided');
const NAME = 'MyLivingRoom', MAC = '001122334455';
const rcv = { model: 'SC-LX58', firmware: '1.0', friendlyName: NAME, mac: MAC, params: {}, names: {} };
const line = (t, dir, text) => ({ t, dir, text });
const leaks = (o) => ({ name: JSON.stringify(o).includes(NAME), mac: JSON.stringify(o).includes('334455') });

test('rapport : une réponse en retard ne fait pas sortir la MAC ni le nom réseau par le résumé', () => {
  // La trace était masquée, mais le résumé était calculé sur la trace brute : une réponse « SVB… » ou « SSO… » arrivée
  // après la commande suivante (ampli lent, Wi-Fi) y était recopiée telle quelle, sous cette commande.
  const late = [line(0, 'tx', '?SVB'), line(100, 'tx', '?SSO'), line(1700, 'tx', 'VU'), line(1750, 'rx', 'VOL121'),
    line(1800, 'rx', `SVB${MAC}`), line(1850, 'rx', `SSO07"${NAME}"`)];
  const r = Diag.buildReport({ state: rcv, host: '192.168.1.20', trace: late });
  assert.deepEqual(leaks(r), { name: false, mac: false });
  assert.deepEqual(r.summary.writes, [{ cmd: 'VU', n: 1, answers: ['VOL121', 'SVB00:11:22:xx:xx:xx', 'SSO(masked)'] }], 'le résumé garde la forme des réponses');
  // La fiche « Mon ampli fonctionne » annonce n'emporter ni nom réseau ni adresse : elle garde ce résumé
  assert.deepEqual(leaks(Diag.buildProfile({ state: rcv, host: '192.168.1.20', trace: late })), { name: false, mac: false });
});

test('rapport : les échanges de la découverte guidée sont masqués comme la trace', () => {
  const ex = Guided.exchange([line(10, 'tx', 'MO'), line(20, 'rx', 'MUT0'), line(30, 'rx', `SVB${MAC}`), line(40, 'rx', `SSO07"${NAME}"`)], 0);
  const guided = Guided.result([{ id: 'mute', verdict: 'yes', echo: true, restored: true, ...ex }]);
  const r = Diag.buildReport({ state: rcv, trace: [], guided });
  assert.deepEqual(leaks(r), { name: false, mac: false });
  assert.deepEqual(r.guided.steps[0].answers, ['MUT0', 'SVB00:11:22:xx:xx:xx', 'SSO(masked)']);
  assert.deepEqual(r.guided.steps[0].sent, ['MO']);
  assert.equal(r.guided.steps[0].verdict, 'yes', 'le reste de la découverte est inchangé');
  assert.deepEqual(guided.steps[0].answers[1], `SVB${MAC}`, 'le résultat d\'origine n\'est pas modifié');
});

// ---------- Enceintes de plafond et second caisson ----------

const { CHANNELS, CHANNEL_NAMES, parseLine } = require('../lib/protocol');
function speakersView(levels) {
  const L = load(['core.js', 'view-speakers.js']);
  const App = L.run('App');
  App.meta.channels = CHANNELS; App.meta.channelNames = CHANNEL_NAMES; App.status = 'connected';
  App.state = { model: 'SC-LX58', mode: '0001', levels, levelsMode: 'CLV', audio: null, ssc: {}, spk: 0, params: {} };
  const view = App.views.speakers;
  view.update(App.state);
  const rows = () => L.all(view.el).filter((e) => e._.tag === 'tr' && e._.on.click)
    .map((tr) => L.all(tr).filter((e) => e._.tag === 'td').map((td) => td._.p.textContent ?? td._.kids.filter((k) => typeof k === 'string' || k.nodeType === 3).map((k) => k.data ?? k).join('')));
  return { L, App, view, rows };
}
const levelsOf = (known) => CHANNELS.map((c) => (c in known ? known[c] : null));
const BASE = { FL: 50, C: 50, FR: 50, SL: 50, SR: 50, SBL: 50, SBR: 50, SW: 50, FHL: 50, FHR: 50, FWL: 50, FWR: 50 };

test('enceintes : celles de plafond et le second caisson sont nommés et affichés quand l\'ampli les donne', () => {
  // Un SC-LX58 des rapports reçus les donne (plafond arrière à −2,5 dB et −1 dB) : elles n'apparaissaient nulle part,
  // mais « Tous à 0 dB » les remettait à zéro.
  for (const c of ['TML', 'TMR', 'TRL', 'TRR', 'SW2']) assert.ok(CHANNEL_NAMES[c], `nom de ${c}`);
  const atmos = speakersView(levelsOf({ ...BASE, TML: 50, TMR: 50, TRL: 45, TRR: 48, SW2: 50 }));
  const shown = atmos.rows();
  assert.deepEqual(shown.filter((r) => /Plafond|Caisson 2/.test(r[0])).map((r) => [r[0], r[2]]),
    [['Plafond milieu G', '0.0 dB'], ['Plafond milieu D', '0.0 dB'], ['Plafond arrière G', '-2.5 dB'], ['Plafond arrière D', '-1.0 dB'], ['Caisson 2', '0.0 dB']]);
  // Ampli sans ces enceintes (SC-LX87, VSX-830) : rien de plus qu'avant
  const plain = speakersView(levelsOf(BASE));
  assert.equal(plain.rows().some((r) => /Plafond|Caisson 2/.test(r[0])), false);
  assert.equal(plain.rows().length, 13);
});

test('enceintes : un niveau que l\'ampli n\'a pas donné s\'affiche « — », pas 0 dB', () => {
  const v = speakersView(levelsOf({ ...BASE, SL: null }));
  const sl = v.rows().find((r) => r[0] === 'Surround G');
  assert.equal(sl[2], '—');
});

test('calibrage et distances : le second caisson et « SW1 » sont lus', () => {
  // Le filtre n'acceptait que des lettres : « SW1 » et « SW2 » étaient ignorés
  assert.deepEqual(parseLine('SSR01SW252'), { path: 'mcacc.01.SW2', value: 1 });
  assert.deepEqual(parseLine('SSR01SW152'), { path: 'mcacc.01.SW', value: 1 });
  assert.deepEqual(parseLine('SSS01SW20000350'), { path: 'distances.01.SW2', value: '0000350' });
  assert.deepEqual(parseLine('SSR01TML50'), { path: 'mcacc.01.TML', value: 0 });
});

test('enceintes : un ampli à bloc de niveaux unique (VSX-1021) ne montre aucune enceinte de plafond', () => {
  // Son bloc compte 17 valeurs : les dernières ne sont pas des enceintes de plafond. Seul un ampli qui répond enceinte
  // par enceinte (« ?TMLCLV ») les fait apparaître.
  const L = load(['core.js', 'view-speakers.js']);
  const App = L.run('App');
  App.meta.channels = CHANNELS; App.meta.channelNames = CHANNEL_NAMES; App.status = 'connected';
  App.state = { model: 'VSX-1021', mode: '0001', levels: Array(17).fill(50), levelsMode: 'ILV', audio: null, ssc: {}, spk: 0, params: {} };
  const view = App.views.speakers;
  view.update(App.state);
  const names = L.all(view.el).filter((e) => e._.tag === 'tr' && e._.on.click).map((tr) => L.all(tr).filter((e) => e._.tag === 'td')[0]._.p.textContent);
  assert.equal(names.length, 13);
  assert.equal(names.some((n) => /Plafond|Caisson 2/.test(n)), false);
  const marks = L.all(view.el).filter((e) => e._.tag === 'g' && /Plafond|Caisson 2/.test(e._.a['aria-label'] || ''));
  assert.equal(marks.length, 5);
  assert.deepEqual(marks.map((g) => g._.p.style.display), Array(5).fill('none'), 'ni sur le plan de la pièce');
});
