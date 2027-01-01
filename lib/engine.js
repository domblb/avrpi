'use strict';
// Moteur de l'application : routes /api/*, sécurité et préréglages, indépendant du transport.
// Utilisé par server.js (HTTP + SSE) et par l'application Android (appels locaux dans la WebView).
// Aucune dépendance Node : tout ce qui touche au système (sockets, fichiers, démo) est injecté.
const { CMD, INPUTS, LISTENING_MODES, MODE_RULES, MEDIA_SOURCES, mediaCommand, PARAMS, VIDEO_HELP, GLOSSARY, CHANNELS, INPUT_CHANNELS, CHANNEL_NAMES, EQ_BANDS, EQ_RANGE, CLV_CODES, QUERIES, levelVector, eqVector } = require('./protocol');
const { FULL_QUERIES } = require('./avr');
const presetsCore = require('./presets-core');
const { EISCP_PORT: EISCP, isEiscp, stopSignal } = require('./discovery-core');
const { PLACEHOLDER_MODEL } = require('./eiscp');
const { DEMO_LIST } = require('./fake-device');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// store : { getConfig(), saveConfig(obj), loadPresets(), savePresets(list) }
// startDemo(profile) -> Promise<{ host, port, close() }> ; discoverFn / identifyFn / diagnoseFn : découverte réseau
function createEngine({ avr, store, discoverFn, identifyFn, diagnoseFn = null, wakeFn = null, idFn = null, upnpMacFn = null, relocateAfterMs = 0, netProbeFn = null, wolFn = null, startDemo = null }) {
  const listeners = new Set();
  const emit = (event, data) => { for (const fn of listeners) fn(event, data); };
  const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

  const cfg = () => store.getConfig() || {};
  const eiscp = () => isEiscp(avr) || avr.state.protocol === 'eiscp';
  const maxVolume = () => { const v = cfg().maxVolume; return Number.isInteger(v) ? v : 161; };
  const gap = () => { const v = cfg().commandDelay; return Number.isInteger(v) ? clamp(v, 30, 500) : 80; };
  const volumeScale = () => ({ max: 185, zero: 161, step: 0.5, ...(eiscp() ? {} : cfg().volumeScale || {}) });
  // Zones 2, 3 et HDZone : 0..81 avec 81 = 0 dB et 1 dB par pas (doc. Pioneer VSX-1120 et FY13, aiopioneer
  // max_volume_zonex = 81, aucun modèle différent connu). Réglable dans Réglages → Compatibilité si un modèle diffère.
  // Liaison eISCP : le pont convertit tout dans ces échelles standard ; une échelle réglée pour un ampli classique n'y vaut
  // pas (avec 91 pour 0 dB, la limite affichée à −20 dB partait à −10 dB).
  const zoneScale = () => ({ max: 81, zero: 81, step: 1, ...(eiscp() ? {} : cfg().zoneScale || {}) });
  avr.gapMs = gap();

  // Écoute isolée : niveaux d'origine, en mémoire tant que le bouton est tenu. Ils sont aussi gardés dans la configuration
  // avec l'adresse de l'ampli : si l'appli s'arrête pendant l'isolement, ils sont remis à la connexion suivante au même
  // ampli (sinon les autres enceintes resteraient à -12 dB, sans trace des valeurs d'origine).
  let soloBackup = null, soloRestoring = false, linkSeq = 0, soloStarting = null;
  const soloKept = () => { const k = cfg().soloBackup; return k && typeof k.host === 'string' && Array.isArray(k.levels) && k.levels.every((v) => v === null || Number.isInteger(v)) ? k : null; };
  const liveMac = () => {
    const m = hexMac(avr.live?.mac);
    return /^[0-9A-F]{12}$/.test(m) && !/^(?:0{12}|F{12})$/.test(m) ? m : null;
  };
  // Identité de l'ampli retenue au départ d'un Solo, lue sur la liaison : sa MAC (seule à permettre la remise automatique),
  // à défaut son modèle, à défaut rien (« host » : remise à la main, à la même adresse)
  const soloIdentity = () => (liveMac() ? 'mac' : avr.live?.model && avr.live.model !== PLACEHOLDER_MODEL ? 'model' : 'host');
  const keepSolo = (levels) => {
    const c = { ...cfg() };
    if (levels) c.soloBackup = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), host: avr.host, mac: liveMac(), model: avr.live?.model, identity: soloIdentity(), mode: avr.state.levelsMode, levels };
    else delete c.soloBackup;
    store.saveConfig(c);
  };
  // Identifiant d'une sauvegarde ; celles d'avant n'en ont pas, il est tiré de leur contenu
  const soloId = (k) => {
    if (typeof k.id === 'string' && k.id) return k.id;
    let n = 5381;
    for (const c of JSON.stringify([k.host, k.mac, k.model, k.mode, k.levels])) n = (n * 33 + c.charCodeAt(0)) >>> 0;
    return 'h' + n.toString(36);
  };
  // Identité demandée dès qu'une sauvegarde attend, même à une autre adresse (ampli dont l'adresse a changé)
  avr.needsSoloIdentity = () => !demo && !!soloKept();
  // Sauvegarde gardée face à la liaison actuelle, jugée sur ce que l'ampli a dit sur cette liaison (avr.live), jamais
  // sur la lecture gardée. null : rien à faire, ou pas encore jugeable (lecture et identité de la liaison pas finies) ;
  // { levels, automatic } : même ampli, même plan de canaux (sans MAC confirmée : à la main) ; { blocked } : autre
  // ampli (« host »), autre appareil à cette adresse (« identity ») ou autre plan de canaux (« plan »), jamais rejouée.
  // Même adresse ou même modèle ne suffisent pas. Une ancienne sauvegarde sans MAC reste récupérable à la main.
  function soloVerdict() {
    const k = soloKept(), s = avr.state, live = avr.live;
    if (!k || !live || soloBackup || soloRestoring || demo || avr.status !== 'connected') return null;
    const mac = liveMac(), open = !live.settled || live.soloUpnp === 'asking', moved = k.host !== avr.host;
    // Autre adresse : le même ampli seulement si cette liaison donne la MAC de la sauvegarde
    if (moved && (!k.mac || (mac && mac !== k.mac))) return { blocked: 'host' };
    if (moved && !mac) return open ? null : { blocked: 'host' };
    if ((k.mac && mac && k.mac !== mac) || (k.model && live.model && k.model !== live.model)) return { blocked: 'identity' };
    // Identité retenue au départ du Solo (MAC ou modèle) : cette liaison doit redire la même, sinon la sauvegarde n'est
    // jamais rejouée. Sauvegarde sans identité (ancienne, ou ampli qui n'en dit aucune) : à la main, même adresse.
    const ident = k.identity || (k.mac ? 'mac' : k.model ? 'model' : 'host');
    const sameMac = !!(k.mac && mac === k.mac), sameModel = !!(k.model && live.model === k.model);
    if ((ident === 'mac' && !sameMac && !sameModel) || (ident === 'model' && !sameModel)) return open ? null : { blocked: 'identity' };
    if (open || !s.power || !s.levels) return null;
    const fits = k.levels.length === s.levels.length && (!k.mode || k.mode === s.levelsMode) && (s.levelsMode === 'CLV'
      ? k.levels.every((v, i) => v == null || live.channels.has(CHANNELS[i]))
      : live.block === k.levels.length && k.levels.every((v) => v != null));
    if (!fits) return { blocked: 'plan' };
    // Même ampli prouvé par sa MAC lue sur cette liaison (seule preuve qui vaille à une autre adresse) ; remise
    // automatique seulement si elle n'a pas déjà échoué sur cette liaison, sinon à la main (même à une autre adresse)
    const verified = !!(k.mac && k.mac === mac && k.mode && (!k.model || k.model === live.model));
    if (moved && !verified) return { blocked: 'host' };
    return { levels: k.levels, automatic: verified && !live.soloFailed };
  }
  // État Solo vu par l'interface : soloPending (récupérable à la main), soloBlocked (raison), soloKey (sauvegarde et
  // liaison montrées : une confirmation donnée pour une autre est refusée). Jamais repris d'une lecture gardée.
  function soloCheck() {
    const v = soloVerdict(), k = soloKept(), s = avr.state;
    const pending = !!v && !v.blocked && !v.automatic, blocked = v?.blocked || null;
    const key = (pending || blocked) && k ? `${soloId(k)}.${linkSeq}` : null;
    let changed = !!s.soloPending !== pending;
    s.soloPending = pending;
    if ((s.soloBlocked ?? null) !== blocked) { s.soloBlocked = blocked; changed = true; }
    if ((s.soloKey ?? null) !== key) { s.soloKey = key; changed = true; }
    if (v?.automatic) restoreSolo(v.levels);
    return changed;
  }
  const soloRefresh = () => { soloSettleSoon(); if (soloCheck()) avr.emit('state', avr.state); };
  // Lecture de la liaison finie depuis un instant (réponse à « ?SVB » arrivée ou non) : la sauvegarde peut être jugée.
  // Ampli sans MAC par « ?SVB » (VSX-921) : elle est relue sur sa page de description pour cette liaison, même déjà
  // connue (lecture gardée, liaison précédente), et ne vaut que si la liaison n'a pas changé entre-temps.
  const settleMs = () => Math.max(300, gap() * 10);
  function soloSettleSoon() {
    const live = avr.live;
    if (!live || live.settled || live.settleTimer || demo || avr.status !== 'connected' || !soloKept()) return;
    const later = () => { live.settleTimer = setTimeout(poll, settleMs()); live.settleTimer.unref?.(); };
    const poll = () => {
      live.settleTimer = null;
      if (avr.live !== live || avr.status !== 'connected' || demo || !soloKept()) return;
      if (avr.refreshing) live.quiet = false;
      else if (!live.quiet) live.quiet = true;   // lecture finie : encore un délai pour la dernière réponse
      else return soloSettle(live);
      later();
    };
    later();
  }
  function soloSettle(live) {
    live.settled = true;
    const k = soloKept(), host = avr.host, sock = avr.sock;
    if (upnpMacFn && k?.mac && !liveMac()) {
      live.soloUpnp = 'asking';
      Promise.resolve().then(() => upnpMacFn(host)).catch(() => null).then((m) => {
        if (avr.live !== live) return;
        live.soloUpnp = 'done';
        if (m && avr.sock === sock && avr.host === host && !liveMac()) { live.mac = m; avr.state.mac = m; }
        avr.emit('state', avr.state);
      });
    }
    soloRefresh();
  }
  let demo = null, demoProfile = null;   // faux récepteur interne (mode démo) et son profil
  // Départ d'un Solo sur une liaison qui n'a pas encore dit l'identité de l'ampli (lecture en cours, « ?RGD » posé tard) :
  // modèle et MAC demandés avant les autres questions, attendus 2,5 s au plus ; la MAC encore 0,4 s après le modèle.
  async function soloIdentify(cancelled = () => false) {
    if (liveMac() || !avr.live) return;
    const live = avr.live, limit = Date.now() + 2500;
    if (!live.model) avr.askFirst?.('?RGD');
    if (!eiscp()) avr.askFirst?.('?SVB');
    let modelAt = 0;
    while (avr.live === live && avr.status === 'connected' && !liveMac() && !cancelled() && Date.now() < limit) {
      if (live.model && !modelAt) modelAt = Date.now();
      if (modelAt && Date.now() - modelAt > 400) break;
      await new Promise((r) => setTimeout(r, 30));
    }
  }
  const stopDemo = async () => { if (!demo) return; const d = demo; demo = null; demoProfile = null; avr.disconnect(); avr.gapMs = gap(); await d.close(); };

  // L'état est poussé par paquets (~15/s max) : l'interrogation initiale produit une centaine de lignes.
  let stateTimer = null;
  avr.on('state', () => {
    if (stateTimer) return;
    stateTimer = setTimeout(() => { stateTimer = null; emit('state', avr.state); }, 60);
  });
  avr.on('status', (s) => emit('status', { ...s, demo: !!demo, demoProfile }));
  avr.on('status', (s) => {
    if (s.status === 'connected') {
      linkSeq++;
      // Journal : chaque liaison, son origine (choix d'un ampli, nouvelle tentative, retour au premier plan) et son protocole
      info(`link=${avr.link} reason=${avr.linkReason || 'select'} proto=${eiscp() ? 'eiscp' : 'pioneer'}`);
    } else soloBackup = null;   // jamais remis à un autre ampli
    soloRefresh();
  });
  // Journal : l'identité que la liaison a dite (MAC, à défaut modèle), sans l'une ni l'autre
  avr.on('state', () => {
    const live = avr.live;
    if (!live || demo) return;
    const id = liveMac() ? 'mac' : live.model && live.model !== PLACEHOLDER_MODEL ? 'model' : null;
    if (id && live.identityNoted !== id && live.identityNoted !== 'mac') { live.identityNoted = id; info(`identity=${id}`); }
  });
  avr.on('state', () => { soloSettleSoon(); soloCheck(); });
  avr.on('sync', soloRefresh);
  avr.on('read', soloRefresh);
  // Fin d'un Solo : les niveaux d'origine sont tous réécrits, sans comparer à ce que l'appli croit savoir (après une
  // relance elle croyait l'ampli déjà revenu, et n'écrivait rien). La sauvegarde gardée n'est effacée qu'une fois ces
  // niveaux relus sur l'ampli : une écriture partie n'est pas une écriture faite (refus « B00 » arrivé après que la file
  // s'est vidée, menu de l'ampli ouvert). Liaison tombée, refus ou niveaux jamais relus : elle reste, la reconnexion la
  // rejoue, ou elle se récupère à la main.
  async function restoreSolo(levels) {
    soloRestoring = true;
    avr.state.soloPending = false;
    avr.state.soloRestoring = true; avr.emit('state', avr.state);   // l'interface désactive le Solo d'ici là
    const live = avr.live;
    let done = false;
    try {
      const target = levelVector(levels, avr.state.levels), since = Date.now();
      sendLevelVector(target, { force: true });
      done = await written(0, { atMost: 60000, onTimeout: false }) && await levelsRead(target, live, since);
    } finally {
      // Sauvegarde effacée ou échec noté avant d'annoncer la fin : l'état émis fait rejuger la sauvegarde (soloCheck),
      // qui sinon la remettait de nouveau d'elle-même, en boucle
      soloRestoring = false; avr.state.soloRestoring = false;
      if (done && !demo && soloKept()) keepSolo(null);
      else if (!done && live && avr.live === live) live.soloFailed = true;
      avr.emit('state', avr.state);
    }
    info(`soloRestore=${done ? 'confirmed' : 'kept'}`);
  }
  // Niveaux relus après l'écriture (since) égaux à ceux visés, sur la même liaison : bloc entier relu (ILV), ou chaque
  // enceinte visée relue (CLV : une réponse d'une enceinte ne vaut pas pour une autre, dont l'appli peut garder une valeur
  // périmée). Questions reposées une fois, à mi-parcours ; au plus LEVELS_READ_MS (le menu des réglages audio de l'ampli
  // retient les niveaux une dizaine de secondes, voir APA_MS).
  const LEVELS_READ_MS = 12000;
  async function levelsRead(target, live, since) {
    const clv = avr.state.levelsMode === 'CLV';
    const want = target.map((v, i) => (v == null || (clv && !CLV_CODES[CHANNELS[i]]) ? null : clv ? clamp(v, 26, 74) : v));
    const ask = () => {
      const qs = clv ? want.flatMap((v, i) => (v == null ? [] : [`?${CLV_CODES[CHANNELS[i]]}CLV`])) : ['?ILV'];
      try { for (const q of qs) if (!avr.lowQueue.includes(q)) avr.send(q, { low: true }); } catch { /* liaison tombée */ }
    };
    const fresh = (i) => (clv ? (live.channelAt?.[CHANNELS[i]] || 0) : (live.levelsAt || 0)) >= since;
    const start = Date.now(), limit = start + LEVELS_READ_MS;
    let asked = 0;
    while (Date.now() < limit) {
      if (avr.live !== live || avr.status !== 'connected') return false;
      const cur = avr.state.levels;
      if (cur && want.every((v, i) => v == null || (fresh(i) && cur[i] === v))) return true;
      if (!asked || (asked === 1 && Date.now() - start > LEVELS_READ_MS / 2)) { ask(); asked++; }
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  }
  // Commandes de l'utilisateur toutes écrites (true) ou liaison tombée avant (false)
  // atMost, onTimeout : attente plus longue et réponse « non » au bout (une écriture de niveaux attend jusqu'à 10 s quand
  // l'ampli affiche son menu).
  // Volume d'un preset en place ? « down » : l'ampli le dit à la cible ou dessous ; « above » : plus rien n'est en route
  // et il le dit toujours au-dessus ; « unknown » : plus rien n'est en route et il ne dit pas son volume ; « cut » :
  // liaison tombée. « Plus rien en route » : file vide et aucune avance pas à pas depuis SETTLE_MS, le temps d'un écho
  // (ou d'un refus du volume absolu, qui fait passer au réglage pas à pas). L'attente est liée à la connexion où elle a
  // commencé : une reconnexion rapide (autre ampli choisi) passait entre deux coups d'œil, et l'autre ampli recevait « MF ».
  const SETTLE_MS = 1500;
  // Vrais niveaux des enceintes pendant un Solo (ou tant que sa sauvegarde attend) : ceux de l'ampli sont alors à −12 dB
  const trueLevels = () => {
    if (soloBackup) return soloBackup;
    const k = (soloRestoring || avr.state.soloPending) && !demo ? soloKept() : null;
    return k && avr.state.levels && k.levels.length === avr.state.levels.length ? k.levels : avr.state.levels;
  };
  let applySeq = 0;   // numéro du dernier preset appliqué : un preset remplacé pendant son attente ne touche plus à la sourdine
  function volumeSettled(target) {
    const limit = Date.now() + 120 * (gap() + 1500);
    let idleAt = 0;
    const sock = avr.sock;
    return new Promise((resolve) => {
      let cut = avr.status !== 'connected';
      const onStatus = (st) => { if (st?.status !== 'connected') cut = true; };
      avr.on('status', onStatus);
      const done = (v) => { avr.off('status', onStatus); resolve(v); };
      let reasked = false;
      const tick = () => {
        if (cut || avr.status !== 'connected' || avr.sock !== sock) return done('cut');
        const v = avr.state.volume, known = Number.isInteger(v);
        // Volume relu depuis la dernière consigne (son écho, ou la réponse à une question posée après elle) et plus aucune
        // consigne de volume sans écho : un volume d'avant (61 affiché, 151 écrit et pas encore confirmé) ne rend pas le son
        const read = avr.volumeSettledRead ? avr.volumeSettledRead('volume') : true;
        // Consigne du volume principal encore en file ou en avance pas à pas (volume réglé pendant le preset) : le volume
        // dit maintenant n'est pas celui qui restera. « MF » partait derrière elle, et le son revenait à 151 au lieu de 79.
        const rising = avr.stepping?.v?.path === 'volume' || (avr.stepWait || []).some((w) => w.v?.path === 'volume') ||
          !!avr.queue?.some((q) => /^(\d{3}VL|VU)$/.test(q.cmd));
        if (known && read && !rising && v <= target) return done('down');
        const busy = avr.stepping || avr.queue?.length;
        if (busy) idleAt = 0; else idleAt ||= Date.now();
        // Plus rien en route, rien relu depuis la consigne (écho perdu) : le volume est redemandé, une fois
        if (!busy && !read && !reasked && Date.now() - idleAt >= 500) {
          reasked = true; idleAt = Date.now();
          try { avr.send('?V', { low: true }); } catch { /* liaison tombée : vu au prochain coup d'œil */ }
        }
        if ((idleAt && Date.now() - idleAt >= SETTLE_MS) || Date.now() > limit) return done(known && read ? 'above' : 'unknown');
        setTimeout(tick, 30);   // attente bornée (limit) : pas d'unref, elle doit pouvoir finir
      };
      tick();
    });
  }
  function written(n, { atMost = n * (gap() + 1500) + 5000, onTimeout = true } = {}) {
    const limit = Date.now() + atMost;
    return new Promise((resolve) => {
      // Une coupure se voit à l'événement, pas seulement au prochain coup d'œil : une reconnexion rapide la masquait
      let cut = avr.status !== 'connected';
      const onStatus = (st) => { if (st?.status !== 'connected') cut = true; };
      avr.on('status', onStatus);
      const done = (v) => { avr.off('status', onStatus); resolve(v); };
      const tick = () => {
        if (cut || avr.status !== 'connected') return done(false);
        if (!avr.queue?.length && !avr.stepping) return done(true);
        if (Date.now() > limit) return done(onTimeout);
        setTimeout(tick, 30);   // attente bornée (limit) : pas d'unref, elle doit pouvoir finir
      };
      tick();
    });
  }

  // Ampli qui a changé d'adresse IP (box qui la réattribue par DHCP) : son adresse MAC et son modèle sont mémorisés.
  // Dès que l'adresse enregistrée ne répond pas, l'appli continue de la réessayer et lance en même temps une recherche
  // discrète, une seule par coupure. Le bon récepteur est celui qui a la même MAC ; à défaut de MAC connue (certains
  // modèles ne la donnent pas), le seul récepteur du même modèle ; à défaut de tout, le seul récepteur du réseau.
  // Deux candidats possibles : l'appli ne choisit pas et ne change rien. Un candidat doit toujours répondre comme un
  // récepteur Pioneer (son modèle à « ?RGD ») : la recherche signale aussi des appareils muets qui ont le port 23 ouvert
  // (une box), et l'appli s'y était reconnectée, perdant le modèle et l'adresse de l'ampli.
  // Une MAC faite de zéros (page du VSX-921) n'identifie rien : comme absente, y compris si elle a déjà été enregistrée
  const hexMac = (m) => String(m || '').replace(/[^0-9a-f]/gi, '').toUpperCase().replace(/^(?:0{12}|F{12})$/, '');
  // L'annonce du dernier scan associe un port non standard à son protocole. Identifiant conservé en local.
  let announcements = new Map();
  // MAC dite par la page UPnP ou l'annonce d'un ampli trouvé, par adresse ; en mémoire seulement
  const macs = new Map();
  let lost = null, selection = 0, search = null;
  // Allumage demandé alors que l'ampli n'est pas joignable : « allumer » part dès qu'il répond, s'il est encore en veille
  let turnOn = null;
  const TURN_ON_MS = 90000;
  // Choix d'un récepteur (adresse, démo, déconnexion) : la panne et les adresses déjà sondées étaient celles d'un autre
  const select = () => { lost = null; turnOn = null; upnpTried.clear(); return ++selection; };
  const info = (text) => emit('log', { dir: 'info', text });
  avr.on('linkInfo', info);
  // Même recherche pour la reconnexion et les demandes simultanées. Ne pas journaliser les adresses.
  // from : adresse où l'appli essaie déjà de se reconnecter. Une recherche automatique ne la sonde pas : beaucoup d'amplis
  // n'acceptent qu'un client, et la question de la recherche coupait la liaison à peine revenue.
  const sounded = new Map();
  function findReceivers(visible, from = null) {
    if (!search) {
      const start = Date.now();
      const job = { visible: false, signal: stopSignal() };
      search = job;
      job.result = Promise.resolve().then(() => discoverFn({
        avoid: (h) => !job.visible && !!from && h === from,
        stop: job.signal,
        onProgress: (p) => {
          // Annonce ECN montrée avant la fin de la recherche : son identité (ecnId, jamais sérialisée) est gardée dès
          // maintenant, sinon un choix fait aussitôt ne la mémorisait pas et l'ampli n'était plus retrouvé à une autre adresse
          if (p?.device?.source === 'ecn' && p.device.host) announcements.set(p.device.host, p.device);
          if (p?.device?.ecnId) macs.set(p.device.host, p.device.ecnId);
          if (job.visible) emit('progress', p);
        },
      })).then((r) => {
        const list = Array.isArray(r) ? r : r?.found || [];
        for (const d of list) if (d.ecnId) macs.set(d.host, d.ecnId);
        // Ampli interrogé par le balayage (une vraie connexion, contrairement aux annonces) : voir justAsked
        for (const d of list) if (d.source === 'verified' || d.source === 'silent') sounded.set(d.host, Date.now());
        announcements = new Map(list.filter((d) => d.source === 'ecn').map((d) => [d.host, d]));
        // Ampli eISCP ajouté par son adresse : son identifiant, dit par cette annonce, permettra de le retrouver si la box
        // lui en donne une autre
        const c = cfg(), mine = announcements.get(c.host);
        if (mine?.ecnId && !demo && avr.status === 'connected' && avr.host === c.host && isEiscp(c) && mine.port === c.port && !c.mac) store.saveConfig({ ...c, mac: mine.ecnId, model: c.model || mine.model });
        const count = (k, eiscp) => list.filter((d) => d.source === k && (eiscp == null || !!d.eiscp === eiscp)).length;
        // eISCP : vérifié par une trame réelle (eiscp), candidat muet au port 60128 (eiscpSilent), annonce ECN (ecn)
        info(`scan ms=${Date.now()-start} found=${list.length} ssdp=${count('ssdp')} ecn=${count('ecn')} verified=${count('verified')} silent=${count('silent')} eiscp=${count('verified', true)} eiscpSilent=${count('silent', true)} wifiLost=${!!r?.wifiLost}`);
        return r;
      }, (e) => { info(`scan ms=${Date.now()-start} failed`); throw e; }).finally(() => {
        search = null;
        if (job.visible) emit('discovering', false);
      });
    }
    const job = search;
    // Demandée par l'utilisateur après un arrêt pas encore fini : une recherche neuve suit
    if (visible && job.signal.stopped) return job.result.then(() => findReceivers(visible, from), () => findReceivers(visible, from));
    if (visible && !job.visible) { job.visible = true; emit('discovering', true); }
    return job.result;
  }
  // Ampli rejoint : la recherche encore en cours n'a plus d'objet (et sonder l'ampli peut couper sa seule liaison)
  avr.on('status', (d) => { if (d.status === 'connected' && !demo) search?.signal.stop(); });
  // Ampli qui ne donne pas sa MAC par « ?SVB » (VSX-921) : lue sur sa page de description réseau, une fois par adresse
  const upnpTried = new Set();
  // Lecture complète gardée sur le téléphone, une par ampli (la dernière) : au lancement suivant, même adresse et lecture
  // de moins d'un jour, l'appli ne relit que l'état courant. Au-delà d'un jour, tout est relu (réglages changés depuis le
  // menu de l'ampli, nouveau firmware…).
  // CACHE_V : à augmenter quand la lecture ou son interprétation change. Une lecture gardée par une autre version de
  // l'appli n'est pas reprise (celles de la 1.5.3 pouvaient avoir des trous, et ses valeurs de zone 2 étaient fausses ;
  // celles de la 1.5.4 donnaient 0 dB aux enceintes que l'ampli n'avait pas données ; celles de la 1.5.5 gardaient une
  // lecture partielle faite ampli en veille, reprise ensuite comme presque finie, et une lecture eISCP sans son port).
  const CACHE_MS = 24 * 3600e3, CACHE_V = 4;
  // L'état Solo se juge à chaque liaison : jamais gardé avec la lecture, ni repris d'une lecture gardée plus ancienne
  const SOLO_FIELDS = ['soloPending', 'soloBlocked', 'soloKey', 'soloRestoring'];
  const cacheCopy = (s) => { const o = JSON.parse(JSON.stringify(s)); for (const f of SOLO_FIELDS) delete o[f]; return o; };
  avr.cacheFor = (host, port, proto) => {
    const k = cfg().cache;
    if (demo || k?.v !== CACHE_V || k.host !== host || !(Date.now() - k.at < CACHE_MS)) return null;
    // Même ampli, même port et même protocole ; une lecture gardée sans port (version précédente) ne vaut qu'en classique,
    // et seulement si elle n'est pas celle d'un ampli eISCP
    const eiscpLink = isEiscp({ port, proto });
    if (port != null && (k.port != null ? k.port !== port || !!k.eiscp !== eiscpLink : eiscpLink || k.state?.protocol === 'eiscp')) return null;
    if (!k.state || typeof k.state !== 'object') return k;
    try { return { ...k, state: cacheCopy(k.state) }; } catch { return null; }
  };
  const cacheLink = () => ({ port: avr.port, eiscp: eiscp() });
  // Pendant la lecture complète, ce qui est déjà lu est gardé (toutes les 0,5 s, soit toutes les 4 ou 5 réponses, et
  // aussitôt quand l'appli passe en arrière-plan) avec ce qu'il reste à lire : si Android ferme l'appli, la lecture
  // reprend où elle en était au lancement suivant.
  let partialAt = 0, levelsAskedAt = 0;
  avr.on('sync', () => savePartial(false));
  function savePartial(force) {
    const rest = avr.readRest?.() || (avr.resumeQueue?.length ? avr.resumeQueue : null);
    if (!rest?.length || demo || !avr.host || cfg().host !== avr.host || (!force && Date.now() - partialAt < 500)) return;
    partialAt = Date.now();
    let state;
    try { state = cacheCopy(avr.state); } catch { return; }
    if (JSON.stringify(state).length > 200000) return;
    store.saveConfig({ ...cfg(), cache: { v: CACHE_V, host: avr.host, ...cacheLink(), model: avr.state.model || null, at: Date.now(), state, remaining: rest } });
  }
  avr.on('read', (s) => {
    // Sans modèle, la lecture n'est pas gardée : à la connexion suivante tout est relu, comme avant la 1.5.3
    if (demo || !avr.host || cfg().host !== avr.host || !s.model) return;
    let state;
    try { state = cacheCopy(s); } catch { return; }
    if (JSON.stringify(state).length > 200000) return;
    store.saveConfig({ ...cfg(), cache: { v: CACHE_V, host: avr.host, ...cacheLink(), model: s.model || null, at: Date.now(), state } });
  });
  // Après la lecture complète, la lecture gardée suit l'état de l'ampli : un réglage changé dans l'appli, ou annoncé par
  // l'ampli, y est reporté (une écriture toutes les 2 s au plus, et aussitôt quand l'appli passe en arrière-plan). Sans
  // cela l'appli relancée dans la journée réaffichait les valeurs de la lecture, pas celles réglées depuis. Ce qui
  // bouge tout seul (afficheur, volume, signal) ne provoque pas d'écriture : c'est relu à chaque connexion. L'âge de la
  // lecture gardée ne change pas : au bout d'un jour, tout est relu.
  const VOLATILE = ['display', 'volume', 'mute', 'audio', 'videoInfo', 'signalAudio', 'signalVideo', 'lm', ...SOLO_FIELDS];
  const settled = (s) => { const o = { ...s, video: { ...s.video } }; for (const k of VOLATILE) delete o[k]; delete o.video.VST; return JSON.stringify(o); };
  let keptSig = '', keepTimer = null;
  function keepRead() {
    const s = avr.state, k = cfg().cache;
    if (demo || !avr.readDone || avr.status !== 'connected' || !avr.host || cfg().host !== avr.host || !s.model) return;
    if (!k || k.v !== CACHE_V || k.host !== avr.host || k.remaining) return;   // pas de lecture complète gardée de cet ampli
    let sig, state;
    try { state = cacheCopy(s); sig = settled(state); } catch { return; }
    if (sig === keptSig || sig.length > 200000) return;
    keptSig = sig;
    // rev : la lecture gardée a changé sans changer d'âge (at) ; la copie native du téléphone suit (voir mobile/native/entry.js)
    store.saveConfig({ ...cfg(), cache: { ...k, model: s.model, state, rev: (k.rev || 0) + 1 } });
  }
  avr.on('state', () => {
    if (keepTimer || !avr.readDone) return;
    keepTimer = setTimeout(() => { keepTimer = null; keepRead(); }, 2000);
    keepTimer.unref?.();
  });
  const flushCache = () => { savePartial(true); clearTimeout(keepTimer); keepTimer = null; keepRead(); };
  avr.on('read', () => setTimeout(tryUpnp, 50));
  avr.on('sync', (p) => { if (p.remaining === 0) setTimeout(tryUpnp, 50); });
  function tryUpnp() {
    // Après la lecture seulement : « ?SVB » a eu sa chance
    // Une récupération Solo avec MAC vérifie déjà l'adresse sur cette liaison.
    if (soloKept()?.mac && !liveMac()) return;
    if (upnpMacFn && !demo && avr.status === 'connected' && !avr.refreshing && avr.state.model && !avr.state.mac && avr.host && !upnpTried.has(avr.host)) {
      const host = avr.host, sock = avr.sock, known = eiscp() ? null : macs.get(host);
      upnpTried.add(host);
      (known ? Promise.resolve(known) : upnpMacFn(host)).then((m) => { if (m && avr.sock === sock && avr.host === host && !avr.state.mac) { if (avr.live) avr.live.mac = m; avr.state.mac = m; avr.emit('state', avr.state); } }).catch(() => {});
    }
  }
  avr.on('state', () => {
    tryUpnp();
    // « eISCP » : nom par défaut du pont tant que la fiche NRI manque, pas un modèle (il remplaçait le vrai, mémorisé)
    const mac = hexMac(avr.live?.mac || (!avr.live ? avr.state.mac : null));
    const model = avr.state.model !== PLACEHOLDER_MODEL && avr.state.model || null, c = cfg();
    if (demo || avr.status !== 'connected' || c.host !== avr.host) return;
    const next = { ...c };
    if (mac.length === 12 && c.mac !== mac) next.mac = mac;
    if (model && c.model !== model) next.model = model;
    if (next.mac !== c.mac || next.model !== c.model) store.saveConfig(next);
  });
  avr.on('status', (d) => {
    if (d.status === 'connected') { lost = null; return; }
    // Allumage demandé : l'ampli démarre, tentatives rapprochées tant que l'attente dure
    if (d.status === 'disconnected' && turnOn && Date.now() < turnOn.until) avr.wokeAt = Date.now();
    // Coupure expliquée par une mise en veille confirmée (veille réseau désactivée) : l'ampli n'a pas changé d'adresse,
    // aucune recherche n'est lancée
    if (d.status !== 'disconnected' || !d.error || demo || !avr.wanted || !discoverFn || d.rebooting || d.standbyDrop) return;
    const c = cfg();
    if (!c.host || c.host !== avr.host) return;
    lost ||= { since: Date.now(), tries: 0, searched: false };
    lost.tries++;
    if (lost.searched || Date.now() - lost.since < relocateAfterMs) return;
    lost.searched = true;
    relocate(avr.host, c).catch(() => {});
  });
  async function relocate(from, saved) {
    const at = selection;
    const r = await findReceivers(false, from);
    if (at !== selection) return;
    const all = (Array.isArray(r) ? r : r?.found || []).filter((d) => d.host && d.host !== from && d.source !== 'silent');
    const mac = hexMac(saved.mac), eiscp = isEiscp(saved), portOf = (d) => d.port || saved.port || 8102;
    let pick = null;
    if (eiscp) {
      // Plusieurs amplis peuvent avoir le même modèle. Sans identifiant, laisser le choix à l'utilisateur.
      if (mac.length !== 12) return;
      const same = all.filter((d) => d.source === 'ecn' && d.ecnId === mac);
      pick = same.length === 1 ? same[0] : null;
    } else {
      // Les récepteurs eISCP ne comprennent pas « ?SVB » / « ?RGD » : écartés
      const list = all.filter((d) => !isEiscp(d));
      if (!list.length || !idFn) return;
      const ids = [];
      for (const d of list) {
        const id = (await idFn(d.host, portOf(d)).catch(() => null)) || {};
        if (id.model) ids.push({ d, id: { ...id, mac: id.mac || d.ecnId || null } });   // muet à « ?RGD » : pas un récepteur Pioneer
      }
      // MAC connue mais que l'ampli trouvé n'a pas redite : le seul du même modèle est le bon ; une MAC différente l'écarte
      const byMac = ids.filter((x) => hexMac(x.id.mac) === mac), mute = ids.filter((x) => !x.id.mac && !!saved.model && x.id.model === saved.model);
      const same = mac.length === 12 ? (byMac.length ? byMac : mute) : saved.model ? ids.filter((x) => x.id.model === saved.model) : ids;
      pick = same.length === 1 ? same[0].d : null;
    }
    // Revenu entre-temps, ou l'utilisateur a choisi un autre récepteur : on ne touche à rien
    if (at !== selection || !pick || avr.status === 'connected' || !avr.wanted || avr.host !== from) return;
    const port = eiscp ? pick.port || EISCP : portOf(pick), proto = eiscp ? 'eiscp' : cfg().proto;
    avr.connect(pick.host, port, proto, { justAsked: true });
    store.saveConfig({ ...cfg(), host: pick.host, port, proto });
    if (turnOn?.host === from) turnOn.host = pick.host;
    emit('relocated', { from, to: pick.host });
  }

  let lastSync = 0;
  avr.on('sync', (p) => { if (p.remaining === 0 || Date.now() - lastSync > 150) { lastSync = Date.now(); emit('sync', p); } });
  // Signal relu pendant que l'écran est affiché (/api/signal) : la question et sa réponse inchangée ne vont pas dans la
  // trace, qui ne garde que 1500 lignes et perdrait en une heure ce qu'un rapport doit montrer.
  let quietAt = 0, lastSignal = null;
  const quiet = () => Date.now() - quietAt < 3000;
  avr.on('line', (l) => {
    if (/^AST/.test(l)) { const same = l === lastSignal; lastSignal = l; if (same && quiet()) return; }
    emit('log', { dir: 'rx', text: l });
  });
  avr.on('line', (l) => {
    const m = turnOn && /^PWR(\d)/.exec(l);
    if (!m) return;
    const asked = turnOn;
    turnOn = null;
    if (m[1] === '0' || demo || avr.host !== asked.host || Date.now() > asked.until) return;
    try { avr.send(CMD.powerOn); } catch { /* liaison tombée */ }
  });
  avr.on('sent', (l) => { if (!(l === '?AST' && quiet())) emit('log', { dir: 'tx', text: l }); });
  avr.on('rejected', (r) => emit('rejected', r));
  avr.on('accepted', (r) => emit('accepted', r));
  avr.on('stepOnly', () => emit('log', { dir: 'info', text: 'Volume absolu refusé : passage au réglage pas à pas (VU/VD)' }));
  avr.on('limited', () => emit('log', { dir: 'info', text: "Ampli à commandes réduites, lecture limitée à ce qu'il sait dire" }));

  const configNow = () => ({ maxVolume: maxVolume(), zoneMaxVolume: zoneMax(), volumeScale: volumeScale(), zoneScale: zoneScale(), commandDelay: gap() });
  // Plafonds retenus par la liaison (capVolume) : ceux du réglage en vigueur, pour ce protocole
  const capAll = () => { avr.capVolume('volume', maxVolume()); for (const z of ['z2.volume', 'z3.volume', 'hdz.volume']) avr.capVolume(z, zoneMax()); };
  // Échelles et plafonds montrés par l'écran : ils changent aussi avec le protocole de la liaison (eISCP : échelles standard).
  // Les plafonds déjà retenus par la liaison (après un réglage) suivent alors : un plafond périmé ramenait la consigne
  // sous la limite affichée.
  let configSig = '';
  const configChanged = (fromSettings) => {
    const c = configNow(), sig = JSON.stringify(c), moved = sig !== configSig;
    configSig = sig;
    if (moved && !fromSettings && avr.caps) capAll();
    if (moved || fromSettings) emit('config', c);
  };
  avr.on('status', () => configChanged(false));

  const snapshot = () => ({
    // reading : lecture de l'ampli en cours, tant qu'il reste des questions à poser, comme le dit l'avancement (« sync »).
    // La vérification de fin qui suit la dernière n'annonce plus rien : dite « en cours », elle le restait pour de bon à l'écran.
    status: avr.status, host: avr.host, port: avr.port, reading: !!avr.refreshing && avr.lowQueue.length > 0, queries: QUERIES, fullQueries: FULL_QUERIES, demo: !!demo, demoProfile, demoProfiles: DEMO_LIST, state: avr.state,
    inputs: INPUTS, modes: LISTENING_MODES, modeRules: MODE_RULES, mediaSources: MEDIA_SOURCES, params: PARAMS, videoHelp: VIDEO_HELP, glossary: GLOSSARY, channels: CHANNELS, channelNames: CHANNEL_NAMES,
    inputChannels: INPUT_CHANNELS, eqBands: EQ_BANDS, eqRange: EQ_RANGE, maxVolume: maxVolume(), zoneMaxVolume: zoneMax(), volumeScale: volumeScale(), zoneScale: zoneScale(), commandDelay: gap(),
    presets: store.loadPresets(),
  });

  // Écrit un vecteur de niveaux de canaux selon la famille de commande de l'ampli (ILV d'un bloc, ou CLV canal par canal).
  // En mode CLV on ne renvoie que les canaux modifiés ; la référence est la dernière consigne envoyée (les échos de l'ampli
  // arrivent avec retard, les comparer à un état incomplet ferait sauter des canaux).
  let levelsTarget = null, levelsTargetAt = 0;
  // Une enceinte au niveau inconnu n'est jamais écrite (réponse perdue, enceinte que le modèle n'a pas). force : retour
  // d'un Solo, chaque niveau de la sauvegarde est réécrit.
  const sendLevelVector = (vals, { force = false } = {}) => {
    if (avr.state.levelsMode === 'CLV') {
      const cur = avr.state.levels || [];
      const base = levelsTarget && Date.now() - levelsTargetAt < 4000 ? levelsTarget : cur;
      vals.forEach((u, i) => {
        if (u == null || !CLV_CODES[CHANNELS[i]]) return;
        if (!force && (cur[i] == null || base[i] === u)) return;
        avr.send(CMD.clvSet(CHANNELS[i], clamp(u, 26, 74)));
      });
      levelsTarget = [...vals]; levelsTargetAt = Date.now();
    } else avr.send(CMD.levelsSet(vals));
  };

  // Enceintes que l'installation n'a pas : l'ampli les lit à 0 dB mais ne répond jamais à leur écriture, et chaque enceinte
  // essayée en Solo les réécrivait toutes (11 commandes, SC-LX58 et SC-LX88). Après deux consignes « au minimum » restées
  // sans effet pendant que d'autres enceintes suivaient, elles sont laissées de côté jusqu'à la fin de la liaison.
  // Jamais au retour du Solo : tous les niveaux gardés sont alors réécrits.
  const SOLO_MIN = 26, SOLO_ECHO_MS = 1500;
  let soloDeaf = null;
  function soloVector(index) {
    const cur = avr.state.levels || [], now = Date.now();
    if (soloDeaf?.live !== avr.live) soloDeaf = { live: avr.live, missed: {}, asked: [], at: 0 };
    const d = soloDeaf;
    if (d.asked.length && now - d.at >= SOLO_ECHO_MS) {
      const followed = d.asked.some((i) => cur[i] === SOLO_MIN);
      for (const i of d.asked) { if (cur[i] === SOLO_MIN) d.missed[i] = 0; else if (followed) d.missed[i] = (d.missed[i] || 0) + 1; }
      d.asked = [];
    }
    d.asked = d.asked.filter((i) => i !== index); d.missed[index] = 0;   // celle-ci monte : son silence ne dit rien
    const vals = soloBackup.map((v, i) => (v == null ? null : i === index ? Math.max(v, 50) : d.missed[i] >= 2 && avr.state.levelsMode === 'CLV' ? null : SOLO_MIN));
    vals.forEach((v, i) => { if (v === SOLO_MIN && i !== index && !d.asked.includes(i)) d.asked.push(i); });
    d.at = now;
    return vals;
  }

  const ok = (b = { ok: true }) => ({ status: 200, body: b });
  const fail = (status, error, extra) => ({ status, body: { error, ...extra } });
  const HOST_RE = /^[\w.\-:]+$/;
  // Adresse commencée mais pas finie (« 192.168.1 ») : le système la complète à sa façon et vise un autre appareil
  const partialIp = (h) => /^[\d.]+$/.test(h) && !/^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?!$)|$)){4}$/.test(h);
  const PARTIAL_IP = 'Adresse IP incomplète : quatre nombres séparés par des points, par exemple 192.168.1.20';
  const volumeError = () => fail(400, `Volume limité à ${maxVolume()} (réglage de sécurité)`);
  // Plafond des zones : même plafond en dB que la zone principale, jamais au-delà du maximum de l'échelle des zones.
  const zoneMax = () => {
    const vs = volumeScale(), zs = zoneScale(), db = (maxVolume() - vs.zero) * vs.step;
    return clamp(zs.zero + Math.floor(db / zs.step + 1e-9), 0, zs.max);
  };
  const zoneVolumeError = () => fail(400, `Volume de zone limité à ${zoneMax()} (réglage de sécurité)`);
  // Le pont doit aussi connaître les plafonds quand le volume affiché est inconnu.
  avr.volumeCeiling = (zone) => zone === '1' ? maxVolume() : zoneMax();
  const ZONE_VOL = /^(\d{2})(ZV|YV|HZV)$/;
  // Pas « + » (bouton, touches de volume du téléphone, terminal) : refusé une fois le plafond atteint, sinon on le
  // franchirait un pas après l'autre. Volume encore inconnu : un seul pas laissé passer jusqu'à ce qu'il soit connu.
  const STEP_UP = {
    // Taille du pas pas encore lue sur un écho : supposée de 1 dB (2 unités), le plus grand pas connu. Supposée de
    // 0,5 dB, le premier « + » d'un ampli à pas de 1 dB menait un cran au-dessus de la limite (121 → 123 pour 122).
    VU: { cur: () => avr.state.volume, max: maxVolume, err: volumeError, step: () => Math.max(avr.state.volumeStep || 1, avr.stepLearned ? 1 : 2), told: () => avr.state.volumeStep || 1 },
    ZU: { cur: () => avr.state.z2?.volume, max: zoneMax, err: zoneVolumeError },
    YU: { cur: () => avr.state.z3?.volume, max: zoneMax, err: zoneVolumeError },
    HZU: { cur: () => avr.state.hdz?.volume, max: zoneMax, err: zoneVolumeError },
  };
  // Un seul pas en attente à la fois : un bouton maintenu ou une touche de volume qui se répète plus vite que l'ampli
  // n'écrit remplissait la file, et le volume continuait de bouger après le relâchement, au-delà du plafond (+10 dB en
  // essai). Les pas « + » déjà écrits dont l'écho n'est pas arrivé comptent aussi pour le plafond. Un pas écarté pour
  // l'une de ces raisons n'est pas une erreur : { skipped: true }. Retourne la réponse à donner, ou null si le pas part.
  const STEP_CODES = new Set(['VU', 'VD', 'ZU', 'ZD', 'YU', 'YD', 'HZU', 'HZD']);
  const stepGate = (code) => {
    if (!STEP_CODES.has(code)) return null;
    const p = avr.pendingSteps(code);
    if (p.queued) return ok({ skipped: true });
    const u = STEP_UP[code];
    if (!u) return null;
    const cur = u.cur();
    if (!Number.isInteger(cur)) {
      // Consigne absolue en route (preset, molette), écho pas encore reçu ou tu par le pont : c'est d'elle que part le pas.
      // Ignorée, un « + » pressé juste après un preset réglé à la limite la dépassait d'un cran (−19 dB pour −20 dB).
      const target = avr.askedTarget(code);
      if (Number.isInteger(target) && target + (u.step ? u.step() : 1) > u.max()) { askVolume(code); return ok({ skipped: true, limit: true }); }
      // Une mesure brute existe parfois sans pas connu. Le pont sait décider sans afficher de valeur supposée.
      const zone = { VU: '1', ZU: '2', YU: '3' }[code];
      if (zone && avr.sock?.volumeLimit) {
        const limit = avr.sock.volumeLimit(zone);
        if (limit !== false) { askVolume(code); return ok({ skipped: true, limit: limit === true }); }
      }
      // Volume inconnu (« ?V » resté sans réponse) : un seul pas part à l'aveugle ; son écho fait connaître le volume, et
      // s'il dépasse la limite le pas est annulé (voir plus bas). Les « + » suivants sont écartés tant que le volume n'est
      // pas de nouveau connu, et il est redemandé : relancés toutes les 1,5 s, des échos perdus menaient de 91 à 97 pour
      // une limite de 91. « − » n'est jamais retenu. Le verrou ne tombe que sur une mesure (volume relu, écho même tu
      // par le pont eISCP, y compris en réponse à la question reposée) : levé au bout d'un délai, un ampli qui ne dit plus
      // son volume laissait partir un « + » à l'aveugle toutes les six secondes, au-delà du plafond.
      if (p.flying || blind[code]) { askVolume(code); return ok({ skipped: true }); }
      blind[code] = Date.now();
      return null;
    }
    const size = u.step ? u.step() : 1;
    // Limite dépassée seulement parce que le pas est supposé de 1 dB (taille pas encore lue) : l'écran, qui s'en tient à
    // la taille annoncée, laisse partir ce pas. Écarté sans erreur, la réponse dit la limite : à un cran de la limite,
    // chaque appui revenait en erreur (alerte et ligne au journal). Dépassée avec la taille annoncée : refus.
    if (cur + size > u.max()) return cur + (u.told ? u.told() : size) > u.max() ? u.err() : ok({ skipped: true, limit: true });
    // Volume demandé à l'instant (molette, preset) et pas encore confirmé : c'est de lui que part le pas, pas de
    // l'ancien volume encore affiché (molette amenée à la limite puis « + » : la limite était dépassée d'un pas)
    const v = Math.max(cur, avr.askedTarget(code) ?? cur);
    return v + size * (1 + p.flying) > u.max() ? ok({ skipped: true }) : null;
  };
  // Pas « + » partis volume inconnu : code → heure. Dès que le volume est connu, un pas qui a franchi la limite est
  // annulé par le pas inverse (un seul, jamais plus : un volume monté au bouton de l'ampli n'est pas ramené).
  const BLIND_MS = 1500, STEP_BACK = { VU: 'VD', ZU: 'ZD', YU: 'YD', HZU: 'HZD' };
  const blind = {};
  // « + » écarté volume inconnu : la question sur ce volume est reposée, une fois par BLIND_MS au plus
  const VOLUME_ASK = { VU: '?V', ZU: '?ZV', YU: '?YV', HZU: '?HZV' }, askedAt = {};
  const askVolume = (code) => {
    const q = VOLUME_ASK[code];
    if (!q || Date.now() - (askedAt[code] || 0) < BLIND_MS || avr.lowQueue.includes(q)) return;
    askedAt[code] = Date.now();
    try { avr.send(q, { low: true }); } catch { /* liaison tombée : rien à demander */ }
  };
  // Nouvelle liaison : un pas parti à l'aveugle, une question de volume ou une consigne de niveaux de la précédente ne
  // valent plus. Un « + » sans écho sur un ampli faisait partir « − » sur le suivant, trouvé au-dessus de la limite.
  avr.on('link', (l) => {
    for (const k of Object.keys(blind)) delete blind[k];
    for (const k of Object.keys(askedAt)) delete askedAt[k];
    levelsTarget = null;
    soloStarting = null;   // Solo pressé sur la liaison précédente, pendant son identification : abandonné
    // Retour au premier plan : une recherche de nouvelle adresse lancée avant (et abandonnée en arrière-plan) peut repartir
    if (l?.reason === 'reopen') lost = null;
  });
  // Ampli eISCP sans fiche : le pont tait le volume (échelle inconnue) mais signale chaque écho. Le pas parti à l'aveugle
  // est arrivé : un autre peut partir (jamais plus d'un sans écho), le pont le retient lui-même au plafond supposé.
  // Sans ce signal, « + » ne marchait qu'une fois par connexion sur ces amplis.
  const ECHO_UP = { volume: 'VU', 'z2.volume': 'ZU', 'z3.volume': 'YU' };
  avr.on('volumeEcho', (path) => { const code = ECHO_UP[path]; if (code) delete blind[code]; });
  // Pas parti à l'aveugle refusé à coup sûr (« occupé », commande partie seule) : il n'a rien changé, le suivant peut partir.
  // Sur un ampli qui ne répond pas à « ?V », « + » restait sinon refusé pour de bon.
  avr.on('rejected', (r) => { if (r.sure && blind[r.cmd]) delete blind[r.cmd]; });
  // Volume connu par la réponse à « ?V » alors que le pas parti à l'aveugle est encore en route, sous la limite : c'est son
  // écho qui dira s'il l'a franchie (121 relu, puis 123 : le pas restait au-dessus, rien ne l'annulait). Écho perdu, ou pris
  // par une question restée sans réponse : jugé de nouveau quand le pas n'est plus tenu pour en route, sur une mesure faite
  // après ce pas (le volume est redemandé ; celui d'avant le pas ne dit rien de lui). Déjà au-dessus : annulé.
  const BLIND_PATH = { VU: 'volume', ZU: 'z2.volume', YU: 'z3.volume', HZU: 'hdz.volume' };
  const blindRecheck = {};
  const recheckBlind = (code) => {
    if (blindRecheck[code]) return;
    blindRecheck[code] = setTimeout(() => { delete blindRecheck[code]; checkBlind(); }, BLIND_MS + 100);
    blindRecheck[code].unref?.();
  };
  const checkBlind = () => {
    for (const code of Object.keys(blind)) {
      const u = STEP_UP[code], v = u.cur();
      if (!Number.isInteger(v)) continue;
      if (v <= u.max()) {
        if (avr.pendingSteps(code).flying) { recheckBlind(code); continue; }
        // Mesure d'avant le pas : redemandée, le temps où l'annulation vaut encore (au-delà, elle ramènerait un volume
        // monté sur l'ampli)
        if ((avr.volumeAnsweredAt?.[BLIND_PATH[code]] || 0) < blind[code] && Date.now() - blind[code] < 4 * BLIND_MS) { askVolume(code); recheckBlind(code); continue; }
      }
      const at = blind[code]; delete blind[code];
      if (Date.now() - at < 4 * BLIND_MS && v > u.max()) { try { avr.send(STEP_BACK[code]); } catch { /* liaison tombée : rien à annuler */ } }
    }
  };
  avr.on('state', checkBlind);

  // Traite une requête de l'API. Retourne { status, body } ; ne lève jamais (sauf 'Non connecté' converti en 409).
  async function handle(method, pathname, b = {}) {
    const post = method === 'POST';
    try {
      if (method === 'GET' && pathname === '/api/state') return ok(snapshot());

      if (post && pathname === '/api/discover') {
        const r = await findReceivers(true);
        return ok(Array.isArray(r) ? { found: r } : { found: r?.found || [], ...(r?.wifiLost ? { wifiLost: true } : {}), ...(r?.stopped ? { stopped: true } : {}) });
      }
      if (post && pathname === '/api/discover/stop') { search?.signal.stop(); return ok(); }
      // Arrêt des tentatives de connexion : contrairement à « Changer de récepteur », l'ampli reste mémorisé
      if (post && pathname === '/api/stop') {
        select(); search?.signal.stop();
        if (!demo) avr.disconnect();
        return ok();
      }
      // Allumer l'ampli mémorisé alors que l'appli ne le joint pas : paquet « Wake-on-LAN » si sa MAC est connue, et
      // tentatives de connexion rapprochées ; « allumer » part dès qu'il répond (voir turnOn)
      if (post && pathname === '/api/wake') {
        if (demo || !avr.host || !avr.wanted) return fail(409, 'Non connecté', { offline: true });
        if (avr.status === 'connected') { avr.send(CMD.powerOn); return ok({ wol: false }); }
        const host = avr.host, c = cfg();
        const mac = [b.mac, c.host === host ? c.mac : null, macs.get(host)].map(hexMac).find((x) => x.length === 12);
        turnOn = { host, until: Date.now() + TURN_ON_MS };
        const wol = !!mac && !!wolFn && await Promise.resolve().then(() => wolFn(mac)).catch(() => false);
        info(`wake wol=${wol ? 'sent' : mac ? 'failed' : 'nomac'}`);
        if (avr.host === host && avr.wanted) avr.wake();
        return ok({ wol: !!wol });
      }
      if (post && pathname === '/api/demo') {
        const mine = select();
        const { on, profile } = b;
        if (on === false) { await stopDemo(); return ok(); }
        // Un autre profil pendant la démo : on remplace le récepteur simulé (changement de modèle à chaud)
        const want = DEMO_LIST[profile] ? profile : 'fy11';
        if (demo && demoProfile !== want) await stopDemo();
        if (selection !== mine) return ok({ superseded: true });
        if (!demo) {
          if (!startDemo) return fail(501, 'Mode démo indisponible');
          const started = await startDemo(want);
          // Autre choix fait pendant le démarrage (ampli choisi, autre démo) : c'est lui qui vaut, ce simulateur est fermé
          if (selection !== mine) { try { await started?.close?.(); } catch { /* déjà fermé */ } return ok({ superseded: true }); }
          demo = started; demoProfile = want;
          avr.gapMs = 10;   // récepteur simulé : pas besoin d'espacer les commandes, la lecture initiale est quasi immédiate
          avr.connect(demo.host, demo.port, demo.proto);
        }
        return ok();
      }
      if (post && pathname === '/api/connect') {
        const { host, port } = b;
        if (!host || !HOST_RE.test(host)) return fail(400, 'IP/hôte invalide');
        if (partialIp(host)) return fail(400, PARTIAL_IP);
        if (port != null && port !== '' && !(Number.isInteger(+port) && +port >= 1 && +port <= 65535)) return fail(400, 'Port invalide (1 à 65535)');
        const mine = select();
        let target = Number(port) || null, identified = null;
        if (!target) {
          emit('progress', { phase: 'identify', message: `Recherche du port de contrôle de ${host} (23, 8102, 60128)…` });
          const dev = await identifyFn(host);
          if (selection !== mine) return ok({ superseded: true });
          if (dev) { target = dev.port; identified = dev; }
          else {
            // Échec : le diagnostic (ports ouverts, fermés ou muets) est joint pour que l'écran explique quoi faire. Avant
            // de conclure, un port de contrôle ouvert et totalement muet est attendu : un récepteur en veille peut mettre
            // de longues secondes à répondre (18 s relevées sur un SC-LX58). S'il ne dit jamais rien, l'échec reste « muet ».
            const diag = diagnoseFn ? await diagnoseFn(host) : null;
            if (selection !== mine) return ok({ superseded: true });
            if (diag?.verdict === 'name') return fail(502, 'Ce nom est introuvable sur le réseau.', { diag });
            // eISCP : seulement après une trame eISCP réelle ; un port 60128 ouvert et muet n'est qu'un candidat
            let found = diag?.verdict === 'ok' || (diag?.verdict === 'eiscp' && diag.eiscpVerified) ? diag.port : null;
            // Port eISCP vérifié par le diagnostic (60129… annoncé ou mémorisé) : il garde son protocole
            if (found && diag.verdict === 'eiscp') identified = { eiscp: true };
            // Un port muet par protocole : le classique d'abord, puis l'eISCP (récepteurs récents, 60128 ou port annoncé)
            const mute = !found && wakeFn ? (diag?.ports || []).filter((p) => p.state === 'open' && p.silent) : [];
            for (const quiet of [mute.find((p) => !isEiscp(p)), mute.find((p) => isEiscp(p))].filter(Boolean)) {
              emit('progress', { phase: 'identify', message: 'Le récepteur tarde à répondre : il sort peut-être de veille…' });
              const awake = await wakeFn(host, quiet.port);
              if (selection !== mine) return ok({ superseded: true });
              if (awake) { found = quiet.port; if (isEiscp(quiet)) identified = { eiscp: true }; break; }
            }
            if (!found) return fail(502, `${host} ne répond pas comme un récepteur (ports ${(diag?.ports?.length ? diag.ports.map((p) => p.port) : [23, 8102, EISCP]).join(', ')} testés)`, diag ? { diag } : undefined);
            target = found;
          }
        }
        // Port 60128 = Pioneer récent (eISCP) : traduit par lib/eiscp.js. Annonce ECN sur un autre port (60129…) : l'écran
        // envoie proto 'eiscp' ; sans lui (nouvelle tentative, récepteur récent), le protocole mémorisé pour ce même
        // récepteur et ce même port est repris.
        const was = cfg();
        const announced = announcements.get(host);
        const match = announced?.port === target ? announced : null;
        const proto = match || isEiscp(identified) || target === EISCP || b.proto === 'eiscp' || (was.host === host && was.port === target && was.proto === 'eiscp') ? 'eiscp' : null;
        await stopDemo();
        if (selection !== mine) return ok({ superseded: true });
        // Port tout juste cherché, ou ampli que la recherche interroge encore ou vient d'interroger : il n'a peut-être pas
        // encore rendu la place
        avr.connect(host, target, proto, { justAsked: !Number(port) || !!search || Date.now() - (sounded.get(host) || 0) < 5000 });
        // Autre adresse saisie : la MAC et le modèle mémorisés sont peut-être ceux d'un autre récepteur
        const prev = cfg(), other = prev.host !== host || isEiscp(prev) !== !!proto;
        store.saveConfig({ ...prev, host, port: target, proto, mac: match?.ecnId || (other ? (proto ? undefined : macs.get(host)) : prev.mac), model: match?.model || (other ? undefined : prev.model) });
        return ok();
      }
      // Diagnostic de connexion : lecture seule (ouverture de ports et question "?P"), ne change rien sur l'ampli
      if (post && pathname === '/api/diagnose') {
        const host = b.host || avr.host;
        if (!host || !HOST_RE.test(host)) return fail(400, 'IP/hôte invalide');
        if (!diagnoseFn) return fail(501, 'Diagnostic indisponible');
        if (avr.status === 'connected' && avr.host === host) return ok({ host, verdict: 'connected', port: avr.port, ports: [] });
        return ok(await diagnoseFn(host));
      }
      if (post && pathname === '/api/disconnect') {
        select();
        await stopDemo();
        avr.disconnect();
        const c = { ...cfg() }; delete c.host; delete c.port;
        store.saveConfig(c);
        return ok();
      }

      if (post && pathname === '/api/send') {
        // Espaces retirées avant les contrôles : « 151VL » suivi d'une espace passait à côté de la limite de volume
        const cmd = typeof b.cmd === 'string' ? b.cmd.trim() : b.cmd;
        if (typeof cmd !== 'string' || !/^[\x20-\x7e]{1,60}$/.test(cmd)) return fail(400, 'Commande invalide');
        const vm = /^(\d{3})VL$/.exec(cmd);
        if (vm && +vm[1] > maxVolume()) return volumeError();
        const zm = ZONE_VOL.exec(cmd);
        if (zm && +zm[1] > zoneMax()) return zoneVolumeError();
        const gated = stepGate(cmd);
        if (gated) return gated;
        avr.send(cmd);
        return ok();
      }
      // Diagnostic complet : relit tout l'état (questions ?XXX uniquement, aucun réglage modifié)
      // Vérification de compatibilité partielle : questions seulement (« ?XXX »), jamais une commande qui agit sur l'ampli
      if (post && pathname === '/api/probe') {
        if (avr.status !== 'connected') return fail(409, 'Non connecté', { offline: true });
        const qs = b.queries;
        if (!Array.isArray(qs) || !qs.length || qs.length > 400 || !qs.every((q) => typeof q === 'string' && /^\?[A-Z0-9_]{1,16}$/.test(q))) return fail(400, 'Questions invalides');
        const list = [...new Set(qs)];
        // « ?E_XXX » : question eISCP brute (traduite en « XXXQSTN » par lib/eiscp.js). Jamais envoyée à un ampli qui ne
        // parle pas eISCP : dite non prise en charge.
        const unsupported = avr.state.protocol === 'eiscp' ? [] : list.filter((q) => q.startsWith('?E_'));
        for (const q of list) if (!unsupported.includes(q) && !avr.lowQueue.includes(q)) avr.send(q, { low: true });
        const limit = Date.now() + list.length * (gap() + 1500) + 5000;
        const complete = await new Promise((resolve) => {
          const tick = () => {
            if (avr.status !== 'connected') return resolve(false);
            if ((!avr.lowQueue.length && !avr.timer) || Date.now() > limit) return resolve(true);
            setTimeout(tick, 30);
          };
          tick();
        });
        return ok({ sent: list.length - unsupported.length, complete, ...(unsupported.length ? { unsupported } : {}) });
      }
      // Retour au premier plan, réseau revenu : nouvelle tentative tout de suite, sans rien oublier de ce qui a été lu
      if (post && pathname === '/api/reconnect') return ok({ retried: !demo && avr.retryNow() });
      if (post && pathname === '/api/refresh') {
        if (avr.status !== 'connected') return fail(409, 'Non connecté', { offline: true });
        avr.refresh({ full: true });
        return ok();
      }
      // Rapport de diagnostic : accès réseau annexes de l'ampli (ports, page d'état HTTP), en lecture seule. Rien en démo.
      if (post && pathname === '/api/netprobe') {
        if (avr.status !== 'connected' || !avr.host) return fail(409, 'Non connecté', { offline: true });
        if (demo || !netProbeFn) return ok({ skipped: true });
        return ok(await netProbeFn(avr.host));
      }
      if (post && pathname === '/api/cmd') {
        const { name, arg } = b;
        const c = typeof name === 'string' && Object.prototype.hasOwnProperty.call(CMD, name) ? CMD[name] : undefined;
        if (c === undefined) return fail(400, `Commande inconnue : ${name}`);
        if (name === 'volumeSet' && !(Number(arg) <= maxVolume())) return volumeError();
        if (name === 'muteOn') applySeq++;   // sourdine demandée : le preset qui attendait pour rendre le son ne le rend plus
        if (['z2VolSet', 'z3VolSet', 'hdzVolSet'].includes(name) && !(Number.isInteger(Number(arg)) && Number(arg) >= 0 && Number(arg) <= zoneMax())) return zoneVolumeError();
        if (['z2BassSet', 'z2TrebleSet'].includes(name)) {
          const lim = avr.state.z2?.toneScale === 'old' ? 6 : 10;
          if (!(Number.isInteger(Number(arg)) && Math.abs(Number(arg)) <= lim)) return fail(400, 'Valeur invalide');
          const cmd = c(Number(arg), avr.state.z2?.toneScale);
          avr.send(cmd); avr.send(cmd.endsWith('ZGB') ? '?ZGB' : '?ZGC');
          return ok();
        }
        const gated = typeof c === 'string' && stepGate(c);
        if (gated) return gated;
        if (name === 'inputLevelSet' && !(Array.isArray(arg) && /^\d{2}$/.test(arg[0]) && Number.isInteger(arg[1]))) return fail(400, 'Niveau d\'entrée invalide');
        // L'argument est recopié dans la commande : un retour chariot y glisserait une seconde commande, hors de tout contrôle
        const out = typeof c === 'function' ? c(arg) : c;
        if (typeof out !== 'string' || !/^[\x20-\x7e]{1,60}$/.test(out)) return fail(400, 'Commande invalide');
        avr.send(out);
        return ok();
      }
      if (post && pathname === '/api/set') {
        // Paramètre simple (PQ, IS, VSB, VHT, ATA, MC, SPK) ou réglage système SSC "ccvvvv".
        const { code, value, confirm } = b;
        if (PARAMS[code]?.readOnly) return fail(400, `${PARAMS[code].label} : lecture seule`);
        if (PARAMS[code]?.risky && confirm !== true) return fail(409, `${PARAMS[code].label} : confirmation requise (réglage d'installation)`);
        if (code === 'SSC') {
          if (!/^\d{6}$/.test(String(value))) return fail(400, 'Valeur SSC invalide');
          avr.send(`${value}SSC`); avr.send(`?SSC${String(value).slice(0, 4)}`);
        } else if (PARAMS[code]) {
          if (!/^\d{1,3}$/.test(String(value))) return fail(400, 'Valeur invalide');
          const wide = PARAMS[code].wide && avr.state.wide?.[code];
          if (wide && !PARAMS[code].wide[+value]) return fail(400, 'Valeur invalide');
          // Seule la dernière consigne d'un réglage attend dans la file, avec sa relecture : un curseur déplacé plus vite
          // que l'ampli n'écrit ne rejoue pas tout son trajet (et la valeur relue est bien celle de la dernière consigne).
          avr.dropQueued((c) => c === `?${code}` || (c.endsWith(code) && /^\d+$/.test(c.slice(0, -code.length))));
          avr.send(wide ? `${PARAMS[code].wide[+value]}${code}` : `${String(value).padStart(PARAMS[code].width, '0')}${code}`);
          if (!PARAMS[code].writeOnly) avr.send(`?${code}`);
        } else if (/^VT[B-T]$/.test(code)) {
          if (!/^\d{1,2}$/.test(String(value))) return fail(400, 'Valeur invalide');
          avr.send(`${value}${code}`); avr.send(`?${code}`);
        } else return fail(400, `Paramètre inconnu : ${code}`);
        return ok();
      }
      // Niveaux pas encore lus : lus tout de suite, avant le reste de la lecture
      if (post && pathname === '/api/levels/read') {
        // Une demande toutes les 5 s au plus : des appuis répétés ne reposent pas 19 questions à chaque fois
        if (!avr.state.levels && avr.status === 'connected' && !avr.state.limited && Date.now() - levelsAskedAt > 5000) {
          levelsAskedAt = Date.now();
          for (const q of ['?ILV', ...Object.values(CLV_CODES).map((c) => `?${c}CLV`)]) avr.send(q);
        }
        return ok({ known: !!avr.state.levels });
      }
      // Signal et enceintes servies : la plupart des amplis ne disent pas d'eux-mêmes qu'une chaîne passe de la stéréo au
      // 5.1 (3 modèles sur 31 dans les rapports). Demandé par l'écran affiché, seulement à un ampli allumé qui sait
      // répondre et qui n'a rien d'autre à faire.
      if (post && pathname === '/api/signal') {
        const s = avr.state, asked = avr.status === 'connected' && s.power === true && !!s.audio && !s.limited && !avr.refreshing && !avr.queue.length && !avr.lowQueue.length;
        if (asked) { quietAt = Date.now(); avr.syncTotal = 0; avr.send('?AST', { low: true }); }
        return ok({ asked });
      }
      if (post && (pathname === '/api/levels' || pathname === '/api/eq')) {
        const { values } = b;
        const isLevels = pathname === '/api/levels';
        // Jamais d'écriture sur des valeurs inconnues : un bloc par défaut écraserait les vrais niveaux (ou l'égaliseur)
        if (isLevels && soloBackup) return fail(409, 'Une sauvegarde Solo est en attente');   // la fin du Solo écraserait ces niveaux
        const cur = isLevels ? avr.state.levels : avr.state.eq;
        if (!cur) return fail(409, isLevels ? 'Les niveaux des enceintes sont encore en cours de lecture : réessaie dans un instant' : 'Égaliseur pas encore lu : réessaie dans un instant');
        const n = cur.length;
        // Niveau inconnu (null) : accepté seulement là où il l'est aussi sur l'ampli, l'interface renvoie la liste reçue
        if (!Array.isArray(values) || values.length !== n || values.some((v, i) => !(Number.isFinite(v) || (isLevels && v == null && cur[i] == null)))) return fail(400, `${n} valeurs attendues`);
        const v = isLevels ? levelVector(values, avr.state.levels) : eqVector(values, avr.state.eq);
        if (isLevels) sendLevelVector(v); else avr.send(CMD.eqSet(v));
        return ok();
      }
      if (post && pathname === '/api/solo') {
        // Met un canal en avant (les autres au minimum) ; { restore: true } rétablit les niveaux d'origine.
        const { index, restore } = b;
        if (soloRestoring) return fail(409, 'Restauration en cours');
        // Sauvegarde en attente : récupérée (même ampli, identité non confirmée) ou oubliée sans rien envoyer, toujours
        // sur confirmation de l'interface pour la sauvegarde et la liaison qu'elle montrait (key), jugées à nouveau ici.
        if (b.recover === true || b.discard === true) {
          soloCheck();
          const s = avr.state;
          if (typeof b.key !== 'string' || !s.soloKey || b.key !== s.soloKey) {
            avr.emit('state', s);
            return fail(409, 'La sauvegarde Solo a changé. Vérifie de nouveau.');
          }
          if (b.recover === true) {
            const v = soloVerdict();
            if (!s.soloPending || !v?.levels || v.automatic) return fail(409, 'Restauration indisponible');
            restoreSolo(v.levels);
          } else keepSolo(null);
          soloCheck();
          avr.emit('state', s);
          return ok();
        }
        if (restore) {
          soloStarting = null;   // Solo relâché pendant l'identification : il ne démarre pas
          if (soloBackup) { const b = soloBackup; soloBackup = null; restoreSolo(b); }
          return ok();
        }
        if (!avr.state.levels || !Number.isInteger(index) || index < 0 || index >= avr.state.levels.length || avr.state.levels[index] == null) return fail(400, 'Canal invalide ou niveaux inconnus');
        if (!soloBackup && !demo && soloKept()) return fail(409, 'Une sauvegarde Solo est en attente');
        if (!soloBackup && !demo) {
          // L'identité de l'ampli accompagne la sauvegarde : demandée tout de suite si cette liaison ne l'a pas encore dite.
          // Liaison changée ou tombée pendant l'attente (autre ampli choisi) : le Solo ne démarre pas, rien n'est gardé.
          const mine = soloStarting = {}, live = avr.live;
          await soloIdentify(() => soloStarting !== mine);
          if (soloStarting !== mine || avr.live !== live || avr.status !== 'connected') return ok({ cancelled: true });
          soloStarting = null;
          if (soloBackup || soloKept() || !avr.state.levels || avr.state.levels[index] == null) return fail(409, 'Une sauvegarde Solo est en attente');
        }
        if (!soloBackup) { soloBackup = [...avr.state.levels]; if (!demo && avr.host) keepSolo(soloBackup); }
        sendLevelVector(soloVector(index));
        return ok();
      }

      if (method === 'GET' && pathname === '/api/presets') return ok(store.loadPresets());
      if (post && pathname === '/api/presets') {
        const { name, fields, data, id } = b;
        if (typeof name !== 'string' || !name.trim() || name.length > 40) return fail(400, 'Nom invalide');
        const list = store.loadPresets();
        // Données fournies (ambiance prête à l'emploi copiée dans les presets) : seulement des champs connus, au bon format
        const given = data ? presetsCore.sanitizeData(data) : null;
        if (data && (!given || !Object.keys(given).length)) return fail(400, 'Preset invalide');
        const d = given || presetsCore.captureFromState({ ...avr.state, levels: trueLevels() }, Array.isArray(fields) ? fields : presetsCore.FIELDS);
        const existing = id && list.find((p) => p.id === id);
        // Une ancienne valeur conservée par keepSaved ne devient jamais une nouvelle mesure.
        const hasMain = d.volume != null, hasZone = d.z2?.volume != null;
        const requested = (f) => !given && (!Array.isArray(fields) || fields.includes(f));
        // Recapture : un réglage demandé que l'ampli ne dit pas à cet instant (station de radio hors de l'entrée radio,
        // zone sans réponse) garde la valeur que le preset contenait, au lieu de disparaître.
        // De même à l'intérieur d'un réglage (keepSaved) : volume d'une zone pas encore relu, niveau d'une enceinte inconnu.
        if (existing && !given && Array.isArray(fields)) for (const f of presetsCore.FIELDS) if (fields.includes(f) && Object.prototype.hasOwnProperty.call(existing.data || {}, f)) d[f] = f in d ? presetsCore.keepSaved(d[f], existing.data[f]) : existing.data[f];
        // Volume gardé d'une capture où il avait été mesuré : toujours valable, ce n'est pas un volume manquant (il était
        // gardé, mais le preset devenait « volume à mesurer » et l'ignorait ensuite)
        const keptMain = !hasMain && d.volume != null && existing?.verifiedVolumes?.main === true;
        const keptZone = !hasZone && d.z2?.volume != null && existing?.verifiedVolumes?.z2 === true;
        const volumeSkipped = eiscp() && ((requested('volume') && !hasMain && !keptMain) ||
          (requested('z2') && !hasZone && !keptZone && (d.z2?.power || existing?.data?.z2?.volume != null)));
        // Volume toujours à mesurer : recapturé sans lui (case indisponible tant qu'il est inconnu), le preset le reste,
        // sinon sa sortie de sourdine repartait sans volume
        const stillPending = !!existing?.pendingVolume && eiscp() && avr.state.volume == null && !hasMain && !keptMain;
        const entry = existing || { id: presetsCore.newId() };
        entry.name = name.trim();
        if (!existing || data || fields) {
          entry.data = d;
          // Les volumes explicitement fournis sont déjà des consignes, pas des lectures converties.
          const known = entry.verifiedVolumes || {};
          if (eiscp() || entry.verifiedVolumes) entry.verifiedVolumes = {
            main: hasMain || (d.volume != null && known.main === true),
            z2: hasZone || (d.z2?.volume != null && known.z2 === true),
          };
          if ((volumeSkipped && requested('volume') && !hasMain && !keptMain) || stillPending) entry.pendingVolume = true;
          else delete entry.pendingVolume;
        }
        if (!existing) list.push(entry);
        store.savePresets(list);
        emit('presets', list);
        return ok({ presets: list, ...(volumeSkipped && (!existing || fields) ? { volumeSkipped: true } : {}) });
      }
      if (post && pathname === '/api/presets/import') {
        // Restauration d'une sauvegarde : un preset de même nom est remplacé, les autres sont ajoutés.
        const { presets: incoming } = b;
        if (!Array.isArray(incoming) || incoming.length > 200) return fail(400, 'Liste de presets invalide');
        const valid = incoming.filter((p) => p && typeof p.name === 'string' && p.name.trim() && p.name.length <= 40 && p.data && typeof p.data === 'object' && !Array.isArray(p.data) && presetsCore.sanitizeData(p.data));
        if (valid.length !== incoming.length) return fail(400, 'Sauvegarde invalide : preset mal formé');
        const list = store.loadPresets();
        for (const p of valid) {
          const name = p.name.trim(), i = list.findIndex((x) => x.name === name);
          // Provenance du volume gardée (sauvegarde de format 2) ; sans elle, un volume eISCP reste « non mesuré »
          const v = p.verifiedVolumes, flags = {
            ...(v && typeof v === 'object' && !Array.isArray(v) ? { verifiedVolumes: { main: v.main === true, z2: v.z2 === true } } : {}),
            ...(p.pendingVolume === true ? { pendingVolume: true } : {}),
          };
          const entry = { id: i >= 0 ? list[i].id : presetsCore.newId(), name, data: presetsCore.sanitizeData(p.data), ...flags };
          if (i >= 0) list[i] = entry; else list.push(entry);
        }
        store.savePresets(list); emit('presets', list);
        return ok({ presets: list, imported: valid.length });
      }
      if (method === 'DELETE' && pathname.startsWith('/api/presets/')) {
        const id = decodeURIComponent(pathname.split('/').pop());
        const list = store.loadPresets().filter((p) => p.id !== id);
        store.savePresets(list); emit('presets', list);
        return ok({ presets: list });
      }
      if (post && /^\/api\/presets\/[^/]+\/apply$/.test(pathname)) {
        const id = decodeURIComponent(pathname.split('/')[3]);
        const p = store.loadPresets().find((x) => x.id === id);
        if (!p) return fail(404, 'Preset introuvable');
        // Sur eISCP, les anciennes captures et les imports ont pu être convertis à la mauvaise échelle.
        // On préserve la sauvegarde, mais on omet le volume et toute sortie de sourdine qui en dépend.
        const data = { ...p.data };
        if (data.levels && soloBackup) return fail(409, 'Une sauvegarde Solo est en attente');
        const skipMain = eiscp() && (p.pendingVolume || (data.volume != null && p.verifiedVolumes?.main !== true));
        const skipZone = eiscp() && data.z2?.volume != null && p.verifiedVolumes?.z2 !== true;
        if (skipMain) {
          delete data.volume;
          if (data.mute === false) delete data.mute;
        }
        if (skipZone) data.z2 = { ...data.z2, volume: null };
        const cmds = presetsCore.buildCommands(data, { maxVolume: maxVolume(), zoneMaxVolume: zoneMax(), levelsMode: avr.state.levelsMode || 'ILV', currentLevels: avr.state.levels, currentEq: avr.state.eq, wide: avr.state.wide });
        // Niveaux d'enceintes du preset laissés de côté (un niveau inconnu du preset et de l'ampli) : la réponse le dit
        const skipped = presetsCore.levelsSkipped(p.data, { levelsMode: avr.state.levelsMode || 'ILV', currentLevels: avr.state.levels }) ? { levelsSkipped: true } : {};
        // Preset qui règle le volume et retire la sourdine, ampli en sourdine (ou sourdine inconnue) : « MF » ne part
        // qu'une fois le volume du preset en place. Il suivait la consigne de volume dans la file ; sur un ampli qui ne
        // connaît que « + / − », le volume descend pas à pas pendant plusieurs secondes et le son revenait au volume
        // d'avant (de 91 vers 79 : rétabli à 89). Volume resté au-dessus : la sourdine est gardée, la réponse le dit.
        if (skipMain || skipZone) skipped.volumeSkipped = true;
        const target = data.volume === undefined ? null : clamp(data.volume, 0, maxVolume());
        const late = target !== null && cmds[cmds.length - 1] === CMD.muteOff && avr.state.mute !== false;
        // Un preset qui ne dit rien du volume ni du son n'annule pas l'attente du précédent (l'ampli restait en sourdine)
        const mine = target !== null || typeof data.mute === 'boolean' ? ++applySeq : applySeq;
        const first = late ? cmds.slice(0, -1) : cmds;
        for (const c of first) avr.send(c);
        avr.send('?FL');
        let muteKept = false;
        if (late) {
          const where = await volumeSettled(target);
          if (where === 'cut') return ok({ ok: true, sent: first, complete: false, ...skipped });
          // Un autre preset appliqué pendant l'attente : la sourdine est la sienne (le premier la retirait dès que le
          // volume, en descendant vers celui du second, passait par le sien)
          if (applySeq !== mine) return ok({ ok: true, sent: first, complete: true, replaced: true });
          // Le son ne revient que si l'ampli dit son volume au niveau du preset ou dessous. Volume jamais annoncé : la
          // sourdine était retirée quand même, à un volume que personne ne connaissait.
          if (where === 'down') avr.send(CMD.muteOff); else muteKept = where;
        }
        const sent = muteKept ? first : cmds;
        // Réponse une fois la file écrite : une coupure en route se dit (préréglage appliqué en partie)
        return ok({ ok: true, sent, complete: await written(sent.length), ...skipped, ...(muteKept ? { muteKept: true, ...(muteKept === 'unknown' ? { volumeUnknown: true } : {}) } : {}) });
      }
      if (post && pathname === '/api/key') {
        const { name } = b;
        if (typeof name !== 'string' || !name.startsWith('key') || typeof CMD[name] !== 'string') return fail(400, `Touche inconnue : ${name}`);
        avr.send(CMD[name]);
        return ok();
      }
      if (post && pathname === '/api/media') {
        // Lecture sur la source réseau / iPod-USB / Bluetooth en cours : la famille de commande dépend de la source.
        const c = mediaCommand(avr.state.input, b.action, avr.state.limited);
        if (!c) return fail(400, 'Pas de commande de lecture pour cette source');
        avr.send(c);
        return ok();
      }
      if (post && pathname === '/api/rename') {
        const { id, name, reset } = b;
        if (!/^\d{2}$/.test(String(id))) return fail(400, "Identifiant d'entrée invalide");
        if (reset) avr.send(CMD.inputRenameReset(id));
        else {
          if (typeof name !== 'string' || !/^[\x20-\x7e]{1,14}$/.test(name)) return fail(400, 'Nom invalide (1 à 14 caractères ASCII)');
          avr.send(CMD.inputRename(id, name));
        }
        avr.send(`?RGB${id}`);
        return ok();
      }
      if (post && pathname === '/api/tune') {
        // Saisie directe d'une fréquence : bande, touche d'accès direct, puis les chiffres (essai : dépend du modèle).
        const { freq, band } = b;
        const f = Number(freq);
        if (!(f > 0) || !['FM', 'AM'].includes(band)) return fail(400, 'Fréquence ou bande invalide');
        if (band === 'FM' && !(f >= 76 && f <= 108)) return fail(400, 'FM : 76 à 108 MHz');
        if (band === 'AM' && !(f >= 500 && f <= 1710)) return fail(400, 'AM : 500 à 1710 kHz');
        // Pas AM connu (?SUQ) : 9 kHz (531, 540…) ou 10 kHz (530, 540…)
        const step = avr.state.tuner.amStep;
        if (band === 'AM' && step && (Math.round(f) - (step === 9 ? 531 : 530)) % step !== 0) return fail(400, `AM : la fréquence doit suivre le pas de ${step} kHz`);
        avr.send(band === 'FM' ? CMD.tunerBandFm : CMD.tunerBandAm);
        avr.send(CMD.tunerDirect);
        for (const d of String(band === 'FM' ? Math.round(f * 100) : Math.round(f))) avr.send(CMD.tunerDigit(d));
        avr.send('?FR');
        return ok();
      }
      if (post && pathname === '/api/config') {
        const next = {};
        if (b.maxVolume !== undefined) {
          if (!Number.isInteger(b.maxVolume) || b.maxVolume < 0 || b.maxVolume > 185) return fail(400, 'maxVolume doit être entre 0 et 185');
          next.maxVolume = b.maxVolume;
        }
        if (b.commandDelay !== undefined) {
          if (!Number.isInteger(b.commandDelay) || b.commandDelay < 30 || b.commandDelay > 500) return fail(400, 'commandDelay doit être entre 30 et 500 ms');
          next.commandDelay = b.commandDelay; if (!demo) avr.gapMs = b.commandDelay;
        }
        if (b.volumeScale !== undefined) {
          const v = b.volumeScale || {};
          if (![v.max, v.zero].every((x) => Number.isInteger(x) && x >= 1 && x <= 999) || !(v.step > 0 && v.step <= 5)) return fail(400, "Échelle de volume invalide (max, zéro, pas)");
          next.volumeScale = { max: v.max, zero: v.zero, step: v.step };
        }
        if (b.zoneScale !== undefined) {
          // Volume de zone écrit sur 2 chiffres : 99 au plus
          const v = b.zoneScale || {};
          if (!(Number.isInteger(v.max) && v.max >= 1 && v.max <= 99 && Number.isInteger(v.zero) && v.zero >= 0 && v.zero <= 99) || !(v.step > 0 && v.step <= 5)) return fail(400, 'Échelle de volume de zone invalide (max, zéro, pas)');
          next.zoneScale = { max: v.max, zero: v.zero, step: v.step };
        }
        if (!Object.keys(next).length) return fail(400, 'Aucun réglage à enregistrer');
        store.saveConfig({ ...cfg(), ...next });
        // Limite abaissée pendant qu'un volume est en route : il s'arrête à la nouvelle limite
        if (next.maxVolume !== undefined || next.volumeScale || next.zoneScale) capAll();
        configChanged(true);
        return ok();
      }
      return fail(404, 'Not found');
    } catch (e) {
      return e.message === 'Non connecté' ? fail(409, e.message, { offline: true }) : fail(500, e.message);
    }
  }

  // Réglages remplacés par l'hôte (copie native d'Android reprise au lancement) : l'écran les suit
  const settingsRestored = () => { if (!demo) avr.gapMs = gap(); capAll(); configChanged(true); emit('presets', store.loadPresets()); };

  return { handle, snapshot, subscribe, emit, stopDemo, isDemo: () => !!demo, flushCache, settingsRestored };
}

module.exports = { createEngine };
