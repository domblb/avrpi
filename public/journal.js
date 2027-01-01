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
      // Alerte dont la cause a disparu d'elle-même : reformulée, elle ne compte plus parmi les non lues ; si la ligne
      // suivante dit déjà la même chose, les deux n'en font qu'une (compteur).
      settle(title, patch) {
        const k = items.slice(0, 10).findIndex((i) => i.title === title);
        if (k < 0) return;
        const it = items[k], next = items[k + 1];
        if (!it.read) { it.read = true; unread--; }
        Object.assign(it, patch);
        if (next && next.title === it.title) { it.n = (it.n || 1) + (next.n || 1); if (!next.read) unread--; items.splice(k + 1, 1); }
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

  // Ce qu'un refus concerne, en clair. { skip: true } : rien à signaler (question de fond posée par l'appli, ou renvoi
  // de « allumer / éteindre » pendant que l'ampli change d'état). { label } : nom du réglage, null si inconnu (le code
  // brut est alors montré). Relevé dans des rapports : des alertes « 02TR », « C__60CLV », « ?ATS », « TPI ».
  const REJECT_LABELS = [[/^\d*BA$/, 'Graves'], [/^\d*TR$/, 'Aigus'], [/^P[OF]$/, 'Alimentation'], [/^T[PF][ID]$|^[A-G]\d{2}PR$|^\d+TP$/, 'Radio'],
    [/^\d{2}FN$/, 'Entrée'], [/^\d{3}VL$|^V[UD]$/, 'Volume'], [/^\d{4}SR$/, "Mode d'écoute"], [/^M[OF]$/, 'Mute'], [/^\dTO$/, 'Tonalité'],
    [/^\d{14,}ILV$/, 'Niveaux des enceintes'], [/^\d{22}ATB$/, 'Égaliseur'],
    // Touches de lecture (réseau, iPod, Bluetooth) et touches de menu : « 10BT » et « VPA » s'affichaient tels quels
    [/^\d{2}(?:NW|IP|BT)$/, 'Lecture'], [/^A[PT]A$/, 'Paramètres audio'], [/^VPA$/, 'Paramètres vidéo'], [/^HPA$/, 'Sortie HDMI'], [/^CLC$/, 'Sélection du canal']];
  const CLV_CHANNEL = { L__: 'FL', C__: 'C', R__: 'FR', SL_: 'SL', SR_: 'SR', SBL: 'SBL', SBR: 'SBR', SW_: 'SW', LH_: 'FHL', RH_: 'FHR', LW_: 'FWL', RW_: 'FWR' };
  function rejectedWhat({ cmd, code }, meta = {}) {
    const c = String(cmd || '');
    if (/[01]RGB\d\d$/.test(c)) return { label: 'Noms des entrées' };   // le nom tapé vient en tête : il peut commencer par « ? »
    if (c.startsWith('?') || (code === 'E02' && /^P[OF]$/.test(c))) return { skip: true };
    const param = meta.params?.[/^\d+([A-Z]+)$/.exec(c)?.[1]]?.label;
    if (param) return { label: param };
    const ch = /^([A-Z_]{3})\d{2}CLV$/.exec(c);
    if (ch) return { label: meta.channelNames?.[CLV_CHANNEL[ch[1]]] || null };
    return { label: (REJECT_LABELS.find(([re]) => re.test(c)) || [])[1] || null };
  }

  // Échec de connexion → famille de panne, titre court et conseil. Le texte brut du système (adresses, ports, codes)
  // n'est jamais montré d'emblée : il reste dans le détail et dans le rapport.
  const CONNECTION = {
    unreachable: ['Le récepteur ne répond pas', "Vérifie qu'il est allumé et que cet appareil est sur le même réseau Wi-Fi. Si son adresse IP a changé, lance la recherche sur le réseau."],
    refused: ['Le récepteur refuse la connexion', "Une autre appli le pilote peut-être déjà, ou sa carte réseau est figée : débranche-le du secteur quelques minutes."],
    dropped: ['Connexion coupée', "L'appareil s'est mis en veille ou le Wi-Fi a décroché. L'appli se reconnecte seule."],
    local: ["Le serveur de l'appli ne répond plus", "Relance AVRpi sur l'ordinateur qui l'héberge, puis recharge cette page."],
    other: ['Connexion impossible', "Vérifie que l'ampli est allumé et sur le même réseau Wi-Fi."],
    foreign: ['Un appareil répond à cette adresse, mais pas comme un récepteur Pioneer.', "Vérifie l'adresse IP dans le menu réseau du récepteur : elle a peut-être changé et appartient maintenant à un autre appareil."],
  };
  // Constat du test des ports (lib/discovery-core.js) en une ligne pour le journal, sans l'adresse : « mute · 23 refused ·
  // 8102 open, silent ». VSX-1123 : seize connexions ratées en vingt minutes, et rien au rapport pour dire pourquoi.
  function diagText(d) {
    if (!d) return '';
    return [d.verdict, ...(d.ports || []).map((p) => `${p.port} ${p.state}${p.silent ? ', silent' : ''}`)].filter(Boolean).join(' · ');
  }
  function connectionProblem(error) {
    const e = String(error || '');
    const kind = /serveur local/i.test(e) ? 'local'
      : /not a Pioneer receiver/i.test(e) ? 'foreign'
      : /ECONNREFUSED|refus/i.test(e) ? 'refused'
      : /EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|ETIMEDOUT|No route|unreachable|timeout|timed out|after \d+ ?ms/i.test(e) ? 'unreachable'
      : /abort|ECONNRESET|EPIPE|reset|closed|broken pipe/i.test(e) ? 'dropped' : 'other';
    return { kind, title: CONNECTION[kind][0], advice: CONNECTION[kind][1] };
  }
  // Suivi d'une coupure : fail() à chaque tentative ratée, ok() quand la connexion revient. Rien au journal si elle
  // revient vite (téléphone qui sort de veille), une seule ligne si la coupure dure plus que graceMs.
  // Les tentatives se suivent à 45 s au plus (30 s d'attente, 15 s d'essai) : un écart plus long, c'est l'appli figée
  // par la veille du téléphone, et ce temps-là ne compte pas (sinon le premier essai raté au réveil signale une coupure
  // de plusieurs heures). Coupure terminée : sa ligne devient un fait passé, sans réclamer l'attention (relevé sur des
  // SC-LX87 et SC-LX58, lents à répondre au démarrage : l'alerte restait affichée alors que tout fonctionnait).
  const ASLEEP_MS = 60000;
  const OUTAGE_OVER = ['La connexion a été interrompue un moment', "Elle est revenue d'elle-même. C'est courant juste après l'allumage du récepteur ou au réveil du téléphone."];
  // Appli cachée (away) : Android lui coupe le réseau, un échec n'y dit rien de l'ampli. Il n'est pas compté, et le temps
  // passé cachée non plus (SC-91, RMM4-PKAH : une alerte à chaque passage en arrière-plan).
  function createOutage({ journal, now = Date.now, graceMs = 30000, away = () => false }) {
    let since = null, last = 0, logged = null;   // logged : { title, raw } de la ligne mise au journal
    const pause = () => { if (!logged) since = null; };
    return {
      pause,
      fail(error, host) {
        if (away()) { pause(); return; }
        const t = now();
        if (since === null || (!logged && t - last > ASLEEP_MS)) since = t;
        last = t;
        if (logged || t - since < graceMs) return;
        const p = connectionProblem(error);
        logged = { title: p.title, raw: [host, error].filter(Boolean).join(' · ') };
        journal.add({ sev: 'major', title: p.title, advice: p.advice, raw: logged.raw, merge: true });
      },
      ok() {
        if (logged) journal.settle?.(logged.title, { sev: 'minor', title: OUTAGE_OVER[0], advice: OUTAGE_OVER[1], raw: `${logged.raw} · ${Math.round((now() - since) / 1000)} s` });
        since = null; logged = null;
      },
    };
  }

  // Écran de connexion : une coupure involontaire après une connexion réussie (téléphone qui revient au premier plan,
  // Wi-Fi qui décroche un instant) se répare en général seule en 1 à 3 s ; l'écran n'apparaît qu'au bout de graceMs
  // (1.5.5, 19 décembre : « ampli introuvable » affiché deux secondes au retour dans l'appli). Au lancement, sur
  // « Changer de récepteur » et en démo, il apparaît tout de suite. update() rend { show, wait } : wait = ms avant de
  // redemander ; les états d'une même coupure ne repoussent pas l'échéance.
  function createOverlayGate({ now = Date.now, graceMs = 5000 } = {}) {
    let until = 0;
    return {
      // Retour dans l'appli : le délai passé appli cachée ne compte pas, la reconnexion a de nouveau le temps d'aboutir
      restart() { until = 0; },
      update(d, { wasConnected, shown }) {
        if (d?.status === 'connected') { until = 0; return { show: false, wait: 0 }; }
        if (shown || !wasConnected || d?.retry === false || d?.demo) return { show: true, wait: 0 };
        if (!until) until = now() + graceMs;
        const wait = until - now();
        return wait > 0 ? { show: false, wait } : { show: true, wait: 0 };
      },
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
  // Le même masquage partout où une adresse peut se glisser (trace, journal, pages relevées sur l'ampli) : la trace recopie
  // ce que dit l'ampli, dont sa MAC (« SVB… ») et son nom réseau (« SSO… »), et les erreurs de connexion citent les IP.
  // MAC écrite sans séparateur (identifiant d'une annonce ECN eISCP, « 0009B0123456 ») : masquée de même.
  const IP_RE = /\b(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}\b/g, MAC_RE = /\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/gi, HEX_MAC_RE = /\b[0-9a-f]{12}\b/gi;
  // Nom d'hôte tapé à la place d'une adresse (« ampli.dupont.lan ») : il peut porter un nom de famille. Masqué là où l'appli
  // l'écrit : titre de l'échec de connexion et erreur de résolution, y compris pour un nom essayé auparavant.
  const NAMED_RE = /^(?!\d+\.\d+\.\d+\.)\S+(?= ne répond pas comme un récepteur)/, LOOKUP_RE = /((?:ENOTFOUND|EAI_AGAIN) )[^\s)]+/g;
  // name : nom réseau de l'ampli, ou liste de noms à masquer
  function scrub(text, name) {
    let t = String(text ?? '');
    for (const n of [].concat(name || [])) if (n && n.length > 2) t = t.split(n).join('(name masked)');
    t = t.replace(NAMED_RE, '(name masked)').replace(LOOKUP_RE, '$1(name masked)');
    return t.replace(MAC_RE, (m) => maskMac(m)).replace(HEX_MAC_RE, (m) => maskMac(m)).replace(IP_RE, (m, net) => `${net}.x`);
  }
  function scrubLine(text, name) {
    const t = String(text ?? '');
    if (t.startsWith('SVB')) return `SVB${maskMac(t.slice(3)) || ''}`;
    if (t.startsWith('SSO')) return 'SSO(masked)';
    return scrub(t, name);
  }
  // Identifiant du navigateur réduit au système et au moteur (pas de modèle de téléphone ni de numéro de build)
  function shortAgent(ua) {
    const u = String(ua || '');
    if (!u) return null;
    const os = /Android (\d+)/.exec(u) ? `Android ${/Android (\d+)/.exec(u)[1]}` : /(?:iPhone|iPad|CPU) OS (\d+)/.exec(u) ? `iOS ${/(?:iPhone|iPad|CPU) OS (\d+)/.exec(u)[1]}`
      : /Windows/.test(u) ? 'Windows' : /Mac OS X/.test(u) ? 'macOS' : /Linux|X11/.test(u) ? 'Linux' : 'other OS';
    const m = /(Firefox|Edg|Chrome)\/(\d+)/.exec(u) || (/Safari\//.test(u) && /(Version)\/(\d+)/.exec(u));
    return `${os} · ${m ? `${m[1] === 'Version' ? 'Safari' : m[1] === 'Edg' ? 'Edge' : m[1]} ${m[2]}` : 'other browser'}`;
  }
  const hhmmss = (t) => new Date(t).toISOString().slice(11, 23);

  // Résumé de la trace, pour voir d'un coup d'œil ce que l'ampli comprend sans relire 1500 lignes :
  //   queries : questions posées. answered = vraie réponse, ack = simple « R » (liste : acked), silent = rien (liste : unanswered) ; shared = une même
  //             réponse rendue à plusieurs questions (l'ampli ne lit que le début : « ?FL » → « FN02 » comme « ?F »)
  //   writes  : commandes envoyées (hors questions) et ce qui est revenu juste après ([] = rien), les plus récentes à la fin
  //   idleAck : secondes entre deux « R » spontanés ; drops : connexions perdues pendant la trace
  function summarize(trace = [], windowMs = 1500) {
    const queries = { sent: 0, answered: 0, ack: 0, silent: 0 };
    const acked = new Set(), silent = new Set(), errors = new Set(), by = new Map(), writes = new Map(), gaps = [];
    // open : les dernières commandes, encore ouvertes aux réponses en retard. Un ampli un peu lent répond à une question
    // après le départ de la suivante (SC-LX87 : RGB19… arrivé après ?RGB20) : une réponse qui commence par le code d'une
    // question précédente encore sans réponse lui revient ; sinon elle va à la dernière commande partie.
    const OPEN_MAX = 4;
    let open = [], lastIdle = null, up = false, drops = 0;
    const close = (cur) => {
      const real = cur.rx.filter((x) => x !== 'R');
      if (cur.text.startsWith('?')) {
        queries.sent++;
        if (real.length) { queries.answered++; if (real.every((a) => /^[EB]\d\d$/.test(a))) errors.add(cur.text); for (const a of real) { if (!by.has(a)) by.set(a, new Set()); by.get(a).add(cur.text); } }
        else if (cur.rx.length) { queries.ack++; acked.add(cur.text); }
        else { queries.silent++; silent.add(cur.text); }
      } else {
        const w = writes.get(cur.text) || { cmd: cur.text, n: 0, answers: new Set() };
        w.n++; for (const a of cur.rx) w.answers.add(a);
        writes.delete(cur.text); writes.set(cur.text, w);
      }
    };
    const owner = (text, t) => {
      open = open.filter((o) => (t - o.t <= windowMs ? true : (close(o), false)));
      const code = (o) => o.text.slice(1);
      const late = open.slice(0, -1).find((o) => o.text.startsWith('?') && code(o).length >= 2 && !o.rx.some((x) => x !== 'R') && text.startsWith(code(o)));
      return late || open[open.length - 1] || null;
    };
    for (const l of trace) {
      if (l.dir === 'tx') { open.push({ text: l.text, t: l.t, rx: [] }); while (open.length > OPEN_MAX) close(open.shift()); }
      else if (l.dir === 'rx') {
        const o = owner(l.text, l.t);
        if (o) o.rx.push(l.text);
        else if (l.text === 'R') { if (lastIdle !== null) gaps.push(l.t - lastIdle); lastIdle = l.t; }
      } else if (/^connexion : /.test(l.text)) {
        const on = l.text === 'connexion : connected';
        if (up && !on) drops++;
        up = on;
      }
    }
    open.forEach(close);
    gaps.sort((a, b) => a - b);
    const shared = {};
    for (const [answer, qs] of by) if (qs.size > 1 && Object.keys(shared).length < 30) shared[answer] = [...qs].slice(0, 12);
    return {
      queries: { ...queries, acked: [...acked].slice(0, 300), unanswered: [...silent].slice(0, 100), errors: [...errors].slice(0, 300), shared },
      writes: [...writes.values()].slice(-80).map((w) => ({ cmd: w.cmd, n: w.n, answers: [...w.answers].slice(0, 6) })),
      idleAck: gaps.length ? Math.round(gaps[gaps.length >> 1] / 1000) : null, drops,
    };
  }

  // Accès réseau annexes relevés par le moteur (/api/netprobe) : réduits à l'essentiel, sans adresse.
  function cleanNetwork(n, name) {
    if (!n || n.skipped || !n.ports) return null;
    const page = (p) => (p ? { code: p.code ?? null, server: p.server || null, ...(p.title !== undefined ? { title: scrub(p.title, name) } : { body: scrub(String(p.body || '').slice(0, 1500), name) }) } : null);
    return { ports: n.ports, http: n.http ? { status: page(n.http.status), home: page(n.http.home) } : null };
  }

  /* --- commandes refusées, avec l'état de l'ampli à ce moment --- */
  // Un refus (E02, E06…) s'explique presque toujours par un réglage de l'ampli : zone éteinte, source, mode d'écoute,
  // configuration d'enceintes. Chaque refus est gardé avec cet état, et avec l'état dans lequel le même réglage a été
  // accepté s'il l'a été : le rapport les donne côte à côte. Des codes et des booléens, rien qui identifie l'ampli.
  // Version qui a vu chaque refus : « 1.5.6+105069 » (le second nombre est celui d'Android, seul à distinguer deux mises à
  // jour de la bêta). Un refus noté sous une ancienne version reste joint aux rapports suivants : sans elle, un défaut
  // corrigé semblait revenir. v0 : première version qui l'a vu ; v : la dernière. Absentes : noté avant que ce soit retenu.
  const VERSION_TAG = /^\d{1,3}\.\d{1,3}\.\d{1,3}(\+\d{1,9})?$/;
  const buildOf = (b) => (Number.isInteger(b) && b > 0 && b < 1e9 ? b : null);
  const versionTag = (version, build = null) => { const t = `${version}${buildOf(build) ? `+${build}` : ''}`; return VERSION_TAG.test(t) ? t : null; };
  const REFUSAL_MAX = 20, STATE_FLAGS = ['power', 'z2', 'z3', 'hdz'], STATE_CODES = ['input', 'z2input', 'mode', 'speakers'];
  const refusalState = (s) => ({
    power: s?.power ?? null, z2: s?.z2?.power ?? null, z3: s?.z3?.power ?? null, hdz: s?.hdz?.power ?? null,
    input: s?.input ?? null, z2input: s?.z2?.input ?? null, mode: s?.mode ?? null, speakers: s?.params?.SSF ?? null,
  });
  // Réglage visé, sans sa valeur : « 45ZGB » et « 52ZGB » sont le même
  const settingOf = (cmd) => String(cmd || '').replace(/\d+/g, '');
  function noteRefusal(list = [], r, s, now = Date.now(), version = null) {
    if (!r || typeof r.cmd !== 'string' || !r.cmd || r.cmd.startsWith('?')) return list;
    const cmd = settingOf(r.cmd), state = refusalState(s), sig = JSON.stringify(state);
    const hit = list.find((e) => e.cmd === cmd && e.code === r.code && JSON.stringify(e.state) === sig);
    if (hit) return list.map((e) => (e === hit ? { ...e, n: e.n + 1, last: r.cmd, at: now, ...(version ? { v: version } : {}) } : e));
    return [...list, { cmd, code: r.code, n: 1, last: r.cmd, at: now, state, ok: null, ...(version ? { v0: version, v: version } : {}) }].slice(-REFUSAL_MAX);
  }
  // Le même réglage accepté plus tard : l'état de ce moment se range à côté de chaque refus de ce réglage
  function noteAccepted(list = [], r, s, now = Date.now(), version = null) {
    const cmd = settingOf(r?.cmd);
    if (!cmd || !list.some((e) => e.cmd === cmd)) return list;
    const state = refusalState(s);
    return list.map((e) => (e.cmd === cmd ? { ...e, ok: { n: (e.ok?.n || 0) + 1, last: r.cmd, at: now, state, ...(version ? { v: version } : {}) } } : e));
  }
  // Pour le rapport : rien n'y entre sans être relu (la liste vient du stockage du téléphone). differs : ce qui diffère
  // entre l'état du refus et celui de l'acceptation, donc les causes possibles du refus.
  function cleanRefusals(list) {
    if (!Array.isArray(list)) return [];
    const count = (n) => (Number.isInteger(n) && n > 0 ? Math.min(n, 9999) : 1);
    const when = (t) => (Number.isFinite(t) && t > 0 && t < 8e15 ? new Date(t).toISOString() : null);
    const sent = (c) => (typeof c === 'string' && /^[A-Z0-9_]{1,24}$/.test(c) ? c : null);
    const seen = (o, ...keys) => Object.fromEntries(keys.filter((k) => typeof o[k] === 'string' && VERSION_TAG.test(o[k])).map((k) => [k, o[k]]));
    const code = (v) => (Number.isInteger(v) ? v : typeof v === 'string' && /^[A-Za-z0-9_]{1,8}$/.test(v) ? v : null);
    const stateOf = (s) => ({ ...Object.fromEntries(STATE_FLAGS.map((k) => [k, typeof s?.[k] === 'boolean' ? s[k] : null])), ...Object.fromEntries(STATE_CODES.map((k) => [k, code(s?.[k])])) });
    return list.filter((e) => e && typeof e === 'object' && typeof e.cmd === 'string' && /^[A-Z_]{1,12}$/.test(e.cmd) && typeof e.code === 'string' && /^(E\d\d|B00|silent)$/.test(e.code)).slice(-REFUSAL_MAX).map((e) => {
      const state = stateOf(e.state), ok = e.ok && typeof e.ok === 'object' ? { n: count(e.ok.n), last: sent(e.ok.last), at: when(e.ok.at), state: stateOf(e.ok.state), ...seen(e.ok, 'v') } : null;
      return { cmd: e.cmd, code: e.code, n: count(e.n), last: sent(e.last), at: when(e.at), ...seen(e, 'v0', 'v'), state, ok, differs: ok ? Object.keys(state).filter((k) => state[k] !== ok.state[k]) : [] };
    });
  }

  // Ampli eISCP (Onkyo, Integra, Pioneer récents) : ce qu'il sait faire, relevé par le pont (lib/eiscp.js, state.eiscp).
  // Relu champ par champ : sa fiche (marque, modèle, zones, entrées, fonctions annoncées), les codes reçus que l'appli ne
  // traduit pas, les commandes refusées « N/A » et les questions restées sans réponse. Rien d'autre n'y entre, et le nom
  // réseau de l'ampli en est retiré où qu'il soit.
  const EISCP_MAX = 60, CONTROLS_MAX = 200, ECODE = /^[A-Z0-9]{3}$/;
  function cleanEiscp(e, name) {
    if (!e || typeof e !== 'object') return null;
    const str = (x, n = 40) => (typeof x === 'string' && x ? scrub(x.replace(/[^\w .+\-/()]/g, '').trim().slice(0, n), name).slice(0, n) || null : null);
    const num = (x, max = 1e6) => (Number.isInteger(x) && x >= 0 ? Math.min(x, max) : null);
    const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
    const arr = (x) => (Array.isArray(x) ? x : []);
    const c = e.card && typeof e.card === 'object' ? e.card : null;
    const card = c && {
      brand: str(c.brand), category: str(c.category), year: str(c.year, 8), model: str(c.model), destination: str(c.destination, 8), firmware: str(c.firmware),
      zones: arr(c.zones).slice(0, 8).filter((z) => z && typeof z === 'object').map((z) => ({ id: str(z.id, 4), on: z.on === true, volstep: str(z.volstep, 4), volmax: str(z.volmax, 4), name: str(z.name, 16) })),
      selectors: arr(c.selectors).slice(0, 60).filter((x) => x && typeof x === 'object').map((x) => ({ id: str(x.id, 4), zone: num(x.zone, 255) })),
      presets: num(c.presets, 999),
      controls: arr(c.controls).filter((x) => x && typeof x === 'object' && typeof x.id === 'string' && /^[\w .+\-/()]{1,40}$/.test(x.id)).slice(0, CONTROLS_MAX)
        .map((x) => ({ id: str(x.id), v: str(x.v, 4), ...Object.fromEntries(['zone', 'min', 'max', 'step', 'code'].filter((k) => x[k] != null).map((k) => [k, str(x[k], 12)])) })),
      controlsTotal: num(c.controlsTotal),
    };
    const codes = (m, f) => Object.fromEntries(Object.entries(obj(m)).filter(([k, x]) => ECODE.test(k) && x && typeof x === 'object').slice(0, EISCP_MAX).map(([k, x]) => [k, { n: num(x.n) || 1, ...f(x) }]));
    const sampleOk = (v) => typeof v === 'string' && (/^[0-9A-Z+\-,/]{1,24}$/.test(v) || /^#\d{1,4}$/.test(v));
    const ecn = e.ecn && typeof e.ecn === 'object' ? { model: str(e.ecn.model), port: str(e.ecn.port, 6), region: str(e.ecn.region, 4) } : null;
    return {
      card: card || null, ecn,
      unknown: codes(e.unknown, (x) => ({ v: sampleOk(x.v) ? x.v : '' })),
      na: codes(e.na, (x) => ({ sent: typeof x.sent === 'string' && /^[A-Z0-9]{3}[0-9A-Z+\-]{0,21}$/.test(x.sent) ? x.sent : null })),
      silent: codes(e.silent, () => ({})),
    };
  }

  // Récepteurs qui se sont annoncés sur le réseau, un par adresse, gardés sur l'appareil : un récepteur qui se tait ensuite
  // garde ainsi un modèle dans le rapport (relevé : port eISCP ouvert et muet, modèle inconnu). Le nom donné par
  // l'utilisateur n'est pas retenu.
  const FOUND_MAX = 10;
  function noteFound(list, d) {
    const old = Array.isArray(list) ? list : [];
    if (!d || !d.host || !d.model) return old;
    return [{ host: d.host, source: d.source, brand: d.brand || null, model: d.model, port: d.port || null, eiscp: !!d.eiscp }, ...old.filter((x) => x && x.host !== d.host)].slice(0, FOUND_MAX);
  }
  // Pour le rapport : ce que la recherche et le test des ports ont vu, relu champ par champ, sans adresse ni nom.
  function cleanDiscovery(x) {
    if (!x || typeof x !== 'object') return null;
    const word = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);
    const text = (v) => (typeof v === 'string' ? scrub(v).replace(/&amp;/g, '&').replace(/[^\w .+&-]/g, '').trim().slice(0, 40) || null : null);
    const port = (v) => (Number.isInteger(v) && v > 0 && v < 65536 ? v : null);
    const dev = (d) => (d && typeof d === 'object' ? { source: word(d.source, /^(ssdp|ecn|verified|silent)$/), brand: text(d.brand), model: text(d.model), port: port(d.port), eiscp: d.eiscp === true } : null);
    const t = x.test && typeof x.test === 'object' ? x.test : null;
    return {
      target: dev(x.target), found: (Array.isArray(x.found) ? x.found : []).map(dev).filter(Boolean).slice(0, FOUND_MAX),
      test: t && { verdict: word(t.verdict, /^(ok|eiscp|mute|refused|unreachable|name)$/), eiscpVerified: typeof t.eiscpVerified === 'boolean' ? t.eiscpVerified : null,
        ports: (Array.isArray(t.ports) ? t.ports : []).filter((p) => p && port(p.port)).slice(0, 8).map((p) => ({ port: p.port, state: word(p.state, /^(open|refused|none)$/), answers: p.answers === true, silent: p.silent === true })) },
    };
  }

  // guided : résultat de la découverte guidée (public/guided.js), quand l'utilisateur l'a faite. build : numéro de version
  // Android (versionCode), seul à distinguer deux mises à jour de la même version ; null dans un navigateur.
  function buildReport({ app = {}, build = null, platform = 'web', state = null, host = null, config = {}, caps = {}, unsupported = {}, journal = [], trace = [], network = null, guided = null, check = null, discovery = null, refused = [], note = '', probe = false, now = Date.now } = {}) {
    const s = state || {}, named = Object.keys(s.names || {}), name = [s.friendlyName || '', host && maskHost(host) === 'nom d\'hôte masqué' && /[^\d.:]/.test(host) ? String(host) : ''];
    // Masquée une fois pour toutes : le résumé se calcule sur ces lignes, pas sur la trace brute. Une réponse « SVB… » ou
    // « SSO… » en retard y était recopiée telle quelle sous la commande suivante, MAC entière et nom réseau compris.
    const lines = trace.map((l) => ({ ...l, text: scrubLine(l.text, name) }));
    const cleanSteps = (g) => (g && Array.isArray(g.steps)
      ? { ...g, steps: g.steps.map((st) => ({ ...st, sent: (st.sent || []).map((x) => scrubLine(x, name)), answers: (st.answers || []).map((x) => scrubLine(x, name)) })) } : g || null);
    return {
      app: 'pioneer-remote', kind: 'diagnostic', version: app.version || '?', build: buildOf(build), platform, date: new Date(now()).toISOString(),
      note: String(note || '').slice(0, 2000), probe: !!probe,
      receiver: {
        model: s.model || null, firmware: s.firmware || null, name: null, protocol: s.protocol || 'pioneer',
        levelsMode: s.levelsMode || null, mac: maskMac(s.mac), host: maskHost(host), power: s.power ?? null, limited: !!s.limited,
        ...(s.eiscp ? { eiscp: cleanEiscp(s.eiscp, name) } : {}),
      },
      config: 'userAgent' in config ? { ...config, userAgent: shortAgent(config.userAgent) } : config, caps, unsupported,
      refused: cleanRefusals(refused),
      params: s.params || {}, inputs: named.length ? named : s.inputsPresent || [],
      summary: summarize(lines), network: cleanNetwork(network, name), discovery: cleanDiscovery(discovery), guided: cleanSteps(guided), check: cleanCheck(check),
      journal: journal.slice(0, MAX).map((e) => ({ t: new Date(e.t).toISOString(), sev: e.sev, title: scrub(e.title, name), raw: e.raw == null ? e.raw : scrub(e.raw, name), n: e.n || 1 })),
      trace: lines.slice(-TRACE_MAX).map((l) => `${hhmmss(l.t)} ${l.dir === 'tx' ? '→' : l.dir === 'rx' ? '←' : '·'} ${l.text}`),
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
  const appLine = (r) => `App: v${r.version} (${r.platform}${r.build ? `, build ${r.build}` : ''})`;
  const reportBody = (r, { repo = null } = {}) => [
    'AVRpi diagnostic report (attached file).', '',
    `Receiver: ${r.receiver?.model || 'unknown'} · firmware ${r.receiver?.firmware || '?'}`,
    appLine(r), '',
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
      appLine(r),
      g ? `Guided discovery: ${g.yes} working, ${g.no} not working, ${g.unknown} unsure` : null,
      id ? `Report code: ${id}` : `Report file: ${reportFileName(r)} (please attach it)`,
      '',
      `Problem: ${r.note ? r.note.slice(0, 400) : '(describe it here)'}`,
    ].filter((l) => l !== null).join('\n');
    const title = `Report: ${r.receiver?.model || 'unknown model'} (v${r.version})`;
    return `https://github.com/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
  };

  // Le site compte les lancements. Pour savoir combien d'appareils différents il y a derrière, l'appli dit seulement si
  // c'est son premier lancement du jour (d=1), du mois (m=1), ou le tout premier après l'installation (n=1). Elle retient
  // elle-même la date de son dernier signal : aucun numéro ni identifiant ne quitte le téléphone. Dates en UTC, comme le site.
  function launchFlags(st, fresh, now = new Date()) {
    const today = now.toISOString().slice(0, 10), last = st.get('launchDay', null);
    let q = '';
    if (last !== today) q += '&d=1';
    if (!last || last.slice(0, 7) !== today.slice(0, 7)) q += '&m=1';
    // Installation : retenue tant que le site ne l'a pas reçue (au lancement suivant, l'appli a déjà écrit ses réglages)
    if (fresh && last == null && st.get('launchNew', false) !== true) st.set('launchNew', true);
    if (last == null && st.get('launchNew', false) === true) q += '&n=1';
    return q;
  }
  // Le signal n'est noté « fait » qu'une fois reçu par le site : hors ligne, il repart au lancement suivant.
  function launchDone(st, now = new Date()) { st.set('launchDay', now.toISOString().slice(0, 10)); }
  // get(drapeaux) fait la requête et rend sa promesse ; elle est rendue telle quelle à l'appelant (réponse ou échec).
  function launchPing(st, fresh, get, now = new Date()) {
    return get(launchFlags(st, fresh, now)).then((r) => { if (r?.ok) launchDone(st, now); return r; });
  }

  // Modèle d'ampli utilisé, pour étudier la compatibilité : envoyé au site au plus une fois par jour et par modèle, avec
  // les mêmes drapeaux que launchFlags (d=1 premier signal du jour pour ce modèle, m=1 du mois). Rien d'autre sur l'ampli :
  // ni adresse, ni MAC, ni nom. Renvoie la requête à envoyer, ou null si ce modèle a déjà été signalé aujourd'hui.
  // Un seul essai par lancement et par jour (ampSent, en mémoire : le rendu appelle ceci à chaque état) ; le signal n'est
  // noté « fait » (ampDone) qu'une fois reçu par le site, sinon il repart au lancement suivant.
  const ampSent = {};   // modèle → jour de l'essai
  const ampModel = (s) => (typeof s?.model === 'string' ? s.model.trim().slice(0, 30) : '');
  function ampQuery(st, s, now = new Date()) {
    const model = ampModel(s);
    if (!model) return null;
    const today = now.toISOString().slice(0, 10), seen = st.get('ampSeen', {}) || {}, last = seen[model];
    if (last === today || ampSent[model] === today) return null;
    ampSent[model] = today;
    const q = `&amp=${encodeURIComponent(model)}&proto=${s.protocol === 'eiscp' ? 'eiscp' : 'pioneer'}${s.limited ? '&lim=1' : ''}&d=1`
      + (!last || last.slice(0, 7) !== today.slice(0, 7) ? '&m=1' : '');
    return q;
  }
  function ampDone(st, s, now = new Date()) {
    const model = ampModel(s);
    if (!model) return;
    const keep = Object.entries({ ...(st.get('ampSeen', {}) || {}), [model]: now.toISOString().slice(0, 10) }).sort((a, b) => (a[1] < b[1] ? 1 : -1)).slice(0, 10);
    st.set('ampSeen', Object.fromEntries(keep));
  }
  // get(requête) fait la requête et rend sa promesse. Le comptage ne doit jamais gêner l'appli : aucun échec ne remonte.
  function ampPing(st, s, get, now = new Date()) {
    const q = ampQuery(st, s, now), who = { model: ampModel(s) };
    if (!q) return Promise.resolve();
    return Promise.resolve().then(() => get(q)).then((r) => { if (r?.ok) ampDone(st, who, now); }).catch(() => {});
  }

  // Bandeaux : l'état (démo, veille) s'affiche toujours ; parmi les conseils, un seul à la fois, le plus utile d'abord.
  // Empilés, ils repoussaient le volume hors de l'écran ; le suivant vient quand le premier est traité ou ignoré.
  const BANNER_STATE = ['demo', 'standby'], BANNER_HINTS = ['update', 'news', 'limited', 'netStandby', 'discover', 'playTest'];
  function banners(want) {
    const hint = BANNER_HINTS.find((k) => want[k]);
    return [...BANNER_STATE.filter((k) => want[k]), ...(hint ? [hint] : [])];
  }
  const cmpVersion = (a, b) => {
    const pa = String(a).replace(/^v/, '').split('.').map(Number), pb = String(b).replace(/^v/, '').split('.').map(Number);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
  };
  // Lien reçu du site : ouvert seulement s'il mène là où ce genre de lien doit mener (boutique, dépôt du projet,
  // page de don connue). Si l'adresse du site passait un jour en d'autres mains, elle ne pourrait pas envoyer les
  // applis installées vers une fausse mise à jour. Retourne l'adresse, ou null.
  const SUPPORT_HOSTS = ['ko-fi.com', 'liberapay.com', 'buymeacoffee.com', 'opencollective.com', 'paypal.com', 'paypal.me'];
  function trustedLink(url, kind, repo = '') {
    let u;
    try { u = new URL(url); } catch { return null; }
    if (typeof url !== 'string' || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const host = u.hostname.replace(/^www\./, ''), owner = String(repo).split('/')[0];
    const ok = kind === 'update' ? host === 'play.google.com' || (!!owner && host === 'github.com' && u.pathname.startsWith(`/${owner}/`))
      : kind === 'store' ? host === 'play.google.com'
      : kind === 'playTest' ? host === 'play.google.com' || host === 'groups.google.com'
        : kind === 'support' ? SUPPORT_HOSTS.includes(host) || (host === 'github.com' && u.pathname.startsWith('/sponsors/'))
          : false;
    return ok ? url : null;
  }
  // Mise à jour à proposer d'après ce que le site annonce : null si l'appli est à jour ou si cette version a été ignorée.
  // Le lien direct du site ne vaut que pour l'appli Android. Sans lui : l'APK de la version (module « apk », voir
  // update-apk.js), ou sa page sur ordinateur. Version Google Play (pas de module) : la fiche de la boutique, ou rien.
  function updateOffer(latest, { current, native, repo, hidden = null, apk = null }) {
    const version = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(latest?.version || '') ? latest.version : null;
    if (!version || cmpVersion(version, current) <= 0 || hidden === version) return null;
    const direct = native ? trustedLink(latest?.url, apk ? 'update' : 'store', repo) : null;
    if (direct) return { version, label: 'Mettre à jour', url: direct };
    return apk ? Object.assign({ version }, apk.offer(version, { native, repo })) : null;
  }

  /* --- vérification de compatibilité, pilotée par le site --- */
  // Une question au récepteur, rien d'autre : « ?» suivi de lettres capitales et de chiffres. Le site peut en ajouter sans
  // nouvelle version de l'appli, jamais une commande qui agit sur l'ampli.
  const QUERY_RE = /^\?[A-Z0-9_]{1,16}$/;
  const isQuery = (q) => typeof q === 'string' && QUERY_RE.test(q);
  // Consigne lue sur le site : { version, ask, queries, models }. Version entière positive, sinon pas de consigne.
  // models : questions propres à un modèle, { "SC-LX87": { version, queries } } ; le nom exact, ou un début de nom suivi de
  // « * ». Validées comme les autres : des questions de lecture seulement, 40 modèles et 60 questions par modèle au plus.
  const MODEL_KEY = /^[A-Za-z0-9][A-Za-z0-9 .+\/_-]{1,29}\*?$/;
  function checkInstruction(x) {
    if (!x || typeof x !== 'object' || !Number.isInteger(x.version) || x.version < 1) return null;
    const queriesOf = (list, max) => (Array.isArray(list) ? [...new Set(list.filter(isQuery))].slice(0, max) : []);
    const out = { version: x.version, ask: x.ask === true, queries: queriesOf(x.queries, 200) }, models = {};
    if (x.models && typeof x.models === 'object' && !Array.isArray(x.models)) {
      for (const [name, m] of Object.entries(x.models)) {
        if (Object.keys(models).length >= 40) break;
        if (!MODEL_KEY.test(name) || !m || typeof m !== 'object' || !Number.isInteger(m.version) || m.version < 1) continue;
        const queries = queriesOf(m.queries, 60);
        if (queries.length) models[name] = { version: m.version, queries };
      }
    }
    return Object.keys(models).length ? { ...out, models } : out;
  }
  // Questions que la consigne adresse au modèle connecté : son nom exact d'abord, sinon le début de nom le plus long.
  function checkTarget(instr, model) {
    const name = typeof model === 'string' ? model.trim() : '';
    if (!name || !instr?.models || typeof instr.models !== 'object') return null;
    const all = Object.entries(instr.models), exact = all.find(([k]) => k === name);
    if (exact) return exact[1];
    const starts = all.filter(([k]) => k.endsWith('*') && name.startsWith(k.slice(0, -1))).sort((a, b) => b[0].length - a[0].length);
    return starts.length ? starts[0][1] : null;
  }
  // Quoi vérifier : tout la première fois ; ensuite seulement la différence, c'est-à-dire les questions jamais posées
  // (nouvelles dans l'appli ou ajoutées par le site) et celles restées en erreur. Rien si le relevé est à jour.
  // Questions du modèle (checkTarget) : posées une fois par version de sa consigne, même si tout le reste est à jour, et
  // même si elles ont déjà été posées (c'est leur réponse d'aujourd'hui qui est demandée). « targeted » dit laquelle.
  function checkPlan(instr, local, { app, appQueries = [], model = null }) {
    const none = { mode: 'none', queries: [] };
    if (!instr?.ask) return none;
    const target = checkTarget(instr, model);
    if (!local) return target ? { mode: 'full', queries: [...target.queries], targeted: target.version } : { mode: 'full', queries: [] };
    const due = target && target.version > (local.targeted || 0) ? target : null;
    const current = local.version >= instr.version && local.app === app;
    const asked = new Set(local.asked || []);
    const fresh = current ? [] : [...instr.queries, ...appQueries].filter((q) => isQuery(q) && !asked.has(q));
    const again = current ? [] : (local.failed || []).filter(isQuery);
    const queries = [...new Set([...fresh, ...again, ...(due ? due.queries : [])])].sort();
    if (!queries.length) return none;
    return due ? { mode: 'delta', queries, targeted: due.version } : { mode: 'delta', queries };
  }
  // Questions posées restées sans réponse utile : silence, simple accusé de réception, ou erreur.
  function checkFailed(sum, asked) {
    const q = sum?.queries || {}, bad = new Set([...(q.unanswered || []), ...(q.acked || []), ...(q.errors || [])]);
    return asked.filter((x) => bad.has(x));
  }
  // Relevé gardé sur le téléphone, par modèle : ce qui a déjà été posé, ce qui reste en erreur.
  function checkRecord(prev, { instr, app, asked, failed, targeted, now = Date.now() }) {
    const all = [...new Set([...(prev?.asked || []), ...asked])], again = new Set(asked);
    const still = (prev?.failed || []).filter((q) => !again.has(q));
    const rec = { version: instr.version, app, at: now, asked: all, failed: [...new Set([...still, ...failed])] };
    // Version de la consigne du modèle à laquelle ce téléphone a répondu (questions par modèle)
    const t = Math.max(Number.isInteger(targeted) ? targeted : 0, Number.isInteger(prev?.targeted) ? prev.targeted : 0);
    return t > 0 ? { ...rec, targeted: t } : rec;
  }
  // Accord donné une fois : les vérifications suivantes partent seules. Sinon on demande, une fois par version.
  function checkPrompt({ asked, consent }) {
    if (consent === true) return 'auto';
    // Refus explicite (case décochée dans « À propos ») : plus jamais proposé
    return asked || consent === false ? null : 'ask';
  }
  function cleanCheck(c) {
    if (!c || typeof c !== 'object') return null;
    return { version: Number.isInteger(c.version) ? c.version : 0, mode: c.mode === 'full' ? 'full' : 'delta', asked: Number.isInteger(c.asked) ? c.asked : 0,
      failed: (Array.isArray(c.failed) ? c.failed : []).filter(isQuery).slice(0, 300),
      // Réponse aux questions du modèle : version de leur consigne
      ...(Number.isInteger(c.targeted) && c.targeted > 0 ? { targeted: c.targeted } : {}) };
  }

  /* --- envoi différé : le site ne répond pas, le rapport attend sur le téléphone --- */
  // Pas de message d'erreur : le rapport est gardé et renvoyé seul, une heure plus tard puis de plus en plus espacé
  // (au plus un jour), abandonné après 14 jours. 5 rapports en attente au plus (les plus récents). Un rapport que le
  // site refuse (trop gros, pas un rapport) ne repartira jamais : il est oublié.
  const HOUR = 3600e3, OUTBOX_MAX = 5, OUTBOX_DAYS = 14;
  // Requêtes au site du projet (comptage, rapports). Robot de Google (Firebase Test Lab, à chaque envoi sur Google Play) :
  // rien ne part ; l'erreur « HTTP 400 » fait oublier un rapport au lieu de le garder en attente.
  // Site muet : la requête est abandonnée au bout de 30 s, sinon elle bloquait la file et les boutons du rapport.
  function createSiteFetch({ fetch, testLab, timeout = 30000 }) {
    let robot = null;
    return async (url, opts) => {
      robot = robot || Promise.resolve().then(() => !!testLab && testLab()).catch(() => false);
      if (await robot === true) throw new Error('HTTP 400 (Test Lab)');
      const stop = new AbortController(), t = setTimeout(() => stop.abort(), timeout);
      try { return await fetch(url, { ...opts, signal: stop.signal }); } finally { clearTimeout(t); }
    };
  }
  function createOutbox({ store, send, now = Date.now, onSent = () => {}, key = 'outbox' }) {
    const read = () => { const v = store.get(key, []); return Array.isArray(v) ? v : []; };
    const write = (v) => { try { store.set(key, v); } catch { /* stockage plein : tant pis pour ce rapport */ } };
    const refused = (e) => /HTTP (400|413)\b/.test(String(e?.message || e));
    let busy = false;
    async function submit(report) {
      try { return { id: await send(report) }; } catch (e) {
        if (refused(e)) return { refused: true };
        write([...read(), { report, at: now(), tries: 0, next: now() + HOUR }].slice(-OUTBOX_MAX));
        return { queued: true };
      }
    }
    // force : le réseau vient de revenir, l'heure prévue pour le prochain essai n'a plus de sens
    async function flush({ force = false } = {}) {
      if (busy) return 0;
      busy = true;
      let sent = 0;
      try {
        for (const item of read()) {
          const t = now();
          if (t - item.at > OUTBOX_DAYS * 86400e3) { write(read().filter((x) => x.at !== item.at)); continue; }
          if (item.next > t && !force) continue;
          try {
            const id = await send(item.report);
            write(read().filter((x) => x.at !== item.at)); sent++;
            onSent(id, item.report);
          } catch (e) {
            const tries = item.tries + 1;
            write(refused(e) ? read().filter((x) => x.at !== item.at) : read().map((x) => (x.at === item.at ? { ...x, tries, next: t + Math.min(24 * HOUR, HOUR * 2 ** tries) } : x)));
          }
        }
      } finally { busy = false; }
      return sent;
    }
    return { submit, flush, list: read };
  }
  // Vérification par paquets de 5 questions : le relevé est enregistré après chaque paquet. Une coupure (téléphone en
  // veille, Wi-Fi) met en pause ; le paquet perdu est refait à la reprise, automatique au retour de la connexion. Un arrêt
  // demandé n'est repris que sur demande. ready() : modèle de l'ampli joignable, ou null.
  function createCheckRunner({ store, probe, ready, failedOf, onFinish, onChange = () => {}, settle = () => new Promise((r) => setTimeout(r, 1200)), chunk = 5, key = 'checkRun', now = Date.now }) {
    let running = false, stopReq = false;
    const read = () => store.get(key, null), write = (r) => store.set(key, r);
    function state() { const run = read(); return { running, run, done: run ? run.asked.length : 0, total: run ? run.asked.length + run.queue.length : 0 }; }
    async function resume({ auto = false } = {}) {
      const r = read();
      if (!r || running || (auto && r.stopped) || ready() !== r.model) return false;
      running = true; stopReq = false; r.stopped = false; write(r); onChange();
      try {
        while (r.queue.length) {
          if (stopReq) { r.stopped = true; write(r); return false; }
          if (ready() !== r.model) return false;
          const part = r.queue.slice(0, chunk), t0 = now();
          let res = null;
          try { res = await probe(part); } catch { res = null; }
          await settle();
          if (!res || res.complete === false || ready() !== r.model) { if (stopReq) { r.stopped = true; write(r); } return false; }
          let failed = [];
          try { failed = failedOf(part, t0); } catch { failed = []; }
          r.asked.push(...part); r.failed.push(...failed); r.queue = r.queue.slice(part.length); write(r); onChange();
        }
        write(null);
        await onFinish(r);
        return true;
      } finally { running = false; onChange(); }
    }
    function start({ model, version, mode, queue, targeted }) {
      if (running) return Promise.resolve(false);
      write({ model, version, mode, queue: [...new Set(queue)], asked: [], failed: [], startedAt: now(), stopped: false, ...(Number.isInteger(targeted) ? { targeted } : {}) });
      return resume();
    }
    function stop() { if (running) stopReq = true; else { const r = read(); if (r) { r.stopped = true; write(r); onChange(); } } }
    function cancel() { stopReq = running; write(null); onChange(); }
    return { state, start, resume, stop, cancel };
  }
  // Ce qui est en cours de vérification, pour suivre l'avancement
  const CHECK_CATEGORIES = [
    [/^\?(P|V|M|F|S|FL|AP|L|RGD|GAP|GAH|ICA|SUM)$/, 'État général'],
    [/^\?RG[BCF]/, 'Noms des entrées'],
    [/CLV$|^\?ILV$/, 'Niveaux des enceintes'],
    [/^\?(FR|PR|TQ|TN|TC)/, 'Radio'],
    [/^\?(Z|Y|HZ)/, 'Zones'],
    [/^\?(BA|TR|TO|AT|AR|PQ|SPK|AST|ILV)/, 'Réglages audio'],
    [/^\?V[A-Z]/, 'Réglages vidéo'],
    [/^\?H/, 'HDMI'],
    [/^\?S[A-Z]/, 'Réglages du système'],
  ];
  function checkCategory(q) {
    const hit = CHECK_CATEGORIES.find(([re]) => re.test(String(q || '')));
    return hit ? hit[1] : 'Autres réglages';
  }
  // Idée ou demande d'évolution : le texte de l'utilisateur, avec la fiche de l'ampli (sans trace ni adresse)
  function buildRequest(opts = {}) {
    return { ...buildProfile({ ...opts, works: true }), works: null, request: true, note: String(opts.note || '').slice(0, 2000) };
  }

  // D'où vient un récepteur trouvé par la recherche (affiché sous son nom) : une phrase, pas le nom interne. Une annonce
  // ECN (eISCP) se dit comme une annonce UPnP.
  const FOUND_BY = { ssdp: "s'est annoncé sur le réseau", ecn: "s'est annoncé sur le réseau", verified: 'trouvé par balayage du réseau', silent: 'ne répond pas encore : il sort peut-être de veille' };
  const foundBy = (source) => FOUND_BY[source] || String(source || '');

  return { createCheckRunner, checkCategory, buildRequest, refusalState, versionTag, noteRefusal, noteAccepted, checkInstruction, checkTarget, checkPlan, checkFailed, checkRecord, checkPrompt, createSiteFetch, createOutbox, launchFlags, launchDone, launchPing, ampQuery, ampDone, ampPing, banners, foundBy, cmpVersion, trustedLink, updateOffer, createJournal, createTrace, rejectedEntry, rejectedWhat, diagText, connectionProblem, createOutage, createOverlayGate, maskMac, maskHost, summarize, noteFound, buildReport, buildProfile, reportSubject, reportFileName, reportBody, ticketUrl, MAX, TRACE_MAX };
})();
if (typeof module !== 'undefined') module.exports = Diag;
