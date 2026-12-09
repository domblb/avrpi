'use strict';
// Journal des erreurs (icône ⚠ de l'en-tête), rapport de diagnostic envoyé à l'auteur, carte « À propos ».
const NATIVE = () => window.PIONEER_NATIVE?.native ? window.PIONEER_NATIVE : null;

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
    app: APP_INFO, platform: NATIVE() ? 'android' : 'web', state: App.demo ? { ...App.state, model: `${App.state?.model || '?'} (démo)` } : App.state, host: App.demo ? null : App.host,
    config: { commandDelay: App.meta.commandDelay, volumeScale: App.meta.volumeScale, maxVolume: App.meta.maxVolume, lang: I18N.lang, userAgent: navigator.userAgent },
    caps: App.caps(), unsupported: store.get(`unsup:${App.state?.model || ''}`, {}),
    journal: App.journal.list(), trace: App.trace.lines(), network, note, probe,
    // Découverte guidée faite pendant cette session sur ce modèle : jointe à tout rapport envoyé ensuite
    guided: App.lastGuided && App.lastGuided.model === App.state?.model ? App.lastGuided.result : null,
  };
}
const collectReport = (...a) => Diag.buildReport(reportInput(...a));

// Envoi direct à l'auteur (site du projet) : renvoie le code du rapport, à citer dans un message ou une issue.
async function uploadReport(report) {
  const r = await fetch(APP_INFO.reports, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.id) throw new Error(`HTTP ${r.status}`);
  return d.id;
}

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

function reportDialog() {
  const d = $('#dlg'); d.innerHTML = '';
  const note = h('textarea', { class: 'note', placeholder: "Qu'est-ce qui ne marche pas ? (ex. « le réglage Dialogue ne fait rien »)", 'aria-label': 'Description du problème' });
  const connected = App.status === 'connected';
  const probe = h('input', { type: 'checkbox', checked: connected, disabled: !connected });
  const status = h('p', { class: 'muted msg' });
  const preview = h('pre', { class: 'report-pre', hidden: true });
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
      h('button', { class: 'btn small', type: 'button', text: 'Copier le code', onclick: () => navigator.clipboard?.writeText(id).catch(() => {}) }));
  };
  // Le diagnostic n'est fait qu'une fois : un second envoi (ticket après un envoi direct raté…) reprend le même contenu,
  // et un rapport déjà parti n'est pas renvoyé (sentId : son code)
  let scanned = false, network = null, sentId = null;
  const go = async (how) => {
    busy(true); status.classList.remove('err');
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
      // Envoi direct ; aussi avant un ticket, pour qu'il porte le code du rapport, sauf si un envoi a déjà réussi
      // (jamais en démo : le rapport d'un ampli simulé n'intéresse pas l'auteur)
      let id = null;
      if (how === 'upload' || (how === 'ticket' && !sentId && !App.demo)) {
        try { id = await uploadReport(report); } catch { /* hors ligne ou site indisponible : il reste le ticket et le partage */ }
        if (id) { sentId = id; showCode(id); }
      }
      if (how === 'upload') {
        if (id) status.textContent = 'Rapport envoyé. Indique ce code dans ton message ou ton issue GitHub.';
        else { status.textContent = 'Envoi direct impossible. Réessaie plus tard ou ouvre un ticket GitHub.'; status.classList.add('err'); }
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
    busy(false);
  };
  d.append(h('h3', { text: 'Envoyer un rapport à l\'auteur' }),
    h('p', { class: 'muted', style: 'font-size:13px', text: "Le rapport contient le modèle et le firmware de l'ampli, ce qu'il sait faire, les dernières commandes échangées et le journal des erreurs. Aucune donnée personnelle : l'adresse IP et l'adresse MAC sont masquées." }),
    note,
    h('label', { class: 'check' }, probe, h('span', {}, 'Diagnostic complet', h('small', { class: 'muted', style: 'display:block', text: "Relit tous les réglages de l'ampli (environ 30 s, rien n'est modifié). Recommandé pour un modèle mal reconnu." }))),
    standby, status, code, reopen,
    h('details', { ontoggle: (e) => { if (e.target.open) { preview.textContent = JSON.stringify(collectReport(note.value.trim(), false), null, 1); preview.hidden = false; } } },
      h('summary', { class: 'muted', style: 'cursor:pointer;font-size:13px', text: 'Voir le contenu du rapport' }), preview),
    h('div', { class: 'actions', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn', type: 'button', text: 'Fermer', onclick: () => d.close() }),
      h('button', { class: 'btn', type: 'button', text: NATIVE() ? 'Partager autrement' : 'Télécharger le fichier', onclick: () => go('share') }),
      h('button', { class: `btn ${App.demo ? 'primary' : ''}`, type: 'button', text: 'Ouvrir un ticket GitHub', onclick: () => go('ticket') }),
      // Rapport d'un ampli simulé : sans intérêt pour l'auteur, pas d'envoi direct en démo
      h('button', { class: 'btn primary', type: 'button', hidden: !!App.demo, text: "Envoyer à l'auteur", onclick: () => go('upload') })));
  d.onclose = null;
  if (!d.open) d.showModal();
}

/* --- liens externes et mise à jour --- */
function openExternal(url) {
  const nat = NATIVE();
  if (nat?.openUrl) nat.openUrl(url); else window.open(url, '_blank', 'noopener');
}
const cmpVersion = (a, b) => {
  const pa = String(a).replace(/^v/, '').split('.').map(Number), pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
};
async function checkUpdate(out) {
  out.textContent = 'Recherche…';
  try {
    const r = await fetch(`https://api.github.com/repos/${APP_INFO.repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error(r.status === 404 ? 'aucune version publiée' : `HTTP ${r.status}`);
    const rel = await r.json();
    out.innerHTML = '';
    if (cmpVersion(rel.tag_name, APP_INFO.version) <= 0) { out.textContent = `Tu as la dernière version (${APP_INFO.version}).`; return; }
    const apk = (rel.assets || []).find((a) => /\.apk$/i.test(a.name));
    out.append(h('span', { text: `Nouvelle version disponible : ${rel.tag_name.replace(/^v/, '')}` }), ' ',
      h('button', { class: 'btn small primary', type: 'button', text: NATIVE() && apk ? 'Télécharger l\'APK' : 'Voir la version', onclick: () => openExternal(NATIVE() && apk ? apk.browser_download_url : rel.html_url) }));
  } catch (e) { out.textContent = `Recherche impossible : ${e.message}`; }
}
// Bandeau « nouvelle version » : la dernière version est lue sur le site avec le lien de soutien (une seule requête au
// lancement). « Ignorer » masque le bandeau pour cette version seulement ; la suivante sera de nouveau annoncée.
function offerUpdate(latest) {
  const banner = document.getElementById('updateBanner');
  if (!banner) return;
  const v = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(latest?.version || '') ? latest.version : null;
  if (!v || cmpVersion(v, APP_INFO.version) <= 0 || store.get('updateHidden', null) === v) { banner.hidden = true; return; }
  const nat = !!NATIVE(), repoUrl = `https://github.com/${APP_INFO.repo}`;
  document.getElementById('updateText').textContent = `Nouvelle version disponible : ${v}`;
  const get = document.getElementById('updateGet');
  get.textContent = nat ? 'Télécharger l\'APK' : 'Voir la version';
  get.onclick = () => openExternal(nat ? `${repoUrl}/releases/download/v${v}/AVRpi-${v}.apk` : `${repoUrl}/releases/tag/v${v}`);
  document.getElementById('updateHide').onclick = () => { store.set('updateHidden', v); banner.hidden = true; };
  banner.hidden = false;
}

// Carte « À propos » des Réglages
function AboutCard() {
  const upd = h('p', { class: 'muted msg', style: 'font-size:13px' });
  const repoUrl = `https://github.com/${APP_INFO.repo}`;
  // Lien de soutien (Ko-fi…) : lu sur le site pour pouvoir en changer sans nouvelle version ; dernier lien connu gardé hors ligne
  const supportBtn = h('button', { class: 'btn primary', type: 'button', hidden: true, onclick: () => { const s = store.get('supportLink', null); if (s?.url) openExternal(s.url); } });
  const showSupport = (s) => {
    const ok = !!s?.url && /^https:\/\//.test(s.url);
    supportBtn.hidden = !ok;
    if (ok) supportBtn.innerHTML = `${icon('heart')}<span>${s.name ? `Soutenir sur ${s.name}` : 'Soutenir le projet'}</span>`;
  };
  showSupport(store.get('supportLink', null));
  fetch(`${APP_INFO.links}?v=${APP_INFO.version}&p=${NATIVE() ? 'android' : 'web'}`, { cache: 'no-cache' }).then((r) => r.json()).then(({ support, latest, confirmed }) => {
    store.set('supportLink', support?.url ? { url: support.url, name: support.name || '' } : null);
    showSupport(store.get('supportLink', null));
    offerUpdate(latest);
    // Modèles confirmés depuis la sortie de cette version : la découverte guidée ne leur est plus proposée d'office
    if (Array.isArray(confirmed)) { store.set('confirmedModels', confirmed.filter((m) => typeof m === 'string').slice(0, 300)); App.render(); }
  }).catch(() => { /* hors ligne : on garde le dernier lien connu */ });
  return h('div', { class: 'card' }, h('header', {}, h('h2', { text: 'À propos' }), h('span', { class: 'badge', text: `v${APP_INFO.version}` })),
    h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: 'AVRpi est une application gratuite et open source, développée sur mon temps libre. Application non officielle, non affiliée à Pioneer ni à Onkyo.' }),
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn', type: 'button', text: 'Rechercher une mise à jour', onclick: () => checkUpdate(upd) }),
      h('button', { class: 'btn', type: 'button', text: 'Code source et versions', onclick: () => openExternal(`${repoUrl}/releases`) }),
      supportBtn),
    upd,
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn', type: 'button', text: 'Journal des erreurs', onclick: () => journalDialog() }),
      h('button', { class: 'btn', type: 'button', html: `${icon('mail')}<span>Envoyer un rapport</span>`, onclick: () => reportDialog() })),
    h('p', { class: 'muted', style: 'margin:0;font-size:13px', text: "Pour aider à faire reconnaître ton modèle : teste ses fonctions en deux minutes, ou confirme d'un appui que tout marche." }),
    h('div', { class: 'row', style: 'flex-wrap:wrap' },
      h('button', { class: 'btn', type: 'button', text: 'Découverte guidée', onclick: () => guidedDialog() }),
      h('button', { class: 'btn', type: 'button', text: 'Mon ampli fonctionne', onclick: () => worksDialog() })));
}
// « Mon ampli fonctionne » : envoie la fiche de l'ampli (modèle, fonctions détectées), sans trace ni adresse.
function worksDialog() {
  const d = $('#dlg'); d.innerHTML = '';
  const ok = App.status === 'connected' && !App.demo && !!App.state?.model;
  const status = h('p', { class: 'muted msg', text: ok ? '' : "Connecte-toi d'abord à ton ampli." });
  const send = h('button', { class: 'btn primary', type: 'button', text: 'Envoyer', disabled: !ok, onclick: async () => {
    send.disabled = true; status.classList.remove('err');
    try {
      await uploadReport(Diag.buildProfile({ ...reportInput(), works: true }));
      status.textContent = 'Merci ! La fiche de ton ampli a été envoyée.';
    } catch {
      status.textContent = "Envoi impossible pour l'instant. Réessaie plus tard."; status.classList.add('err'); send.disabled = false;
    }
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
