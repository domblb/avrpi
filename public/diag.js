'use strict';
// Journal des erreurs (icône ⚠ de l'en-tête), rapport de diagnostic envoyé à l'auteur, carte « À propos ».
const NATIVE = () => window.PIONEER_NATIVE?.native ? window.PIONEER_NATIVE : null;
// Mises à jour hors boutique (update-apk.js) : module absent de la version Google Play, qui ne se met à jour que par
// la boutique. Plateforme annoncée au site et dans les rapports : « play » pour cette version-là.
const APK = typeof ApkUpdate !== 'undefined' ? ApkUpdate : null;
const PLATFORM = () => (!NATIVE() ? 'web' : APK ? 'android' : 'play');
// Numéro de version Android (versionCode) : toutes les mises à jour de la bêta portent le même « X.Y.Z »
let appBuild = null;
NATIVE()?.appBuild?.().then((b) => { appBuild = b; }).catch(() => {});
// Tout ce qui part vers le site passe par ici : rien depuis un robot de Google (voir createSiteFetch)
const siteFetch = Diag.createSiteFetch({ fetch: (...a) => fetch(...a), testLab: () => NATIVE()?.testLab?.() });

/* --- trace des trames échangées, pour le rapport --- */
App.trace = Diag.createTrace();
App.on('log', (l) => App.trace.push(l.dir, l.text));
App.on('sync', (p) => { App.lastSync = { ...p, at: Date.now() }; });
// Changements d'état de la connexion dans la trace : on voit quand l'ampli a coupé, et après quelle commande.
let tracedStatus = null;
App.on('status', (d) => {
  if (!d || d.status === tracedStatus) return;
  tracedStatus = d.status;
  App.trace.push('info', `connexion : ${d.status}${d.error ? ` (${String(d.error).replace(/(\d+\.\d+\.\d+)\.\d+/g, '$1.x')})` : ''}`);
});

/* --- icône + badge --- */
const diagBtn = $('#topDiag');
diagBtn.innerHTML = `${icon('alert')}<span class="count"></span>`;
let shownUnread = 0;
function syncDiagBtn() {
  const n = App.journal.unread, total = App.journal.list().length;
  diagBtn.hidden = !total;
  $('.count', diagBtn).textContent = n ? (n > 99 ? '99+' : String(n)) : '';
  if (n > shownUnread) { diagBtn.classList.remove('pulse'); void diagBtn.offsetWidth; diagBtn.classList.add('pulse'); }
  shownUnread = n;
}
App.journal.on(syncDiagBtn);
syncDiagBtn();
diagBtn.onclick = () => journalDialog();

const timeFmt = (t) => { const d = new Date(t); return d.toLocaleDateString() === new Date().toLocaleDateString() ? d.toLocaleTimeString() : d.toLocaleString(); };

function journalDialog() {
  const d = $('#dlg'); d.innerHTML = '';
  const items = App.journal.list();
  const list = h('ul', { class: 'journal' }, items.map((e) => h('li', { class: e.sev },
    h('span', { class: 'when', text: `${timeFmt(e.t)}${e.n > 1 ? ` · ×${e.n}` : ''}` }),
    h('b', { text: e.title }),
    e.advice ? h('p', { text: e.advice }) : null,
    e.raw ? h('code', { text: e.raw }) : null)));
  d.append(h('h3', { text: 'Journal des erreurs' }),
    items.length ? list : h('p', { class: 'muted', text: 'Aucune erreur pour l\'instant.' }),
    h('p', { class: 'muted', style: 'font-size:12px', text: "Un réglage que l'ampli ne connaît pas est souvent normal. Si quelque chose ne marche pas comme prévu, envoie un rapport : il aide à adapter l'appli à ton modèle." }),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', text: 'Effacer', onclick: () => { App.journal.clear(); d.close(); } }),
      h('button', { class: 'btn', type: 'button', text: 'Fermer', onclick: () => d.close() }),
      h('button', { class: 'btn primary', type: 'button', text: 'Envoyer un rapport', onclick: () => reportDialog() })));
  d.onclose = null; d.showModal();
  App.journal.markRead();
}

/* --- rapport de diagnostic --- */
function reportInput(note = '', probe = false, network = null) {
  return {
    app: APP_INFO, build: appBuild, platform: PLATFORM(), state: App.demo ? { ...App.state, model: `${App.state?.model || '?'} (démo)` } : App.state, host: App.demo ? null : App.host,
    config: { commandDelay: App.meta.commandDelay, volumeScale: App.meta.volumeScale, maxVolume: App.meta.maxVolume, lang: I18N.lang, userAgent: navigator.userAgent },
    caps: App.caps(), unsupported: store.get(`unsup:${App.state?.model || ''}`, {}),
    // Réglages refusés par cet ampli, avec son état à ce moment (voir noteRefused)
    refused: App.demo ? [] : store.get(`refusals:${App.state?.model || ''}`, []),
    journal: App.journal.list(), trace: App.trace.lines(), network, note, probe,
    // Ce que la recherche et le test des ports ont vu : seul indice quand l'ampli se tait (voir boot.js)
    discovery: App.demo ? null : App.discovery?.(),
    // Découverte guidée faite pendant cette session sur ce modèle : jointe à tout rapport envoyé ensuite
    guided: App.lastGuided && App.lastGuided.model === App.state?.model ? App.lastGuided.result : null,
  };
}
const collectReport = (...a) => Diag.buildReport(reportInput(...a));

// Envoi direct à l'auteur (site du projet) : renvoie le code du rapport, à citer dans un message ou une issue.
async function uploadReport(report) {
  const r = await siteFetch(APP_INFO.reports, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.id) throw new Error(`HTTP ${r.status}`);
  return d.id;
}
// Site injoignable : le rapport attend sur le téléphone et repart seul (au démarrage, toutes les heures, au retour du
// réseau), sans message d'erreur. Voir Diag.createOutbox.
const outbox = Diag.createOutbox({ store, send: uploadReport, onSent: () => store.set('lastReport', Date.now()) });
setTimeout(() => outbox.flush(), 20000);
setInterval(() => outbox.flush(), 3600e3);
window.addEventListener('online', () => outbox.flush({ force: true }));

// Diagnostic complet : relecture de tout l'état ; terminé quand la file d'interrogation est vide depuis un moment.
async function runProbe(onProgress) {
  const start = Date.now();
  App.lastSync = null;
  await App.api('/api/refresh');
  await new Promise((resolve) => {
    const tick = () => {
      const s = App.lastSync;
      if (s?.total) onProgress(s.total - s.remaining, s.total);
      // Délai de garde proportionnel : 230 questions à 500 ms d'intervalle prennent déjà deux minutes
      const cap = Math.max(120000, (s?.total || 0) * (App.meta.commandDelay || 100) * 2);
      if ((s && s.remaining === 0 && Date.now() - s.at > 2000) || Date.now() - start > cap) return resolve();
      setTimeout(tick, 400);
    };
    setTimeout(tick, 800);
  });
}

function download(name, text) {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name });
  document.body.append(a); a.click(); a.remove();
}

// Fichier du rapport : menu de partage d'Android, téléchargement dans un navigateur.
async function sendReport(report) {
  const text = JSON.stringify(report, null, 1), fileName = Diag.reportFileName(report);
  const nat = NATIVE();
  // Le titre du menu de partage est affiché par Android : il part d'ici pour être dans la langue de l'appli
  if (nat?.shareReport) await nat.shareReport({ text, fileName, subject: Diag.reportSubject(report), body: Diag.reportBody(report, { repo: APP_INFO.repo }), email: APP_INFO.email || '', title: I18N.t('Partager le rapport') });
  else download(fileName, text);
}
// Ticket GitHub pré-rempli sur le dépôt du projet, que l'utilisateur relit et envoie lui-même (voir Diag.ticketUrl).
// id : code d'un envoi direct réussi. Sans lui le fichier est à joindre : dans un navigateur il est téléchargé au passage.
async function openTicket(report, id) {
  if (!id && !NATIVE()) await sendReport(report);
  openExternal(Diag.ticketUrl(report, { repo: APP_INFO.repo, id }));
}

// Envoi abouti, ou rapport gardé en attendant le site : cet écran remplace le formulaire. La confirmation tenait dans une
// petite ligne grise et le bouton d'envoi redevenait actif : le même rapport arrivait trois fois en 22 secondes (SC-LX87).
function sentScreen(d, { id, onTicket }) {
  const close = h('button', { class: 'btn primary', type: 'button', text: 'Fermer', onclick: () => d.close() });
  d.innerHTML = '';
  d.append(h('div', { class: 'sent', role: 'status' },
    h('span', { class: `sent-mark ${id ? '' : 'wait'}`, 'aria-hidden': 'true', html: icon(id ? 'check' : 'clock') }),
    h('h3', { text: id ? 'Rapport bien reçu' : 'Rapport gardé, pas encore envoyé' }),
    h('p', { text: id ? "Merci ! Tu n'as rien d'autre à faire." : "Le site ne répond pas pour l'instant. L'appli enverra ce rapport toute seule plus tard : inutile de recommencer." }),
    id ? h('div', { class: 'sent-code' }, h('span', { class: 'muted', text: 'Code du rapport' }), h('strong', { text: id }),
      h('button', { class: 'btn small', type: 'button', text: 'Copier le code', onclick: () => copyText(id, 'Code copié') })) : null,
    id ? h('p', { class: 'muted', style: 'font-size:13px', text: 'Pour recevoir une réponse, ouvre aussi un ticket GitHub : le code du rapport y est déjà.' }) : null),
  h('div', { class: 'actions', style: 'flex-wrap:wrap' },
    h('button', { class: 'btn', type: 'button', text: 'Ouvrir un ticket GitHub', onclick: () => onTicket() }), close));
  d.scrollTop = 0; close.focus();
}

function reportDialog() {
  const d = $('#dlg'); d.innerHTML = '';
  const note = h('textarea', { class: 'note', placeholder: "Qu'est-ce qui ne marche pas ? (ex. « le réglage Dialogue ne fait rien »)", 'aria-label': 'Description du problème' });
  const connected = App.status === 'connected';
  // Décoché : le rapport part tout de suite, avec ce que l'appli a déjà lu depuis la connexion. Il relisait tout l'ampli à
  // chaque envoi (retour du 28 décembre). Coché d'office seulement quand l'ampli n'a pas été reconnu.
  const probe = h('input', { type: 'checkbox', checked: connected && !App.state?.model, disabled: !connected });
  const status = h('p', { class: 'muted msg' });
  const preview = h('pre', { class: 'report-pre', hidden: true });
  // Aperçu : le rapport tel qu'il partirait maintenant (mêmes arguments que l'envoi), refait quand la note ou la case
  // changent, puis remplacé par le rapport réellement préparé. Tant que le diagnostic complet, coché, n'est pas fait,
  // une note dit ce qu'il ajoutera : l'aperçu montrait un rapport sans lui, et c'en était un autre qui partait.
  const previewNote = h('p', { class: 'muted', style: 'font-size:12px', hidden: true,
    text: App.demo ? "Le diagnostic complet y ajoutera les réglages relus sur l'ampli." : "Le diagnostic complet y ajoutera les réglages relus sur l'ampli et le test de ses accès réseau." });
  let previewOpen = false, prepared = null;   // prepared : le rapport réellement préparé, montré (même aperçu ouvert après coup) tant que la note et la case n'ont pas changé
  const showPreview = () => {
    if (!previewOpen) return;
    preview.textContent = JSON.stringify(prepared || collectReport(note.value.trim(), scanned, network), null, 1); preview.hidden = false;
    previewNote.hidden = !(probe.checked && !scanned && App.status === 'connected');
  };
  note.addEventListener('input', () => { prepared = null; showPreview(); });
  probe.addEventListener('change', () => { prepared = null; showPreview(); });
  const busy = (on) => $$('button', d).forEach((b) => { b.disabled = on; });
  // En veille, l'ampli refuse presque toutes les questions : le diagnostic complet ne dirait rien
  const standby = h('p', { class: 'muted msg err', hidden: !(connected && App.state?.power === false) },
    h('span', { text: "L'ampli est en veille. Allume-le avant le diagnostic complet, sinon il refuse la plupart des questions." }), ' ',
    h('button', { class: 'btn small', type: 'button', text: 'Allumer', onclick: async () => { await App.cmd('powerOn').catch(() => {}); standby.hidden = true; } }));
  const code = h('p', { hidden: true, style: 'text-align:center;margin:6px 0' });
  const reopen = h('button', { class: 'btn small', type: 'button', hidden: true, text: "Le ticket ne s'est pas ouvert ? Ouvre-le ici" });
  const showCode = (id) => {
    code.innerHTML = ''; code.hidden = false;
    code.append(h('strong', { style: 'font-size:20px;letter-spacing:2px;margin-right:10px', text: id }),
      h('button', { class: 'btn small', type: 'button', text: 'Copier le code', onclick: () => copyText(id, 'Code copié') }));
  };
  // Le diagnostic n'est fait qu'une fois : un second envoi (ticket après un envoi direct raté…) reprend le même contenu,
  // et un rapport déjà parti n'est pas renvoyé (sentId : son code)
  let scanned = false, network = null, sentId = null;
  const sendBtn = h('button', { class: 'btn primary', type: 'button', hidden: !!App.demo, text: "Envoyer à l'auteur", onclick: () => go('upload') });
  // Fenêtre fermée ou reprise par une autre pendant l'envoi : elle n'est pas remplacée, un message bref suffit
  const finish = (report, id) => {
    if (d.open && note.isConnected) return sentScreen(d, { id, onTicket: () => openTicket(report, id).catch(() => {}) });
    App.toast(id ? 'Rapport bien reçu' : 'Rapport gardé, pas encore envoyé');
  };
  const go = async (how) => {
    if (how === 'upload' && sentId && prepared) return finish(prepared, sentId);   // déjà reçu (ticket ouvert avant)
    busy(true); status.classList.remove('err');
    if (how === 'upload') sendBtn.textContent = 'Envoi en cours…';
    try {
      if (probe.checked && !scanned && App.status === 'connected') {
        status.textContent = 'Lecture de tous les réglages de l\'ampli…';
        await runProbe((done, total) => { status.textContent = `Lecture de tous les réglages de l'ampli : ${done} / ${total}`; });
      }
      if (probe.checked && !scanned && App.status === 'connected' && !App.demo) {
        status.textContent = 'Test des autres accès réseau de l\'ampli…';
        network = await App.api('/api/netprobe').catch(() => null);
      }
      if (probe.checked && App.status === 'connected') scanned = true;
      status.textContent = 'Préparation du rapport…';
      const report = collectReport(note.value.trim(), scanned, network);
      prepared = report; showPreview();
      // Envoi direct ; aussi avant un ticket, pour qu'il porte le code du rapport, sauf si un envoi a déjà réussi
      // (jamais en démo : le rapport d'un ampli simulé n'intéresse pas l'auteur)
      let id = null, queued = false;
      if (how === 'upload') {
        const r = await outbox.submit(report);
        id = r.id || null; queued = !!r.queued;
        if (id) sentId = id;
      } else if (how === 'ticket' && !sentId && !App.demo) {
        try { id = await uploadReport(report); } catch { /* hors ligne ou site indisponible : le fichier est à joindre au ticket */ }
        if (id) { sentId = id; showCode(id); }
      }
      if (how === 'upload') {
        if (id || queued) finish(report, id);
        else { status.textContent = 'Le site a refusé ce rapport. Ouvre plutôt un ticket GitHub.'; status.classList.add('err'); }
      } else if (how === 'ticket') {
        const sent = sentId;
        await openTicket(report, sent);
        status.textContent = sent ? 'Ticket GitHub ouvert : vérifie le texte puis envoie-le.' : 'Ticket GitHub ouvert : joins-y le fichier du rapport puis envoie-le.';
        // Navigateur : après un long diagnostic, l'ouverture d'un onglet peut être bloquée ; ce bouton l'ouvre à coup sûr
        if (!NATIVE()) { reopen.onclick = () => openExternal(Diag.ticketUrl(report, { repo: APP_INFO.repo, id: sent })); reopen.hidden = false; }
      } else {
        await sendReport(report);
        status.textContent = NATIVE() ? 'Rapport prêt : choisis comment l\'envoyer.' : 'Fichier téléchargé.';
      }
      store.set('lastReport', Date.now());
    } catch (e) {
      status.textContent = `Envoi impossible : ${e.message || e}`; status.classList.add('err');
    }
    sendBtn.textContent = "Envoyer à l'auteur";
    busy(false);
  };
  d.append(h('h3', { text: 'Envoyer un rapport à l\'auteur' }),
    h('p', { class: 'muted', style: 'font-size:13px', text: "Le rapport contient le modèle et le firmware de l'ampli, ce qu'il sait faire, les dernières commandes échangées et le journal des erreurs. Aucune donnée personnelle : l'adresse IP et l'adresse MAC sont masquées." }),
    note,
    h('label', { class: 'check' }, probe, h('span', {}, 'Diagnostic complet', h('small', { class: 'muted', style: 'display:block', text: "Facultatif : relit d'abord tous les réglages de l'ampli (30 s à 2 min, rien n'est modifié). Utile seulement si ton modèle est mal reconnu." }))),
    standby, status, code, reopen,
    h('details', { ontoggle: (e) => { previewOpen = !!e.target.open; showPreview(); } },
      h('summary', { class: 'muted', style: 'cursor:pointer;font-size:13px', text: 'Voir le contenu du rapport' }), previewNote, preview),
    h('div', { class: 'actions', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn', type: 'button', text: 'Fermer', onclick: () => d.close() }),
      h('button', { class: 'btn', type: 'button', text: NATIVE() ? 'Partager autrement' : 'Télécharger le fichier', onclick: () => go('share') }),
      h('button', { class: `btn ${App.demo ? 'primary' : ''}`, type: 'button', text: 'Ouvrir un ticket GitHub', onclick: () => go('ticket') }),
      // Rapport d'un ampli simulé : sans intérêt pour l'auteur, pas d'envoi direct en démo
      sendBtn));
  d.onclose = null;
  if (!d.open) d.showModal();
}

/* --- liens externes et mise à jour --- */
function openExternal(url) {
  const nat = NATIVE();
  if (nat?.openUrl) nat.openUrl(url); else window.open(url, '_blank', 'noopener');
}
const cmpVersion = Diag.cmpVersion;
async function checkUpdate(out) {
  out.textContent = 'Recherche…';
  try {
    const rel = await APK.fetchLatest(APP_INFO.repo);
    out.innerHTML = '';
    if (cmpVersion(rel.tag_name, APP_INFO.version) <= 0) { out.textContent = `Tu as la dernière version (${APP_INFO.version}).`; return; }
    const o = APK.fromRelease(rel, { native: !!NATIVE() });
    out.append(h('span', { text: `Nouvelle version disponible : ${rel.tag_name.replace(/^v/, '')}` }), ' ',
      h('button', { class: 'btn small primary', type: 'button', text: o.label, onclick: () => openExternal(o.url) }));
  } catch { out.textContent = "Pas de réponse pour l'instant. Réessaie plus tard."; }
}
// Bandeau « nouvelle version » : la dernière version est lue sur le site avec le lien de soutien (une seule requête au
// lancement). « Ignorer » masque le bandeau pour cette version seulement ; la suivante sera de nouveau annoncée.
// latest.url (facultatif) : où mettre à jour, par exemple la fiche Google Play ; sans lui, l'APK (sauf version Google Play)
// de la version sur GitHub.
// Ce que le site a annoncé (mise à jour, test fermé) : updateBanners (boot.js) décide de l'affichage avec le reste,
// un seul conseil à la fois (Diag.banners), et le réévalue à chaque changement d'état (démo lancée plus tard…).
let updateOffered = null, playTestUrl = null;
const refreshBanners = () => { if (typeof updateBanners === 'function') updateBanners(); };
const bannerWants = () => ({
  update: !!updateOffered,
  // Pas au tout premier lancement : on laisse d'abord découvrir l'appli. Jamais dans la version Google Play : elle en vient
  playTest: !!playTestUrl && !!NATIVE() && !!APK && !App.demo && !FIRST_RUN && store.get('playTestHidden', null) !== playTestUrl,
  news: store.get('newsSeen', null) !== NEWS_ID,
});
// Message « où en est l'appli » (déjà avancée, la suite : fonctions, Onkyo/Integra, Google Play, bêta) : montré une seule
// fois, aux nouveaux comme à ceux qui mettent à jour. Changer NEWS_ID le remontre à tous. Le détail est dans l'Aide.
const NEWS_ID = 'roadmap-1';
// Choisi à l'affichage : le pont natif (NATIVE) peut arriver après le chargement de ce fichier
const newsText = () => APK || !NATIVE()
  ? "AVRpi est déjà bien avancée, et la suite arrive : de nouvelles fonctions, d'autres amplis (Onkyo et Integra en préparation) et bientôt Google Play pour des mises à jour plus simples, avec un programme bêta où ton aide comptera."
  : "AVRpi est déjà bien avancée, et la suite arrive : de nouvelles fonctions et d'autres amplis (Onkyo et Integra en préparation), avec un programme bêta où ton aide comptera.";
function offerNews() {
  // Appelé à la construction de la carte À propos : sans vrai document (tests), rien à brancher
  if (typeof document.getElementById !== 'function' || !document.getElementById('newsBanner')) return;
  document.getElementById('newsText').textContent = newsText();
  const seen = () => { store.set('newsSeen', NEWS_ID); refreshBanners(); };
  document.getElementById('newsHide').onclick = seen;
  document.getElementById('newsMore').onclick = () => { seen(); App.show('help'); };
  refreshBanners();
}
function offerUpdate(latest) {
  if (!document.getElementById('updateBanner')) return;
  const o = updateOffered = Diag.updateOffer(latest, { current: APP_INFO.version, native: !!NATIVE(), repo: APP_INFO.repo, hidden: store.get('updateHidden', null), apk: APK });
  if (o) {
    document.getElementById('updateText').textContent = `Nouvelle version disponible : ${o.version}`;
    const get = document.getElementById('updateGet');
    get.textContent = o.label;
    get.onclick = () => openExternal(o.url);
    document.getElementById('updateHide').onclick = () => { store.set('updateHidden', o.version); updateOffered = null; refreshBanners(); };
  }
  refreshBanners();
}

// Bandeau « devenir testeur » (test fermé avant la publication sur Google Play) : affiché seulement quand le site donne
// l'adresse de la page d'inscription (links.json : playTest.url), sur Android, hors démo, et jamais en même temps qu'un
// autre conseil (voir bannerWants). Une fois touché ou ignoré, il ne revient pas pour cette adresse.
function offerPlayTest(playTest) {
  if (!document.getElementById('playTestBanner')) return;
  const url = playTestUrl = Diag.trustedLink(playTest?.url, 'playTest');
  const done = () => { store.set('playTestHidden', url); refreshBanners(); };
  document.getElementById('playTestGo').onclick = () => { done(); openExternal(url); };
  document.getElementById('playTestHide').onclick = done;
  refreshBanners();
}

// Carte « À propos » des Réglages
function AboutCard() {
  const upd = h('p', { class: 'muted msg', style: 'font-size:13px' });
  const repoUrl = `https://github.com/${APP_INFO.repo}`;
  // Lien de soutien (Ko-fi…) : lu sur le site pour pouvoir en changer sans nouvelle version ; dernier lien connu gardé hors ligne
  const supportBtn = h('button', { class: 'btn primary', type: 'button', hidden: true, onclick: () => { const s = store.get('supportLink', null); if (s?.url) openExternal(s.url); } });
  const showSupport = (s) => {
    const ok = !!Diag.trustedLink(s?.url, 'support');
    supportBtn.hidden = !ok;
    // Le nom vient du site : il est posé comme du texte, jamais interprété comme du HTML
    if (ok) { supportBtn.innerHTML = icon('heart'); supportBtn.append(h('span', { text: s.name ? `Soutenir sur ${s.name}` : 'Soutenir le projet' })); }
  };
  showSupport(store.get('supportLink', null));
  // Site injoignable : aucun message ; la dernière version est demandée à GitHub, et le site de nouveau quelques heures après
  const SITE_RETRY_MS = 3 * 3600e3;
  const latestFromGithub = () => { if (APK) APK.fetchLatest(APP_INFO.repo).then((rel) => { const l = APK.latestFromRelease(rel); if (l) offerUpdate(l); }).catch(() => {}); };
  const contactSite = () => Diag.launchPing(store, FIRST_RUN, (q) => siteFetch(`${APP_INFO.links}?v=${APP_INFO.version}&p=${PLATFORM()}${q}`, { cache: 'no-cache' })).then((r) => r.json()).then(({ support, latest, confirmed, playTest, check }) => {
    // Consigne de vérification de compatibilité (voir maybeCheck)
    // Site sans consigne (ancienne version du site) : vérification complète par défaut ; « check: null » l'arrête
    store.set('checkInstr', check === undefined ? { version: 1, ask: true, queries: [] } : Diag.checkInstruction(check));
    store.set('supportLink', support?.url ? { url: support.url, name: support.name || '' } : null);
    showSupport(store.get('supportLink', null));
    offerUpdate(latest);
    offerPlayTest(playTest);
    // Modèles confirmés depuis la sortie de cette version : la découverte guidée ne leur est plus proposée d'office
    if (Array.isArray(confirmed)) { store.set('confirmedModels', confirmed.filter((m) => typeof m === 'string').slice(0, 300)); App.render(); }
  }).catch(() => { latestFromGithub(); setTimeout(contactSite, SITE_RETRY_MS); });
  contactSite();
  offerNews();
  return h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'À propos' }), h('span', { class: 'badge', text: `v${APP_INFO.version}` })),
    h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: 'AVRpi est une application gratuite et open source, développée sur mon temps libre. Application non officielle, non affiliée à Pioneer ni à Onkyo.' }),
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      APK ? h('button', { class: 'btn', type: 'button', text: 'Rechercher une mise à jour', onclick: () => checkUpdate(upd) }) : null,
      h('button', { class: 'btn', type: 'button', text: 'Nouveautés', onclick: () => newsDialog() }),
      h('button', { class: 'btn', type: 'button', text: 'Code source et versions', onclick: () => openExternal(APK ? `${repoUrl}/releases` : repoUrl) }),
      h('button', { class: 'btn', type: 'button', text: 'Politique de confidentialité', onclick: () => openExternal(APP_INFO.privacy) }),
      supportBtn),
    APK ? upd : null,
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn', type: 'button', text: 'Journal des erreurs', onclick: () => journalDialog() }),
      h('button', { class: 'btn', type: 'button', html: `${icon('mail')}<span>Envoyer un rapport</span>`, onclick: () => reportDialog() })),
    h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: "Pour aider à faire reconnaître ton modèle : teste ses fonctions en deux minutes, ou confirme d'un appui que tout marche." }),
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn', type: 'button', text: 'Découverte guidée', onclick: () => guidedDialog() }),
      h('button', { class: 'btn', type: 'button', text: 'Mon ampli fonctionne', onclick: () => worksDialog() })),
    (() => {
      const cb = h('input', { type: 'checkbox', checked: store.get('checkConsent', null) === true, 'aria-label': 'Envoyer automatiquement les vérifications de compatibilité', onchange: () => store.set('checkConsent', cb.checked) });
      return h('label', { class: 'param' }, h('div', {}, 'Envoyer automatiquement les vérifications de compatibilité', h('small', { text: "Après une mise à jour, l'appli vérifie les commandes de lecture de ton ampli, sans rien y modifier, et envoie le résultat à l'auteur." })), h('span', { class: 'switch' }, cb, h('i')));
    })());
}
// « Mon ampli fonctionne » : envoie la fiche de l'ampli (modèle, fonctions détectées), sans trace ni adresse.
function worksDialog() {
  const d = $('#dlg'); d.innerHTML = '';
  const ok = App.status === 'connected' && !App.demo && !!App.state?.model;
  const status = h('p', { class: 'muted msg', text: ok ? '' : "Connecte-toi d'abord à ton ampli." });
  const send = h('button', { class: 'btn primary', type: 'button', text: 'Envoyer', disabled: !ok, onclick: async () => {
    send.disabled = true; status.classList.remove('err');
    const r = await outbox.submit(Diag.buildProfile({ ...reportInput(), works: true }));
    if (r.id) { status.textContent = 'Merci ! La fiche de ton ampli a été envoyée.'; status.classList.add('ok'); send.hidden = true; }
    else if (r.queued) status.textContent = "Merci ! Le site ne répond pas pour l'instant : la fiche sera envoyée automatiquement plus tard.";
    else { status.textContent = 'Le site a refusé cette fiche.'; status.classList.add('err'); }
  } });
  d.append(h('h3', { text: 'Mon ampli fonctionne' }),
    h('p', { class: 'muted', style: 'font-size:13px', text: "Envoie à l'auteur le modèle, le firmware et les fonctions détectées de ton ampli, pour compléter la liste des modèles compatibles. Aucune adresse ni donnée personnelle." }),
    h('p', { class: 'muted', style: 'font-size:13px' }, h('span', { text: 'Quelque chose ne marche pas ? Envoie plutôt un rapport.' }), ' ',
      h('button', { class: 'btn small', type: 'button', text: 'Envoyer un rapport', onclick: () => reportDialog() })),
    h('p', { class: 'muted', style: 'font-size:13px' }, h('span', { text: 'Pas sûr que tout marche ? Teste les fonctions une par une.' }), ' ',
      h('button', { class: 'btn small', type: 'button', text: 'Découverte guidée', onclick: () => guidedDialog() })),
    status,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', text: 'Fermer', onclick: () => d.close() }), send));
  d.onclose = null;
  if (!d.open) d.showModal();
}
window.journalDialog = journalDialog;
window.reportDialog = reportDialog;

/* --- commandes refusées --- */
// Gardées par modèle avec l'état de l'ampli à ce moment, et l'état dans lequel le même réglage a ensuite été accepté :
// jointes à chaque rapport (Diag.noteRefusal). Rien en démonstration.
function noteRefused(note, r) {
  const model = App.state?.model;
  if (App.demo || !model) return;
  store.set(`refusals:${model}`, note(store.get(`refusals:${model}`, []), r, App.state, Date.now(), Diag.versionTag(APP_INFO.version, appBuild)));
}
App.on('rejected', (r) => noteRefused(Diag.noteRefusal, r));
App.on('accepted', (r) => noteRefused(Diag.noteAccepted, r));

/* --- vérification de compatibilité --- */
// Après une mise à jour, ou quand le site publie une nouvelle consigne, une fois l'ampli connecté, allumé et sa lecture
// initiale finie : toutes les questions de lecture la première fois, ensuite seulement la différence (nouvelles questions
// et celles restées en erreur). Rien n'est modifié sur l'ampli. Elle avance par paquets (Diag.createCheckRunner) : une
// coupure la met en pause et elle reprend seule au retour ; « Arrêter » la met en pause jusqu'à « Reprendre ». Accord
// donné une fois (« Vérifier et envoyer ») : les suivantes partent seules ; révocable dans « À propos ».
const checkRunner = Diag.createCheckRunner({ store,
  probe: (queries) => App.api('/api/probe', { queries }),
  ready: () => (App.status === 'connected' && !App.demo && App.state?.power !== false ? App.state?.model || null : null),
  failedOf: (part, t0) => Diag.checkFailed(Diag.summarize(App.trace.lines().filter((l) => l.t >= t0)), part),
  onChange: () => App.emit('check'),
  onFinish: finishCheck,
});
async function finishCheck(r) {
  store.set(`check:${r.model}`, Diag.checkRecord(store.get(`check:${r.model}`, null), { instr: { version: r.version }, app: APP_INFO.version, asked: r.asked, failed: r.failed, targeted: r.targeted }));
  const res = await outbox.submit(Diag.buildReport({ ...reportInput('', true), check: { version: r.version, mode: r.mode, asked: r.asked.length, failed: r.failed, targeted: r.targeted } }));
  App.toast(res.id ? 'Vérification de compatibilité terminée et envoyée. Merci !' : res.queued ? 'Vérification de compatibilité terminée. Le résultat sera envoyé automatiquement plus tard.' : 'Vérification de compatibilité terminée.');
}
// Sans nouvelles du site : dernière consigne connue, sinon une vérification complète par défaut
const checkInstrNow = () => Diag.checkInstruction(store.get('checkInstr', null)) || (store.get('checkInstr', undefined) === undefined ? Diag.checkInstruction({ version: 1, ask: true }) : null);
function startCheck(model, plan, instr) {
  // Première vérification : toutes les questions, plus celles que le site adresse à ce modèle (plan.queries)
  const queue = plan.mode === 'full' ? [...(App.meta.fullQueries || []), ...instr.queries, ...plan.queries] : plan.queries;
  if (queue.length) checkRunner.start({ model, version: instr.version, mode: plan.mode, queue, targeted: plan.targeted });
}
// « Vérifier maintenant » (fiche de l'ampli) : la différence s'il y en a une, sinon tout
function checkNow() {
  const model = App.state?.model;
  if (!model) return;
  const instr = checkInstrNow() || Diag.checkInstruction({ version: 1, ask: true });
  const plan = Diag.checkPlan({ ...instr, ask: true }, store.get(`check:${model}`, null), { app: APP_INFO.version, appQueries: App.meta.fullQueries || [], model });
  startCheck(model, plan.mode === 'none' ? { mode: 'full', queries: [] } : plan, instr);
}
let checkAsked = false;
App.on('sync', (s) => { if (s.remaining === 0) setTimeout(maybeCheck, 3000); });
// Vérification interrompue (coupure, appli en arrière-plan) : reprise dès que l'ampli est de nouveau là et sa lecture
// finie, sans attendre un événement qui a pu passer pendant que l'appli dormait
function resumeCheckIfDue() {
  const run = store.get('checkRun', null);
  if (!run || run.stopped || checkRunner.state().running || document.hidden) return;
  if (App.status !== 'connected' || App.demo || App.state?.power !== true || App.state?.model !== run.model || App.lastSync?.remaining > 0) return;
  checkRunner.resume({ auto: true });
}
setInterval(resumeCheckIfDue, 4000);
document.addEventListener('visibilitychange', () => setTimeout(resumeCheckIfDue, 2500));
function maybeCheck() {
  const model = App.state?.model;
  if (App.demo || App.status !== 'connected' || App.state?.power !== true || !model || checkRunner.state().running) return;
  const run = store.get('checkRun', null);
  if (run) { if (run.model === model) checkRunner.resume({ auto: true }); return; }
  if (checkAsked) return;
  const instr = checkInstrNow();
  const plan = Diag.checkPlan(instr, store.get(`check:${model}`, null), { app: APP_INFO.version, appQueries: App.meta.fullQueries || [], model });
  if (plan.mode === 'none') { checkAsked = true; return; }
  // Questions propres à ce modèle : proposées même à qui a déjà répondu « Plus tard » pour cette version
  const askedKey = `checkAsked:${model}:${instr.version}:${APP_INFO.version}${plan.targeted ? `:t${plan.targeted}` : ''}`;
  const how = Diag.checkPrompt({ asked: !!store.get(askedKey, false), consent: store.get('checkConsent', null) });
  if (!how) { checkAsked = true; return; }
  if (how === 'auto') { checkAsked = true; startCheck(model, plan, instr); return; }
  const dlg = $('#dlg');
  if (dlg.open) return;   // une autre fenêtre est ouverte : proposé de nouveau à la fin de la prochaine lecture
  checkAsked = true; store.set(askedKey, true);
  dlg.innerHTML = ''; delete dlg.dataset.sheet;
  dlg.append(h('h3', { text: 'Vérifier la compatibilité' }),
    h('p', { class: 'muted', style: 'font-size:13px', text: plan.mode === 'full'
      ? "Veux-tu vérifier toutes les commandes de lecture de ton ampli ? Cela prend environ deux minutes et ne modifie rien sur l'ampli. Le résultat est envoyé à l'auteur pour améliorer la compatibilité de ton modèle."
      : "De nouvelles commandes sont à vérifier sur ton ampli. Cela prend quelques secondes et ne modifie rien sur l'ampli. Le résultat est envoyé à l'auteur pour améliorer la compatibilité de ton modèle." }),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', text: 'Plus tard', onclick: () => dlg.close() }),
      h('button', { class: 'btn primary', type: 'button', text: 'Vérifier et envoyer', onclick: () => {
        store.set('checkConsent', true); dlg.close(); startCheck(model, plan, instr); ampDialog();
      } })));
  dlg.onclose = null; dlg.showModal();
}
// Avancement dans l'en-tête, quand la fiche est fermée (vérification en arrière-plan)
const checkChip = $('#checkChip');
function updateCheckChip() {
  const s = checkRunner.state(), on = s.running && s.total > 0;
  checkChip.hidden = !on;
  if (on) checkChip.textContent = `Vérification ${Math.floor((s.done / s.total) * 100)} %`;
}
App.on('check', updateCheckChip);

/* --- fiche de l'ampli : toucher l'en-tête --- */
// Caractéristiques (modèle, firmware, adresse IP enregistrée, MAC si l'ampli la donne), dernière vérification, vérification
// en cours (catégorie, avancement, arrêt, reprise, arrière-plan), et les retours : tout marche, une idée, un problème.
$('#topInfo').onclick = () => ampDialog();
$('#topInfo').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ampDialog(); } };
const macText = (m) => { const x = String(m || '').replace(/[^0-9a-f]/gi, '').toUpperCase(); return x.length === 12 ? x.match(/../g).join(':') : ''; };
let ampRefresh = null, readUi = null;
App.on('check', () => ampRefresh?.());
// Avancement de la lecture mis à jour sur place (pas de nouveau rendu : la saisie d'une idée n'est pas interrompue)
App.on('sync', (s) => {
  if (!readUi || checkRunner.state().running) return;
  if (!s.remaining) { readUi = null; ampRefresh?.(); return; }
  readUi.bar.max = s.total || 1; readUi.bar.value = (s.total || 0) - s.remaining;
  if (s.next) readUi.cat.textContent = I18N.t(Diag.checkCategory(s.next));
  readUi.num.textContent = `${(s.total || 0) - s.remaining} / ${s.total || 0}`;
});
App.on('status', () => ampRefresh?.());
function ampDialog() {
  const d = $('#dlg'); d.innerHTML = ''; d.dataset.sheet = 'amp';
  const body = h('div', { class: 'amp-sheet' });
  // L'idée en cours de saisie survit aux mises à jour de l'avancement
  const idea = h('textarea', { class: 'note', placeholder: 'Une idée, une fonction qui manque ?', 'aria-label': 'Proposer une évolution' });
  const fill = () => { const typing = document.activeElement === idea; readUi = null; body.innerHTML = ''; body.append(...ampSheet(d, idea)); if (typing) idea.focus(); };
  ampRefresh = () => { if (d.open && d.dataset.sheet === 'amp') fill(); };
  fill();
  d.append(body, h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', text: 'Fermer', onclick: () => d.close() })));
  // « close » en retard d'une fenêtre fermée juste avant (accord à la vérification) : la fiche, rouverte, reste branchée
  d.onclose = () => { if (d.open) return; ampRefresh = null; readUi = null; delete d.dataset.sheet; };
  if (!d.open) d.showModal();
}
function ampSheet(d, idea) {
  const s = App.state || {}, on = App.status === 'connected', model = s.model || '';
  const btn = (text, onclick, cls = '') => h('button', { class: `btn small ${cls}`.trim(), type: 'button', text, onclick });
  const row = (k, v, extra = null) => h('div', { class: 'param' }, h('div', {}, k, extra), h('b', { text: v }));
  const last = model ? store.get(`check:${model}`, null) : null;
  const out = [h('h3', { text: model ? `Pioneer ${model}` : 'Récepteur' }),
    row('Connexion', on ? 'Connecté' : 'Non connecté'),
    row('Modèle', model || '—'),
    row('Firmware', s.firmware || '—'),
    row('Adresse IP', App.demo ? '—' : App.host ? `${App.host}:${App.port}` : '—', h('small', { text: "Enregistrée : l'appli la met à jour seule si ta box en donne une autre à l'ampli." })),
    row('Adresse MAC', App.demo ? '—' : macText(s.mac) || 'Non communiquée par ce modèle'),
    row('Dernière vérification', last?.at ? timeFmt(last.at) : 'Jamais',
      last?.at ? h('small', { text: `${last.asked.length} commandes vérifiées, ${last.failed.length} sans réponse` }) : null)];

  // Lecture des réglages en cours (barre orange de l'en-tête)
  const sync = App.lastSync;
  if (on && sync?.remaining > 0 && !checkRunner.state().running) {
    const done = (sync.total || 0) - sync.remaining;
    readUi = { bar: h('progress', { max: sync.total || 1, value: done }), cat: h('b', { text: sync.next ? Diag.checkCategory(sync.next) : '' }), num: h('span', { text: `${done} / ${sync.total || 0}` }) };
    out.push(h('h4', { text: 'Lecture des réglages de l\'ampli' }), readUi.bar,
      h('p', { class: 'muted', style: 'margin:4px 0;font-size:13px' }, readUi.cat, h('br'), readUi.num),
      h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: "Elle continue si tu fermes cette fenêtre, et reprend où elle en était après une coupure." }));
  }

  // Vérification de compatibilité
  out.push(h('h4', { text: 'Vérification de compatibilité' }));
  const st = checkRunner.state(), run = st.run;
  if (run) {
    const bar = h('progress', { max: st.total || 1, value: st.done });
    out.push(bar, h('p', { class: 'muted', style: 'margin:4px 0;font-size:13px' },
      h('b', { text: Diag.checkCategory(run.queue[0]) }), h('br'), h('span', { text: `${st.done} / ${st.total}` })));
    if (run.model !== model) out.push(h('p', { class: 'muted', style: 'font-size:13px', text: "Elle reprendra quand cet ampli sera de nouveau connecté." }));
    if (st.running) {
      out.push(h('div', { class: 'row', style: 'flex-wrap:wrap' },
        btn('Arrêter', () => checkRunner.stop()),
        btn('Continuer en arrière-plan', () => d.close(), 'primary')));
    } else {
      out.push(h('p', { class: 'muted', style: 'font-size:13px', text: run.stopped ? 'Vérification arrêtée.' : "Vérification interrompue : elle reprendra d'elle-même à la prochaine connexion." }),
        h('div', { class: 'row', style: 'flex-wrap:wrap' },
          h('button', { class: 'btn small primary', type: 'button', text: 'Reprendre', disabled: !on || run.model !== model, onclick: () => checkRunner.resume() }),
          btn('Abandonner', () => checkRunner.cancel())));
    }
  } else {
    out.push(h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: App.demo ? 'Indisponible en mode démo.' : "Vérifie les commandes de lecture de ton ampli, sans rien y modifier, et envoie le résultat à l'auteur." }),
      h('div', { class: 'row' }, h('button', { class: 'btn small', type: 'button', text: 'Vérifier maintenant', disabled: !on || App.demo || s.power === false || !model, onclick: () => checkNow() })));
  }
  const waiting = outbox.list().length;
  if (waiting) out.push(h('p', { class: 'muted', style: 'font-size:13px', text: `Envois en attente : ${waiting}` }));

  // Retours
  const say = (r, sent, queued) => App.toast(r.id ? sent : r.queued ? queued : 'Envoi refusé par le site.', !r.id && !r.queued);
  out.push(h('h4', { text: 'Ton avis' }),
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn small', type: 'button', text: 'Tout fonctionne', disabled: !on || App.demo || !model, onclick: async (e) => {
        e.currentTarget.disabled = true;
        say(await outbox.submit(Diag.buildProfile({ ...reportInput(), works: true })), 'Merci ! La fiche de ton ampli a été envoyée.', "Merci ! Le site ne répond pas pour l'instant : la fiche sera envoyée automatiquement plus tard.");
      } }),
      btn('Signaler un problème', () => reportDialog())),
    idea,
    h('div', { class: 'row' }, btn('Proposer une évolution', async () => {
      const note = idea.value.trim();
      if (!note) { idea.focus(); return; }
      const r = await outbox.submit(Diag.buildRequest({ ...reportInput(), note }));
      if (r.id || r.queued) idea.value = '';
      say(r, 'Merci ! Ta proposition a été envoyée.', "Merci ! Le site ne répond pas pour l'instant : ta proposition sera envoyée automatiquement plus tard.");
    })));
  return out;
}
