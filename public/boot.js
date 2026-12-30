'use strict';
// Démarrage : navigation, barre du haut, bannières, raccourcis clavier, écran de connexion/découverte, mode démo.
applyTheme();

const ORDER = ['home', 'speakers', 'sound', 'video', 'install', 'zone2', 'radio', 'remote', 'presets', 'help', 'terminal', 'system'];
const PRIMARY = ['home', 'speakers', 'sound', 'presets'];       // barre du bas sur mobile ; le reste est dans « Plus »
const DESC = {
  home: 'Volume, entrées et emphase en un coup d\'œil.', install: "Calibration, HDMI, gestion de l'ampli, entrées.", remote: "Naviguer dans les menus de l'ampli.", speakers: 'La salle, les enceintes et leurs niveaux.',
  sound: 'Emphase, modes d\'écoute et réglages audio.', video: 'Convertisseur, résolution et réglages d\'image.',
  zone2: 'Piloter les zones secondaires.', radio: 'Tuner FM/AM et mémoires.', terminal: 'Envoyer des codes bruts au récepteur.',
  system: 'Sécurité, apparence, démo et raccourcis.', help: "Explications de toutes les fonctions de l'ampli.",
};
const main = $('#views');
const navBtn = (id, host) => host.append(h('button', { class: 'navbtn', 'data-view': id, type: 'button', html: `${icon(App.views[id].icon)}<span>${App.views[id].title}</span>`, onclick: () => { App.show(id); closeMore(); } }));
for (const id of ORDER) {
  const v = App.views[id];
  v.el.setAttribute('id', `view-${id}`);
  if (DESC[id]) v.el.prepend(h('div', { class: 'view-head' }, h('div', {}, h('h1', { text: v.title }), h('p', { text: DESC[id] })),
    h('button', { class: 'btn small fold-all', type: 'button', hidden: true, text: 'Tout replier', onclick: () => Sections.foldAll(v.el) })));
  main.append(v.el);
  Sections.adopt(v.el);   // sections repliables + aide « ? » (voir sections.js)
  navBtn(id, $('#navlist'));
  if (PRIMARY.includes(id)) navBtn(id, $('#bottomnav'));
}
// « Plus » (mobile)
const moreList = $('#moreList'), moreSheet = $('#moreSheet');
for (const id of ORDER.filter((i) => !PRIMARY.includes(i))) navBtn(id, moreList);
const moreBtn = h('button', { class: 'navbtn', type: 'button', id: 'moreBtn', 'aria-expanded': 'false', html: `${icon('more')}<span>Plus</span>`, onclick: () => (moreSheet.hidden ? openMore() : closeMore()) });
$('#bottomnav').append(moreBtn);
function openMore() { moreSheet.hidden = false; moreBtn.setAttribute('aria-expanded', 'true'); }
function closeMore() { moreSheet.hidden = true; moreBtn.setAttribute('aria-expanded', 'false'); }
moreSheet.addEventListener('click', (e) => { if (e.target === moreSheet) closeMore(); });
// L'onglet « Plus » est marqué actif quand l'écran affiché est l'un des siens ; tout changement d'écran referme le panneau
const markMore = (id) => moreBtn.classList.toggle('active', !!id && !PRIMARY.includes(id));
App.on('view', (id) => { markMore(id); closeMore(); });
markMore(App.current);

$('#topPower').innerHTML = icon('power'); $('#topMute').innerHTML = icon('mute');
$('#topPower').onclick = () => App.togglePower();
$('#topMute').onclick = () => App.cmd(App.state?.mute ? 'muteOff' : 'muteOn');
$('#standbyOn').onclick = () => App.cmd('powerOn');
$('#shortcutsBtn').innerHTML = `${icon('keyboard')}<span>Raccourcis</span>`;
$('#shortcutsBtn').onclick = () => showShortcuts();

// Thème clair / sombre
const topTheme = $('#topTheme');
function syncThemeIcon() { topTheme.innerHTML = icon(document.documentElement.dataset.theme === 'light' ? 'moon' : 'sun'); }
topTheme.onclick = () => { store.set('theme', document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'); applyTheme(); syncThemeIcon(); };
syncThemeIcon();

/* --- barre de synchronisation initiale + bannières --- */
const syncbar = $('#syncbar'), syncFill = $('#syncbar i');
let syncHide;
App.on('sync', ({ remaining, total }) => {
  clearTimeout(syncHide);
  if (!total || remaining === 0) { syncFill.style.width = '100%'; syncHide = setTimeout(() => syncbar.classList.remove('on'), 500); return; }
  syncbar.classList.add('on'); syncFill.style.width = `${Math.round((1 - remaining / total) * 100)}%`;
});
const demoBanner = $('#demoBanner'), standbyBanner = $('#standbyBanner'), netStandbyBanner = $('#netStandbyBanner');
// Veille réseau coupée (STJ = 0) : l'ampli éteint ne répond plus, cause fréquente de « l'appli ne trouve plus l'ampli »
const netStandbyKey = () => `${App.host || ''}`;
$('#netStandbyOn').onclick = () => App.api('/api/set', { code: 'STJ', value: 1 }).then(() => App.toast('Veille réseau activée')).catch(() => {});
$('#netStandbyHide').onclick = () => { store.set('netStandbyHidden', [...new Set([...(store.get('netStandbyHidden', []) || []), netStandbyKey()])].slice(-10)); updateBanners(); };
$('#demoExit').onclick = () => App.api('/api/demo', { on: false });
// Ampli à commandes réduites : on explique pourquoi des écrans manquent, une fois par modèle
const limitedBanner = $('#limitedBanner'), limitedKey = () => `${App.state?.model || App.host || ''}`;
$('#limitedHide').onclick = () => { store.set('limitedHidden', [...new Set([...(store.get('limitedHidden', []) || []), limitedKey()])].slice(-10)); updateBanners(); };
// Modèle pas encore confirmé : la découverte guidée est proposée une fois (jamais en démo, ni en veille, ni tant que le
// bandeau des commandes réduites est affiché : un message à la fois)
const discoverBanner = $('#discoverBanner'), discoverKey = () => `${App.state?.model || ''}`;
$('#discoverGo').onclick = () => guidedDialog();
$('#discoverHide').onclick = () => { store.set('discoverHidden', [...new Set([...(store.get('discoverHidden', []) || []), discoverKey()])].slice(-20)); updateBanners(); };
// Chaque bandeau dit s'il a quelque chose à montrer ; Diag.banners choisit : l'état toujours, un seul conseil à la fois.
const BANNERS = { demo: demoBanner, standby: standbyBanner, netStandby: netStandbyBanner, limited: limitedBanner, discover: discoverBanner,
  update: $('#updateBanner'), playTest: $('#playTestBanner'), news: $('#newsBanner') };
function updateBanners() {
  const on = App.status === 'connected', model = App.state?.model, hid = (k, key) => (store.get(k, []) || []).includes(key);
  const show = Diag.banners({
    demo: !!App.demo,
    standby: on && App.state?.power === false,
    limited: on && !!App.state?.limited && !hid('limitedHidden', limitedKey()),
    netStandby: on && App.state?.params?.STJ === 0 && !hid('netStandbyHidden', netStandbyKey()),
    discover: on && !App.demo && !!model && App.state.power !== false
      && !Guided.isConfirmed(model, store.get('confirmedModels', [])) && !App.guidedFor(model) && !hid('discoverHidden', model),
    ...bannerWants(),
  });
  for (const [k, el] of Object.entries(BANNERS)) if (el) el.hidden = !show.includes(k);
}
App.on('status', updateBanners);
const _render = App.render.bind(App);
App.render = function render() { _render(); updateBanners(); rememberAvr?.(); window.newsRefresh?.(); };

/* --- connexion --- */
const overlay = $('#connectOverlay'), msg = $('#connMsg'), connHelp = $('#connHelp');
const connState = $('#connState'), connDetail = $('#connDetail'), connWhy = $('#connWhy'), connActions = $('#connActions');
// lastTarget : dernier récepteur visé (bouton « Reconnecter ») ; lostHost : adresse qui vient d'échouer (voir rememberAvr)
// moveNotice : la recherche a mené à une autre adresse ; « retrouvé » n'est dit qu'une fois la MAC comparée (rememberAvr)
var lastTarget = null, lostHost = null, moveNotice = false;   // var : render() peut appeler rememberAvr avant cette ligne
let wasConnected = false, retrying = false;
connWhy.innerHTML = icon('alert');
function setMsg(t, err) { msg.textContent = t || ''; msg.className = 'muted msg' + (err ? ' err' : ''); }
// Panne de connexion : une ligne (icône, titre court, adresse) et deux gestes, « Reconnecter » et « Rechercher sur le
// réseau » (l'adresse IP de l'ampli a pu changer). Le détail (conseils, ports testés, texte brut de l'erreur) ne
// s'ouvre qu'en touchant l'icône.
function showDetail(on) { connDetail.hidden = !on; connWhy.setAttribute('aria-expanded', on ? 'true' : 'false'); }
// Une seule annonce à la fois : tant que l'appli réessaie d'elle-même, la ligne d'état ne change pas à chaque tentative.
// À l'allumage de l'ampli, titre, adresse, message et journal de recherche se remplaçaient toutes les deux secondes.
//   p.wait : attente calme (roue, phrase d'aide) ; sinon panne ou explication (icône, détail)
function setConnState(p) {
  connState.hidden = connActions.hidden = !p;
  $('#connLead').hidden = !!p;
  $('#btnDiscover').hidden = !!p;
  connReport.hidden = !p;
  connState.classList.toggle('waiting', !!p?.wait);
  $('#connSpin').hidden = !p?.wait; connWhy.hidden = !!p?.wait;
  $('#connHint').hidden = !p?.hint; $('#connHint').textContent = p?.hint || '';
  if (!p) { showDetail(false); return; }
  if (p.wait) showDetail(false);
  $('#connTitle').textContent = p.title; $('#connSub').textContent = p.sub || '';
  $('#connAdvice').textContent = p.advice || ''; $('#connRaw').textContent = p.raw || '';
  waitShown = !!p.wait;
  syncConnButtons();
}
let waitShown = false, choosing = null;   // choosing : adresse choisie, pas encore visée par le moteur
// Paquet d'allumage possible : il porte la MAC de l'ampli. Certains ne la donnent pas (« 000000000000 » sur un VSX-921).
function canWake(mac) {
  const hex = String(mac || '').replace(/[^0-9a-f]/gi, '');
  return hex.length === 12 && !/^(?:0{12}|f{12})$/i.test(hex);
}
function syncConnButtons() {
  const known = lastTarget && retrying && !App.demo;
  $('#btnWake').hidden = !(known && canWake(recentOf(lastTarget.host)?.mac) && !waking());
  $('#btnReconnect').hidden = !lastTarget || waitShown || !$('#btnWake').hidden;
  $('#btnStop').hidden = !known || scanning;   // pendant une recherche, un seul bouton pour arrêter : le sien
}
// Ampli déjà utilisé, retrouvé à une autre adresse mais pas encore rejoint (il démarre) : son entrée est encore à
// l'ancienne adresse ; sans ce lien, il passait pour un inconnu et l'attente calme laissait place aux alertes.
var movedTo = null, movedFrom = null;
const listed = (host) => (store.get('recentAvrs', []) || []).find((x) => x.host === host) || null;
const recentOf = (host) => listed(host) || (host && host === movedTo ? listed(movedFrom) : null);
const sameAvr = (a, b) => a === b || (!!recentOf(a) && recentOf(a).host === recentOf(b)?.host);
App.on('relocated', (d) => noteMove(d.from, d.to));
function noteMove(from, to) { const at = listed(from) ? from : recentOf(from)?.host; if (at) { movedFrom = at; movedTo = to; } }
// Nom de l'ampli visé, s'il a déjà servi ; sinon son adresse
const targetName = (host) => { const r = recentOf(host); return r?.name || (r?.model ? `Pioneer ${r.model}` : host || ''); };
// Série d'échecs en cours sur un ampli déjà utilisé. Il met jusqu'à une minute à rouvrir son réseau une fois allumé :
// d'ici là, une attente ; ensuite seulement, le diagnostic (qui ouvre d'autres connexions vers lui).
const CALM_MS = 60000;
let waitSince = 0, waitHost = null, wakeAt = 0, calmTimer = null;
const waking = () => !!wakeAt && Date.now() - wakeAt < CALM_MS;
function showWait(host) {
  if (!waitSince || !sameAvr(waitHost, host)) waitSince = Date.now();
  waitHost = host;
  setConnState({ wait: true, title: waking() ? 'Allumage du récepteur…' : 'Connexion à ton récepteur…', sub: targetName(host),
    hint: "S'il vient d'être allumé, son réseau met jusqu'à une minute à répondre. L'appli se connecte toute seule." });
}
const calm = (host) => !!recentOf(host) && (waking() || (sameAvr(waitHost, host) && Date.now() - waitSince < CALM_MS));
const endWait = () => { waitSince = 0; waitHost = null; wakeAt = 0; clearTimeout(calmTimer); };
connWhy.onclick = () => showDetail(connDetail.hidden);
// Rapport possible sans connexion : proposé dès qu'une connexion ou une recherche échoue. Il porte ce que la recherche a
// vu (scanFound), le modèle annoncé par le récepteur visé et le dernier test de ses ports (lastTest).
let scanFound = [], lastTest = null;
const connReport = $('#btnConnReport');
$('#btnConnReport').onclick = () => reportDialog();
App.discovery = () => {
  const host = (App.status === 'connected' ? App.host : lastTarget?.host || App.host) || null;
  return { target: (store.get('announced', []) || []).find((d) => d?.host === host) || null, found: scanFound, test: lastTest && lastTest.host === host ? lastTest : null };
};
// Allumer : le récepteur en veille avec sa veille réseau répond à l'appli ; sinon un paquet « Wake-on-LAN » est tenté.
// Rien au bout d'une minute : l'appli dit quel réglage le permet.
let wakeFailed = false;
$('#btnWake').onclick = async () => {
  if (!lastTarget) return;
  const host = lastTarget.host;
  wakeAt = Date.now(); wakeFailed = false; waitSince = 0; setMsg('');
  hideDiag(); diagFor = null; showWait(host);
  clearTimeout(calmTimer);
  calmTimer = setTimeout(() => {
    if (App.status === 'connected' || !lastTarget || !sameAvr(lastTarget.host, host)) return;
    wakeAt = 0; wakeFailed = true; showWakeFailed(lastTarget.host);
  }, CALM_MS);
  try { await App.api('/api/wake', { mac: recentOf(host)?.mac }); } catch { endWait(); }
};
function showWakeFailed(host) {
  setConnState({ title: "Le récepteur ne s'est pas allumé", sub: targetName(host),
    hint: "Allume-le avec sa télécommande ou sa face avant. Pour pouvoir l'allumer depuis l'appli, active « Network Standby » dans le menu Network Setup du récepteur." });
}
$('#btnStop').onclick = () => { endWait(); wakeFailed = false; setMsg(''); App.api('/api/stop').catch(() => {}); };
$('#btnStopScan').onclick = () => { App.api('/api/discover/stop').catch(() => {}); };
$('#btnReconnect').onclick = () => { if (lastTarget) connect(lastTarget.host, lastTarget.port, lastTarget.proto); };
// Pourquoi la connexion échoue : conclusion du diagnostic (lib/discovery-core.js) et quoi faire, d'après les pannes
// les plus signalées par les utilisateurs de récepteurs Pioneer (adresse qui change, carte réseau figée, port occupé).
const DIAG_HELP = {
  unreachable: ['Aucun appareil ne répond à cette adresse.', [
    "Allume le récepteur avec sa télécommande ou sa face avant : si sa veille réseau est désactivée, il est injoignable une fois éteint.",
    "Son adresse IP a peut-être changé : relance la recherche, puis réserve-lui une adresse fixe dans ta box ou ton routeur.",
    "Vérifie que cet appareil est sur le même réseau Wi-Fi que le récepteur (pas le réseau invité ni les données mobiles).",
    "S'il était joignable et ne l'est plus : débranche-le du secteur quelques minutes, sa carte réseau se fige parfois.",
  ]],
  name: ['Ce nom est introuvable sur le réseau.', [
    "Saisis plutôt l'adresse IP du récepteur, par exemple 192.168.1.20 : elle se lit dans son menu réseau.",
  ]],
  refused: ['Un appareil répond à cette adresse, mais pas comme un récepteur Pioneer.', [
    "Vérifie l'adresse IP dans le menu réseau du récepteur : elle a peut-être changé et appartient maintenant à un autre appareil.",
    "Si c'est bien le récepteur : débranche-le du secteur quelques minutes pour relancer sa carte réseau.",
  ]],
  mute: ['Le récepteur est joignable mais ne répond pas aux commandes.', [
    "Ferme les autres applis ou systèmes qui le pilotent (autre télécommande, domotique) : le port 8102 n'accepte qu'une connexion à la fois.",
    "Sinon débranche-le du secteur quelques minutes pour relancer sa carte réseau.",
  ]],
  // Port eISCP (60128 ou port annoncé par ECN) : confirmé par une trame eISCP réelle, ou seulement ouvert et muet
  eiscpOk: ['Pioneer récents (eISCP)', [
    "L'appareil s'est mis en veille ou le Wi-Fi a décroché. L'appli se reconnecte seule.",
  ]],
  eiscpSilent: ['Le récepteur tarde à répondre : il sort peut-être de veille…', [
    "Allume le récepteur avec sa télécommande ou sa face avant : si sa veille réseau est désactivée, il est injoignable une fois éteint.",
    "Sinon débranche-le du secteur quelques minutes pour relancer sa carte réseau.",
  ]],
};
const diagKey = (d) => (d?.verdict === 'eiscp' ? (d.eiscpVerified ? 'eiscpOk' : 'eiscpSilent') : d?.verdict);
const PORT_STATE = { open: 'ouvert mais muet', refused: 'fermé', none: 'sans réponse' };
let diagFor = null, diagBusy = false;
function hideDiag() { connHelp.innerHTML = ''; }
// Résultat du test : sa conclusion devient le titre de la ligne d'état, les conseils et les ports vont dans le détail
function showDiag(d) {
  if (d?.host) lastTest = d;
  const help = d && DIAG_HELP[diagKey(d)];
  if (!help) { hideDiag(); return; }
  if (connState.hidden) setConnState({ title: help[0], sub: d.host });
  else $('#connTitle').textContent = help[0];
  $('#connAdvice').textContent = '';
  connHelp.innerHTML = '';
  connHelp.append(h('ul', {}, help[1].map((t) => h('li', { text: t }))),
    // Un nœud de texte par élément : chacun est traduit séparément
    !d.ports.length ? '' : h('p', { class: 'muted' }, h('span', { text: `Ports testés sur ${d.host} :` }), d.ports.flatMap((p, i) => [i ? ' · ' : ' ', h('span', { text: `${p.port} ${p.answers ? 'répond' : PORT_STATE[p.state]}` })])),
    h('button', { class: 'btn small', type: 'button', text: 'Refaire le test', onclick: () => runDiag(d.host) }));
}
async function runDiag(host) {
  if (diagBusy || !host) return;
  diagBusy = true;
  try {
    const r = await fetch('/api/diagnose', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host }) });
    const d = await r.json();
    if (r.ok && App.status !== 'connected') showDiag(d);
  } catch { /* diagnostic indisponible : le message d'erreur reste affiché */ }
  diagBusy = false;
}
// Une coupure brève (téléphone qui sort de veille) ne laisse rien au journal ; une coupure qui dure y met une ligne
const outage = Diag.createOutage({ journal: App.journal, away: () => document.hidden });
document.addEventListener('visibilitychange', () => { if (document.hidden) outage.pause(); });
let plainTimer = null, overlayTimer = null;
// Coupure brève après une connexion réussie (retour dans l'appli, Wi-Fi qui décroche un instant) : l'appli reste
// visible, grisée et inerte, pendant la reconnexion automatique ; l'écran de connexion ne vient que si elle tarde
const overlayGate = Diag.createOverlayGate();
let shownAway = false;   // écran de connexion venu pendant que l'appli était cachée
function showOverlay(show) { shownAway = show && (shownAway || (overlay.hidden && document.hidden)); overlay.hidden = !show; $('#app').classList.toggle('reconnecting', !show && App.status !== 'connected'); }
App.on('status', (d) => {
  const on = d.status === 'connected';
  clearTimeout(overlayTimer);
  const gate = overlayGate.update(d, { wasConnected, shown: !overlay.hidden });
  showOverlay(gate.show);
  if (gate.wait) overlayTimer = setTimeout(() => { if (App.status !== 'connected') showOverlay(true); }, gate.wait);
  $('#app').inert = !on;   // sous l'écran de connexion, plus rien n'est atteignable (clavier, lecteur d'écran)
  // WebView sans « inert » (avant Chrome 102) : au moins masqué au lecteur d'écran
  if (typeof HTMLElement === 'function' && !('inert' in HTMLElement.prototype)) $('#app').toggleAttribute('aria-hidden', !on);
  // Autre récepteur choisi : les échecs de l'ancien, encore réessayé jusque-là, ne disent plus rien
  if (!on && choosing && d.host !== choosing && !d.demo) return;
  clearTimeout(plainTimer);
  retrying = d.retry !== false;
  // Le protocole choisi (eISCP annoncé sur un autre port que 60128) reste attaché au même récepteur et au même port
  if (d.host && !d.demo) lastTarget = { host: d.host, port: d.port || null, proto: lastTarget?.host === d.host && (!lastTarget.port || lastTarget.port === d.port) ? lastTarget.proto || null : null };
  if (on) { wasConnected = true; setMsg(''); $('#progressWrap').hidden = true; hideDiag(); diagFor = null; endWait(); wakeFailed = false; setConnState(null); outage.ok(); return; }
  // Tentative en cours : une ligne d'état déjà affichée ne bouge pas
  if (d.status === 'connecting' && !d.demo && d.host && connState.hidden) showWait(d.host);
  if (!connState.hidden) syncConnButtons();
  // Ampli qui redémarre son réseau juste après l'allumage : ni alerte ni diagnostic, l'appli retente toutes les 3 s
  // Fermeture propre (sans erreur) par un ampli qui vient de se mettre en veille : même annonce que la coupure, elle ne
  // passe pas pour une simple reconnexion silencieuse
  if (d.status === 'disconnected' && (d.error || d.standbyDrop) && d.host && !d.demo) {
    if (d.rebooting) { setConnState({ title: 'Le récepteur redémarre son réseau', sub: d.host, advice: "Certains modèles coupent leur réseau une à deux minutes après l'allumage. L'appli se reconnecte seule dès qu'il revient.", raw: d.error }); noteLost(d.host); return; }
    // Ampli mis en veille qui a quitté le réseau peu après (VSX-1122 : sa veille réseau ne se lit pas) : ce n'est pas une
    // panne, c'est son réglage « Network Standby ». Ni alerte ni diagnostic ; l'appli se reconnecte dès qu'il revient.
    if (d.standbyDrop && waking()) { noteLost(d.host); return; }
    if (d.standbyDrop) { setConnState({ title: 'Le récepteur a coupé son réseau en veille', sub: d.host, advice: "Sa veille réseau est sans doute désactivée : rallume-le avec sa télécommande ou sa face avant, l'appli se reconnecte seule. Pour pouvoir l'allumer depuis l'appli, active « Network Standby » dans le menu Network Setup du récepteur.", raw: d.error }); noteLost(d.host); return; }
    // Ampli déjà utilisé qui ne répond pas encore : attente calme, sans alerte ni diagnostic
    if (d.error && calm(d.host)) {
      showWait(d.host); noteLost(d.host); outage.fail(d.error, d.host);
      return;
    }
    // Allumage essayé en vain : son explication reste, le diagnostic n'apprendrait rien de plus
    if (d.error && wakeFailed) { noteLost(d.host); outage.fail(d.error, d.host); return; }
  }
  if (d.status === 'disconnected' && d.error) {
    if (!scanSaid) setMsg('');   // « Aucun récepteur trouvé » reste lisible pendant que l'appli réessaie
    const p = Diag.connectionProblem(d.error), tested = diagFor === d.host && connHelp.childElementCount > 0;
    // Le test de la série en cours a déjà donné sa conclusion : elle reste le titre, seul le texte brut est mis à jour
    if (tested && !connState.hidden) { $('#connSub').textContent = d.host || ''; $('#connRaw').textContent = d.error; }
    else setConnState({ title: p.title, sub: d.host || '', advice: p.advice, raw: d.error });
    // Sans hôte, c'est le flux du serveur local qui s'est coupé (rechargement de la page) : rien à voir avec l'ampli.
    if (d.host) { noteLost(d.host); outage.fail(d.error, d.host); }
    // Un test par série d'échecs sur le même récepteur (les reconnexions automatiques continuent pendant ce temps)
    if (d.host && !d.demo && diagFor !== d.host) { diagFor = d.host; runDiag(d.host); }
  } else if (d.status === 'disconnected' && d.retry === false) {
    // Déconnexion demandée (« Changer de récepteur ») : retour à l'accueil. Une nouvelle tentative passe aussi par cet
    // état une fraction de seconde : on attend de voir si « connexion en cours » suit, pour que l'écran ne saute pas.
    plainTimer = setTimeout(() => { endWait(); setMsg(''); setConnState(null); hideDiag(); diagFor = null; }, 600);
  }
});
// Retour au premier plan ou réseau revenu : nouvelle tentative tout de suite, sans attendre la prochaine tentative
// automatique (espacée jusqu'à 30 s, et suspendue pendant la veille du téléphone)
let reconnectAt = 0;
function reconnectNow() {
  if (document.hidden || App.status !== 'disconnected' || App.demo || !retrying || !wasConnected || !lastTarget || Date.now() - reconnectAt < 3000) return;
  reconnectAt = Date.now();
  // Nouvelle tentative sur la liaison existante : une connexion neuve effaçait tout ce qui avait été lu et la lecture
  // repartait du début
  fetch('/api/reconnect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
}
// Écran de connexion venu pendant l'absence : l'ampli est rejoint en une seconde le plus souvent, « introuvable »
// s'affichait pour rien au retour. Il revient si la reconnexion tarde.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !shownAway || !wasConnected || App.status === 'connected' || !retrying) return;
  overlayGate.restart(); showOverlay(false);
  clearTimeout(overlayTimer);
  overlayTimer = setTimeout(() => { if (App.status !== 'connected') showOverlay(true); }, 5000);
});
document.addEventListener('visibilitychange', reconnectNow);
window.addEventListener('online', reconnectNow);

// Adresse perdue : celle d'un ampli déjà utilisé reste notée quand l'essai suivant échoue à une autre adresse (ampli qui
// démarre à sa nouvelle adresse) ; remplacée, la liste gardait l'ancienne et le même ampli y figurait deux fois.
function noteLost(host) { if (!lostHost || listed(host)) lostHost = host; }
// Appareil trouvé qui est l'ampli que l'appli n'arrive plus à joindre : même modèle, et un seul ampli connu de ce modèle.
// L'annonce UPnP colle la région au modèle (« VSX-921SYXCN5 »).
function lostAgain(d) {
  const from = recentOf(lostHost);
  if (!from?.model || !d?.model || d.source === 'silent' || d.host === lostHost) return false;
  const rest = String(d.model).slice(from.model.length);
  if (!String(d.model).startsWith(from.model) || /^\d/.test(rest)) return false;
  return (store.get('recentAvrs', []) || []).filter((x) => x.model === from.model).length === 1;
}
const logEl = $('#progressLog');
function plog(text, ok) { logEl.append(h('li', { class: ok ? 'ok' : '', text })); logEl.scrollTop = logEl.scrollHeight; while (logEl.childElementCount > 40) logEl.firstChild.remove(); }
App.on('progress', (p) => {
  // Connexion à une adresse saisie : la ligne d'état suffit ; seul le réveil d'un ampli muet, qui peut durer, est dit
  if (p.phase === 'identify') { if (p.message && !/^Recherche du port/.test(p.message)) { $('#connHint').textContent = p.message; $('#connHint').hidden = false; } return; }
  if (!scanning) return;   // recherche finie ou arrêtée : ses dernières progressions arrivent encore
  $('#progressWrap').hidden = false;
  const b = $('#progressBar'), bw = $('#progressWrap .bar');
  if (p.phase === 'scan' && p.total) { bw.classList.remove('indet'); b.style.width = `${Math.round((p.done / p.total) * 100)}%`; }
  else if (p.phase === 'ssdp') { bw.classList.add('indet'); }
  if (p.message && (p.phase !== 'scan' || p.done === 0 || p.done === p.total || p.done % 128 === 0)) plog(p.message, p.phase === 'found');
});

const foundEl = $('#found');
let shown = new Set();   // récepteurs déjà listés : annoncés dès qu'ils sont trouvés, puis repris dans le résultat final
App.on('progress', (p) => {
  if (p.phase !== 'found' || !p.device) return;
  addFound(p.device);
  // L'ampli cherché est là : inutile de balayer le reste du réseau, discover() s'y connecte
  if (scanning && lostAgain(p.device)) App.api('/api/discover/stop').catch(() => {});
});
function addFound(d) {
  if (!d?.host || shown.has(d.host)) return;
  shown.add(d.host);
  scanFound.push(d);
  if (d.model) store.set('announced', Diag.noteFound(store.get('announced', []), d));
  // Candidat muet : port cherché de nouveau (vérification) ; annonce ECN ou port eISCP vérifié : protocole eISCP, même
  // sur un autre port que 60128 (l'annonce ECN est dite comme une annonce SSDP : « s'est annoncé sur le réseau »)
  const b = h('button', { class: 'btn', onclick: () => connect(d.host, d.source === 'silent' ? null : d.port, d.source === 'silent' ? null : protoOf(d)) },
    h('span', {}, h('b', { text: d.name || d.host }), h('div', { class: 'muted' }, `${d.host}${d.port ? ":" + d.port : ""}${isEiscpDev(d) ? " · eISCP" : ""}${d.source ? " · " : ""}`, Diag.foundBy(d.source))), h('span', { class: 'badge ok', text: 'Se connecter' }));
  foundEl.append(h('li', {}, b));
}
let connectionChoice = 0;
var scanSaid = false;   // le message affiché est le résultat de la dernière recherche
var scanning = false;   // var : lu par syncConnButtons et la progression, plus haut
// Récepteur eISCP (annonce ECN, port vérifié, protocole mémorisé ou port 60128) : son protocole suit le choix
function isEiscpDev(d) { return !!d && (d.eiscp === true || d.proto === 'eiscp' || d.port === 60128); }
function protoOf(d) { return isEiscpDev(d) ? 'eiscp' : null; }
async function connect(host, port, proto) {
  const mine = ++connectionChoice;
  lastTarget = { host, port: port || null, proto: proto === 'eiscp' ? 'eiscp' : null };
  setMsg(''); scanSaid = false; hideDiag(); diagFor = null; endWait(); wakeFailed = false; showWait(host);
  if (scanning) App.api('/api/discover/stop').catch(() => {});   // récepteur choisi : la recherche n'a plus d'objet
  choosing = host;
  try { await App.api('/api/connect', lastTarget.proto ? { host, port, proto: lastTarget.proto } : { host, port }); } catch (e) {
    if (mine !== connectionChoice) return;
    choosing = null;
    $('#progressWrap').hidden = true;   // la recherche du port est finie : la barre tournait encore à côté de l'échec
    // Rien ne répond comme un récepteur à cette adresse : même ligne d'état qu'une coupure, avec le test en détail
    if (e.data?.diag) { setMsg(''); setConnState({ title: Diag.connectionProblem('').title, sub: host, raw: e.message }); diagFor = host; noteLost(host); showDiag(e.data.diag); }
    else { setConnState(null); setMsg(e.message, true); }
    return;
  }
  if (mine === connectionChoice) choosing = null;
}
// Recherche sur le réseau : aussi le moyen de retrouver un ampli dont l'adresse IP a changé
const scanBtns = [[$('#btnDiscover'), 'Rechercher le récepteur'], [$('#btnRescan'), 'Rechercher sur le réseau']];
async function discover() {
  const before = connectionChoice;
  for (const [b] of scanBtns) { b.disabled = true; b.textContent = 'Recherche en cours…'; }
  scanning = true; syncConnButtons();
  foundEl.innerHTML = ''; shown = new Set(); scanFound = []; connReport.hidden = connState.hidden; logEl.innerHTML = ''; $('#progressBar').style.width = '0';
  $('#progressWrap').hidden = false; $('#progressWrap .bar').classList.add('indet');
  setMsg(''); scanSaid = false;
  try {
    const { found, wifiLost, stopped } = await App.api('/api/discover');
    scanning = false;
    $('#progressWrap .bar').classList.remove('indet'); $('#progressBar').style.width = '100%'; $('#progressWrap').hidden = true;
    if (!found.length && stopped) { /* recherche arrêtée par l'utilisateur : rien à dire */ }
    else if (!found.length) { scanSaid = true; setMsg(wifiLost ? 'Le Wi-Fi a décroché pendant la recherche. Vérifie-le, puis relance la recherche.' : "Aucun récepteur trouvé. Vérifie qu'il est allumé (réseau activé) et sur le même réseau, ou saisis son IP.", true); connReport.hidden = false; plog('Terminé : aucun résultat'); }
    else {
      plog(`Terminé : ${found.length} récepteur(s)`, true); found.forEach(addFound);
      // Arrêtée à la main avec un seul récepteur trouvé : l'utilisateur choisit dans la liste, sauf si c'est l'ampli cherché
      const again = found.length > 1 || stopped ? found.find(lostAgain) : null;
      const pick = again || (found.length === 1 && !stopped ? found[0] : null);
      if (pick && pick.source !== 'silent' && before === connectionChoice && App.status !== 'connected' && !App.demo) {
        // Même modèle ou seul récepteur trouvé ne prouvent pas que c'est le même ampli : annoncé après comparaison des MAC
        moveNotice = !!lostHost && pick.host !== lostHost;
        if (lostAgain(pick)) noteMove(lostHost, pick.host);
        connect(pick.host, pick.port, protoOf(pick));
      }
    }
  } catch (e) { setMsg(e.message, true); }
  scanning = false; syncConnButtons();
  for (const [b, label] of scanBtns) { b.disabled = false; b.textContent = label; }
}
for (const [b] of scanBtns) b.onclick = discover;
// Récepteurs déjà utilisés (sur cet appareil) : reconnexion en un geste, pratique avec plusieurs amplis
const recentEl = h('ul', { class: 'found' });
foundEl.before(recentEl);
function showRecent() {
  const list = store.get('recentAvrs', []);
  recentEl.innerHTML = '';
  if (!list.length) return;
  recentEl.append(h('li', { class: 'muted', style: 'font-size:12px', text: 'Récepteurs déjà utilisés' }));
  for (const d of list) {
    const forget = h('button', { class: 'btn small', type: 'button', text: '✕', style: 'width:auto;flex:none;padding:10px 12px', title: 'Oublier', 'aria-label': 'Oublier',
      onclick: (e) => { e.stopPropagation(); store.set('recentAvrs', store.get('recentAvrs', []).filter((x) => x.host !== d.host)); showRecent(); } });
    recentEl.append(h('li', { style: 'display:flex;gap:6px;align-items:center' },
      h('button', { class: 'btn', style: 'flex:1', onclick: () => connect(d.host, d.port, protoOf(d)) },
        h('span', {}, h('b', { text: d.name || (d.model ? `Pioneer ${d.model}` : d.host) }), h('div', { class: 'muted', text: `${d.host}${d.port ? ':' + d.port : ''}${isEiscpDev(d) ? ' · eISCP' : ''}` })),
        h('span', { class: 'badge ok', text: 'Se connecter' })), forget));
  }
}
var recentKey = '';   // var : render() peut l'appeler avant cette ligne
function rememberAvr() {
  const s = App.state;
  if (App.status !== 'connected' || App.demo || !App.host || !s?.model) return;
  // Modèle d'ampli pour l'étude de compatibilité (une fois par jour et par modèle, voir Diag.ampQuery)
  Diag.ampPing(store, s, (q) => siteFetch(`${APP_INFO.links}?v=${APP_INFO.version}&p=${PLATFORM()}${q}`, { cache: 'no-cache' }));
  const hex = String(s.mac || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  const mac = /^[0-9A-F]{12}$/.test(hex) && !/^(?:0{12}|F{12})$/.test(hex) ? hex : null;
  // MAC gardée dans la liste de cet appareil seulement (jamais affichée ni jointe à un rapport) : elle seule dit qu'un
  // ampli à une autre adresse est le même
  const d = { host: App.host, port: App.port || null, model: s.model, name: s.friendlyName || '', ...(mac ? { mac } : {}), ...(s.protocol === 'eiscp' ? { proto: 'eiscp' } : {}) };
  const key = JSON.stringify(d);
  if (key === recentKey) return;
  recentKey = key;
  // Même ampli à une autre adresse : l'ancienne entrée est remplacée. Même MAC : c'est lui, quoi qu'il se soit passé entre
  // les deux. Sans MAC d'aucun côté (certains modèles ne la donnent pas) : même modèle et même nom, l'ancienne adresse ne
  // répond plus et la nouvelle n'était pas déjà dans la liste (deux amplis identiques y ont chacun leur entrée). Une seule
  // des deux MAC connue : la comparaison attend l'autre.
  const list = store.get('recentAvrs', []);
  const alike = (x) => !x.mac && !mac && x.model === d.model && (x.name || '') === d.name && !!lostHost && x.host === lostHost && !list.some((y) => y.host === d.host);
  const moved = (x) => x.host !== d.host && (mac && x.mac ? x.mac === mac : alike(x));
  const found = list.some(moved);
  store.set('recentAvrs', [d, ...list.filter((x) => x.host !== d.host && !moved(x))].slice(0, 6));
  if (found && moveNotice) App.toast(`Récepteur retrouvé à une nouvelle adresse : ${d.host}`);
  // Sans MAC (pas encore lue), la comparaison attend : l'adresse perdue reste notée
  if (mac || found) { lostHost = null; moveNotice = false; }
}
App.on('status', (d) => { if (d.status !== 'connected') showRecent(); });
showRecent();
// « 192.168.1.20 » (port cherché automatiquement) ou « 192.168.1.20:8102 » (port imposé ; 60128 = Pioneer récent, eISCP)
$('#manualForm').onsubmit = (e) => {
  e.preventDefault();
  const v = $('#manualHost').value.trim().replace(',', '.');
  if (!v) return;
  const m = /^(.+):(\d{1,5})$/.exec(v);
  if (m) connect(m[1], +m[2]); else connect(v);
};
const startDemo = (profile) => { connectionChoice++; choosing = null; setMsg('Démarrage de la démo…'); App.api('/api/demo', { on: true, profile }).catch((e) => setMsg(e.message, true)); };
// Choix du modèle simulé et de la langue : sur l'écran de connexion et dans le bandeau démo
const demoPick = DemoModelSelect({ style: 'width:100%' });
$('#demoPick').append(demoPick);
$('#btnDemo').onclick = () => startDemo(demoPick.value);
$('#demoTools').append(DemoModelSelect({ class: 'small' }), LangSelect({ class: 'small' }));
$('#connLang').append(LangSelect({ class: 'small', style: 'width:auto' }));

/* --- raccourcis clavier --- */
const SHORTCUTS = [['↑ / ↓', 'Volume +1 / −1 dB'], ['M', 'Mute'], ['P', 'Alimentation'], ['1 – 9', 'Changer d\'écran'], ['?', 'Afficher cette aide']];
function showShortcuts() {
  const d = $('#dlg'); d.innerHTML = '';
  d.append(h('h3', { text: 'Raccourcis clavier' }),
    h('dl', { class: 'kbd-list' }, SHORTCUTS.flatMap(([k, t]) => [h('dt', {}, k.split(' / ').flatMap((x, i) => [i ? ' ' : '', h('kbd', { text: x })])), h('dd', { style: 'margin:0', text: t })])),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', text: 'Fermer', onclick: () => d.close() })));
  d.onclose = null; d.showModal();
}
window.showShortcuts = showShortcuts;
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target, typing = t.matches?.('input:not([type=range]), textarea, select, [contenteditable]');
  // Toute fenêtre ouverte, pas seulement la fenêtre commune : la détection des modes a la sienne, et les flèches,
  // M et P pilotaient l'ampli derrière elle
  if (e.defaultPrevented || typing || document.querySelector('dialog[open]') || App.status !== 'connected') return;
  // Curseur choisi : ses flèches le règlent, elles ne doivent pas changer aussi le volume
  if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && t.matches?.('input[type=range]')) return;
  // Touche maintenue : seules les flèches se répètent. P éteignait l'ampli puis le rallumait, M remettait le son.
  if (e.repeat && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
  if (e.key === 'ArrowUp') { e.preventDefault(); App.cmd('volumeUp'); }
  else if (e.key === 'ArrowDown') { e.preventDefault(); App.cmd('volumeDown'); }
  else if (e.key === 'm' || e.key === 'M') App.cmd(App.state?.mute ? 'muteOff' : 'muteOn');
  else if (e.key === 'p' || e.key === 'P') App.togglePower();
  else if (e.key === '?') showShortcuts();
  else if (/^[1-9]$/.test(e.key)) {
    // Même ordre que le menu, sans les écrans que ce modèle n'a pas
    const shown = ORDER.filter((id) => !App.views[id].available || !App.state || App.views[id].available(App.state));
    if (shown[+e.key - 1]) App.show(shown[+e.key - 1]);
  }
});

/* --- APK : les boutons de volume du téléphone pilotent l'ampli (option des Réglages) --- */
function syncVolumeKeys() { window.PIONEER_NATIVE?.setVolumeKeys?.(!!store.get('volumeKeys', false) && App.status === 'connected'); }
App.on('status', syncVolumeKeys);
window.syncVolumeKeys = syncVolumeKeys;
// Zone pilotée au choix (Réglages) : principale par défaut ; zone choisie éteinte = rien n'est envoyé. Tout passe par le moteur.
window.addEventListener('pioneerVolumeKey', (e) => App.volumeKey(e.dir));

connectSSE();
// Toujours l'accueil au lancement : c'est là qu'on pilote l'ampli (l'appli rouvrait sur la dernière page vue)
App.show('home');
window.offerWhatsNew?.();
window.syncThemeIcon = syncThemeIcon;

I18N.init();
