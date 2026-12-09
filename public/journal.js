'use strict';
// Journal des erreurs et rapport de diagnostic. Logique pure (aucun DOM) : utilisée par l'interface et par les tests Node.
// Les textes sont en français ; l'interface les traduit à l'affichage (i18n.js), le rapport reste en français pour l'auteur.
const Diag = (() => {
  const MAX = 200, TRACE_MAX = 1500, SAME_MS = 3000;

  // Journal : entrées { t, sev: 'minor'|'major', title, advice, raw, n } (plus récentes en tête), persistant via load/save.
  function createJournal({ load = () => [], save = () => {}, now = Date.now } = {}) {
    const saved = load();
    let items = Array.isArray(saved) ? saved : [];
    let unread = items.filter((i) => !i.read).length;
    const subs = new Set();
    const changed = () => { save(items); for (const fn of subs) fn(); };
    return {
      // merge : s'ajoute à la dernière ligne si elle porte le même titre, quels que soient le délai et le détail
      // (coupures de connexion : une ligne avec un compteur, pas une par tentative)
      add({ sev = 'minor', title, advice = '', raw = '', merge = false }) {
        if (!title) return;
        const t = now(), last = items[0];
        // La même erreur répétée (curseur qu'on fait glisser…) n'occupe qu'une ligne, avec un compteur.
        if (last && last.title === title && (merge || (last.raw === raw && t - last.t < SAME_MS))) { last.n = (last.n || 1) + 1; last.t = t; last.raw = raw; if (last.read) { last.read = false; unread++; } }
        else { items.unshift({ t, sev, title, advice, raw, n: 1 }); unread++; if (items.length > MAX) { const gone = items.splice(MAX); unread -= gone.filter((i) => !i.read).length; } }
        changed();
      },
      list: () => items,
      get unread() { return unread; },
      markRead() { if (!unread) return; items.forEach((i) => { i.read = true; }); unread = 0; changed(); },
      clear() { items = []; unread = 0; changed(); },
      on(fn) { subs.add(fn); return () => subs.delete(fn); },
    };
  }

  // Trace circulaire des trames échangées avec l'ampli (→ envoyée, ← reçue, · info).
  function createTrace(max = TRACE_MAX, now = Date.now) {
    const lines = [];
    return {
      push(dir, text) { lines.push({ t: now(), dir, text }); if (lines.length > max) lines.splice(0, lines.length - max); },
      lines: () => lines,
      clear() { lines.length = 0; },
    };
  }

  // Refus de l'ampli (réponse E0x / B00 à une commande) → entrée de journal compréhensible.
  function rejectedEntry({ cmd, code }, label) {
    const what = label || cmd, raw = `${cmd} → ${code}`;
    const report = 'Si ton ampli propose ce réglage dans son propre menu, envoie un rapport pour que l\'appli soit corrigée.';
    switch (code) {
      case 'E03': case 'E04':
        return { sev: 'minor', title: `« ${what} » : ton ampli ne connaît pas ce réglage`, advice: `C'est normal sur certains modèles. ${report}`, raw };
      case 'E02':
        return { sev: 'minor', title: `« ${what} » indisponible pour l'instant`, advice: "L'ampli est en veille, ou la source ou le mode d'écoute actuels ne le permettent pas.", raw };
      case 'E06':
        return { sev: 'minor', title: `« ${what} » : valeur hors limites pour ce modèle`, advice: "Ce modèle accepte une plage plus petite. Envoie un rapport pour que l'appli s'adapte.", raw };
      case 'B00':
        return { sev: 'minor', title: `« ${what} » : l'ampli était occupé`, advice: 'Réessaie dans un instant.', raw };
      default:
        return { sev: 'minor', title: `« ${what} » refusé par l'ampli (code ${code})`, advice: report, raw };
    }
  }

  // Échec de connexion → famille de panne, titre court et conseil. Le texte brut du système (adresses, ports, codes)
  // n'est jamais montré d'emblée : il reste dans le détail et dans le rapport.
  const CONNECTION = {
    unreachable: ['Le récepteur ne répond pas', "Vérifie qu'il est allumé et que cet appareil est sur le même réseau Wi-Fi. Si son adresse IP a changé, lance la recherche sur le réseau."],
    refused: ['Le récepteur refuse la connexion', "Une autre appli le pilote peut-être déjà, ou sa carte réseau est figée : débranche-le du secteur quelques minutes."],
    dropped: ['Connexion coupée', "L'appareil s'est mis en veille ou le Wi-Fi a décroché. L'appli se reconnecte seule."],
    local: ["Le serveur de l'appli ne répond plus", "Relance AVRpi sur l'ordinateur qui l'héberge, puis recharge cette page."],
    other: ['Connexion impossible', "Vérifie que l'ampli est allumé et sur le même réseau Wi-Fi."],
  };
  function connectionProblem(error) {
    const e = String(error || '');
    const kind = /serveur local/i.test(e) ? 'local'
      : /ECONNREFUSED|refus/i.test(e) ? 'refused'
      : /EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|ETIMEDOUT|No route|unreachable|timeout|timed out|after \d+ ?ms/i.test(e) ? 'unreachable'
      : /abort|ECONNRESET|EPIPE|reset|closed|broken pipe/i.test(e) ? 'dropped' : 'other';
    return { kind, title: CONNECTION[kind][0], advice: CONNECTION[kind][1] };
  }
  // Suivi d'une coupure : fail() à chaque tentative ratée, ok() quand la connexion revient. Rien au journal si elle
  // revient vite (téléphone qui sort de veille), une seule ligne si la coupure dure plus que graceMs.
  function createOutage({ journal, now = Date.now, graceMs = 30000 }) {
    let since = null, logged = false;
    return {
      fail(error, host) {
        const t = now();
        if (since === null) { since = t; logged = false; }
        if (logged || t - since < graceMs) return;
        logged = true;
        const p = connectionProblem(error);
        journal.add({ sev: 'major', title: p.title, advice: p.advice, raw: [host, error].filter(Boolean).join(' · '), merge: true });
      },
      ok() { since = null; logged = false; },
    };
  }

  // Confidentialité : la MAC garde son préfixe constructeur, l'IP perd son dernier octet.
  function maskMac(mac) {
    const hex = String(mac || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
    if (hex.length < 6) return mac ? 'masquée' : null;
    return `${hex.slice(0, 2)}:${hex.slice(2, 4)}:${hex.slice(4, 6)}:xx:xx:xx`;
  }
  function maskHost(host) {
    if (!host) return null;
    return /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host.replace(/\.\d+$/, '.x') : 'nom d\'hôte masqué';
  }
  const hhmmss = (t) => new Date(t).toISOString().slice(11, 23);

  // Résumé de la trace, pour voir d'un coup d'œil ce que l'ampli comprend sans relire 1500 lignes :
  //   queries : questions posées. answered = vraie réponse, ack = simple « R » (liste : acked), silent = rien (liste : unanswered) ; shared = une même
  //             réponse rendue à plusieurs questions (l'ampli ne lit que le début : « ?FL » → « FN02 » comme « ?F »)
  //   writes  : commandes envoyées (hors questions) et ce qui est revenu juste après ([] = rien), les plus récentes à la fin
  //   idleAck : secondes entre deux « R » spontanés ; drops : connexions perdues pendant la trace
  function summarize(trace = [], windowMs = 1500) {
    const queries = { sent: 0, answered: 0, ack: 0, silent: 0 };
    const acked = new Set(), silent = new Set(), by = new Map(), writes = new Map(), gaps = [];
    let cur = null, lastIdle = null, up = false, drops = 0;
    const close = () => {
      if (!cur) return;
      const real = cur.rx.filter((x) => x !== 'R');
      if (cur.text.startsWith('?')) {
        queries.sent++;
        if (real.length) { queries.answered++; for (const a of real) { if (!by.has(a)) by.set(a, new Set()); by.get(a).add(cur.text); } }
        else if (cur.rx.length) { queries.ack++; acked.add(cur.text); }
        else { queries.silent++; silent.add(cur.text); }
      } else {
        const w = writes.get(cur.text) || { cmd: cur.text, n: 0, answers: new Set() };
        w.n++; for (const a of cur.rx) w.answers.add(a);
        writes.delete(cur.text); writes.set(cur.text, w);
      }
      cur = null;
    };
    for (const l of trace) {
      if (l.dir === 'tx') { close(); cur = { text: l.text, t: l.t, rx: [] }; }
      else if (l.dir === 'rx') {
        if (cur && l.t - cur.t <= windowMs) cur.rx.push(l.text);
        else if (l.text === 'R') { if (lastIdle !== null) gaps.push(l.t - lastIdle); lastIdle = l.t; }
      } else if (/^connexion : /.test(l.text)) {
        const on = l.text === 'connexion : connected';
        if (up && !on) drops++;
        up = on;
      }
    }
    close();
    gaps.sort((a, b) => a - b);
    const shared = {};
    for (const [answer, qs] of by) if (qs.size > 1 && Object.keys(shared).length < 30) shared[answer] = [...qs].slice(0, 12);
    return {
      queries: { ...queries, acked: [...acked].slice(0, 300), unanswered: [...silent].slice(0, 100), shared },
      writes: [...writes.values()].slice(-80).map((w) => ({ cmd: w.cmd, n: w.n, answers: [...w.answers].slice(0, 6) })),
      idleAck: gaps.length ? Math.round(gaps[gaps.length >> 1] / 1000) : null, drops,
    };
  }

  // Accès réseau annexes relevés par le moteur (/api/netprobe) : réduits à l'essentiel, sans adresse.
  function cleanNetwork(n) {
    if (!n || n.skipped || !n.ports) return null;
    const page = (p) => (p ? { code: p.code ?? null, server: p.server || null, ...(p.title !== undefined ? { title: p.title } : { body: String(p.body || '').slice(0, 1500) }) } : null);
    return { ports: n.ports, http: n.http ? { status: page(n.http.status), home: page(n.http.home) } : null };
  }

  // guided : résultat de la découverte guidée (public/guided.js), quand l'utilisateur l'a faite
  function buildReport({ app = {}, platform = 'web', state = null, host = null, config = {}, caps = {}, unsupported = {}, journal = [], trace = [], network = null, guided = null, note = '', probe = false, now = Date.now } = {}) {
    const s = state || {}, named = Object.keys(s.names || {});
    return {
      app: 'pioneer-remote', kind: 'diagnostic', version: app.version || '?', platform, date: new Date(now()).toISOString(),
      note: String(note || '').slice(0, 2000), probe: !!probe,
      receiver: {
        model: s.model || null, firmware: s.firmware || null, name: s.friendlyName || null, protocol: s.protocol || 'pioneer',
        levelsMode: s.levelsMode || null, mac: maskMac(s.mac), host: maskHost(host), power: s.power ?? null, limited: !!s.limited,
      },
      config, caps, unsupported,
      params: s.params || {}, inputs: named.length ? named : s.inputsPresent || [],
      summary: summarize(trace), network: cleanNetwork(network), guided: guided || null,
      journal: journal.slice(0, MAX).map((e) => ({ t: new Date(e.t).toISOString(), sev: e.sev, title: e.title, raw: e.raw, n: e.n || 1 })),
      trace: trace.slice(-TRACE_MAX).map((l) => `${hhmmss(l.t)} ${l.dir === 'tx' ? '→' : l.dir === 'rx' ? '←' : '·'} ${l.text}`),
    };
  }
  // Fiche de l'ampli : ce que l'appli a détecté (modèle, fonctions, entrées, résumé des échanges), sans trace, journal,
  // note, nom réseau ni adresse. Envoyée par « Mon ampli fonctionne » pour compléter la liste des modèles compatibles.
  function buildProfile(opts = {}) {
    const r = buildReport({ ...opts, journal: [], note: '', probe: false });
    return { ...r, kind: 'profile', works: opts.works !== false, receiver: { ...r.receiver, name: null, mac: null, host: null }, trace: [] };
  }
  // Partage par mail ou messagerie : en anglais comme le ticket (le destinataire est l'auteur, pas l'utilisateur). Le mail
  // est pré-adressé (APP_INFO.email) ; partagé ailleurs, le texte dit aussi où déposer le fichier.
  const reportSubject = (r) => `[AVRpi] Report ${r.receiver?.model || 'unknown model'} fw ${r.receiver?.firmware || '?'} (v${r.version})`;
  const reportFileName = (r) => `avrpi-report-${(r.receiver?.model || 'inconnu').replace(/[^\w-]+/g, '_')}-${r.date.slice(0, 10)}.json`;
  const reportBody = (r, { repo = null } = {}) => [
    'AVRpi diagnostic report (attached file).', '',
    `Receiver: ${r.receiver?.model || 'unknown'} · firmware ${r.receiver?.firmware || '?'}`,
    `App: v${r.version} (${r.platform})`, '',
    `Problem: ${r.note || '(describe it here)'}`,
    ...(repo ? ['', `To send it to the author, attach the file to a new issue: https://github.com/${repo}/issues/new`] : []),
  ].join('\n');

  // Ticket GitHub pré-rempli sur le dépôt du projet (en anglais, la langue du dépôt). C'est public : seulement un résumé,
  // que l'utilisateur relit et publie lui-même, jamais la trace ni une adresse. Avec le code d'un envoi direct il n'y a
  // rien à joindre ; sans lui, le fichier du rapport est à joindre au ticket.
  const ticketUrl = (r, { repo, id = null } = {}) => {
    const g = r.guided;
    const body = [
      `Receiver: ${r.receiver?.model || 'unknown'} · firmware ${r.receiver?.firmware || '?'}`,
      `App: v${r.version} (${r.platform})`,
      g ? `Guided discovery: ${g.yes} working, ${g.no} not working, ${g.unknown} unsure` : null,
      id ? `Report code: ${id}` : `Report file: ${reportFileName(r)} (please attach it)`,
      '',
      `Problem: ${r.note ? r.note.slice(0, 400) : '(describe it here)'}`,
    ].filter((l) => l !== null).join('\n');
    const title = `Report: ${r.receiver?.model || 'unknown model'} (v${r.version})`;
    return `https://github.com/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  };

  return { createJournal, createTrace, rejectedEntry, connectionProblem, createOutage, maskMac, maskHost, summarize, buildReport, buildProfile, reportSubject, reportFileName, reportBody, ticketUrl, MAX, TRACE_MAX };
})();
if (typeof module !== 'undefined') module.exports = Diag;
