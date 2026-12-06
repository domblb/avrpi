'use strict';
const { EventEmitter } = require('node:events');
const { QUERIES, INPUT_NAME_QUERIES, TUNER_NAME_QUERY, SSC_ITEMS, newState, parseLine, applyEvent } = require('./protocol');


// Socket TCP par défaut (Node). L'application Android injecte un socket natif de même interface :
// setEncoding, setTimeout, write, destroy et les événements connect / data / timeout / error / close.
const { EiscpBridge, EISCP_PORT } = require('./eiscp');
const nodeSocket =(host, port) => require('node:net').createConnection({ host, port });

// Commandes qu'on peut renvoyer sans effet de bord (consigne de valeur "nnnXX", marche/arrêt, sourdine) ;
// pas les bascules ni les pas (VU, VD, MZ, 9xxx = « suivant »…).
const idempotent = (cmd) => (/^\d+[A-Z]+$/.test(cmd) && !/^9+[A-Z]/.test(cmd)) || /^[A-Z_]{3}\d{2}CLV$/.test(cmd) || /^(PO|PF|MO|MF|APO|APF|BPO|BPF|ZEO|ZEF|Z2MO|Z2MF|Z3MO|Z3MF|HZMO|HZMF)$/.test(cmd);
// Sans aucune réponse dans ce délai, une consigne est considérée comme perdue (ampli occupé à afficher un autre
// réglage : constaté sur un VSX-921, un niveau de canal envoyé juste après Dialog Enhancement était ignoré).
const LOST_MS = 1200;
// Un réglage audio (ATH, ATM…) ouvre sur l'ampli le menu des paramètres audio, annoncé par « APA » ; tant qu'il reste
// affiché (une dizaine de secondes), les niveaux de canal sont ignorés sans réponse (constaté sur un VSX-921).
const APA_MS = 10500, LEVEL_WRITE = /^([A-Z_]{3}\d{2}CLV|\d+ILV)$/;
// Début de la réponse quand elle ne reprend pas le code de la commande
const ECHO = { VL: 'VOL', PO: 'PWR', PF: 'PWR', MO: 'MUT', MF: 'MUT', Z2MO: 'Z2MUT', Z2MF: 'Z2MUT', Z3MO: 'Z3MUT', Z3MF: 'Z3MUT', HZMO: 'HZMUT', HZMF: 'HZMUT', APO: 'APR', APF: 'APR', BPO: 'BPR', BPF: 'BPR', ZEO: 'ZEP', ZEF: 'ZEP', ZS: 'Z2F', ZT: 'Z3F', ZEA: 'ZEA', FN: 'FN', SR: 'SR', TO: 'TO', BA: 'BA', TR: 'TR' };
const WATCH_MS = 15000, IDLE_MS = 60000;
// Ampli qui ne répond pas encore juste après la connexion (relevé sur un VSX-921 : 31 questions sans réponse, d'où une
// zone 2, un égaliseur et un volume inconnus) : tant qu'il n'a rien dit, seule la première question est reposée, ce
// nombre de fois au plus (environ 8 s), au lieu de dérouler toute la lecture dans le vide. Passé ce délai la lecture
// part quand même ; elle est reprise du début dès que l'ampli se met à répondre.
const HELLO_MAX = 12;
// Une question de fond attend sa réponse au plus ce délai avant qu'une commande de l'utilisateur soit écrite : une
// erreur arrivée en retard serait sinon attribuée à cette commande (2,5 % des réponses dépassent le délai habituel).
const LOW_ANSWER_MS = 250;
// Silence avant et après une consigne de volume reposée pour confirmation (voir _onError)
const QUIET_MS = 300;
const AFTER_POWER_ON = ['?V', '?M', '?F', '?S', '?AST', '?VST', '?FL', '?SPK', '?TO', '?BA', '?TR'];
const AFTER_INPUT = ['?S', '?AST', '?VST'];
// Amplis à jeu de commandes réduit (diagnostic d'un VSX-828) : ils ne connaissent que marche, volume, sourdine, entrée,
// zone 2 et modèle. Tout le reste reçoit un simple accusé « R » au lieu d'une erreur E04, et une question est reconnue à
// ses premières lettres (« ?FR » répond « FN02 » comme « ?F »). Après quelques « R » pendant la lecture initiale, on s'en
// tient à ces questions : la lecture complète (plus de 200 questions, relancée à chaque reconnexion) durait deux minutes.
// « ?RGF » (entrées présentes) vient de la liste relevée sur un VSX-1022, de la même famille : posée une fois l'ampli
// reconnu ; sans réponse utile, l'appli garde sa liste complète d'entrées.
const LIMITED_EXTRA = ['?RGF'];
const LIMITED_QUERIES = ['?P', '?V', '?M', '?F', '?AP', '?ZV', '?ZS', '?Z2M', '?RGD', ...LIMITED_EXTRA];
// Questions posées seulement pendant le diagnostic complet, pour savoir ce qu'un modèle en dit : veille réseau et entrées
// de la famille VSX-1022, écran du lecteur réseau (deux générations), iPod, ports de commande.
const PROBE_QUERIES = ['?RGC', '?RGF', '?GAP', '?GAH', '?ICA', '?SUM'];
const LIMITED_AFTER = 4;
// Modèles connus pour refuser le volume absolu (aiopioneer pour le VSX-S510, propriétaires de VSX-528 sur le forum
// Domoticz : « 060VL » y reçoit un simple « R » ; même constat mesuré sur un VSX-827 ; le VSX-828 partage leur châssis).
// Les autres sont détectés à l'usage.
// Même famille, années 2012 et 2013, avec leurs versions américaines (VSX-822/1022, VSX-823/1023).
const STEP_ONLY_MODELS = /^VSX-(S510|527|827|822|1022|528|828|823|1023)\b/;
const VOLUME_STEPS = [
  { re: /^(\d{3})VL$/, up: 'VU', down: 'VD', path: 'volume', current: (s) => s.volume },
  { re: /^(\d{2})ZV$/, up: 'ZU', down: 'ZD', path: 'z2.volume', current: (s) => s.z2?.volume },
  { re: /^(\d{2})YV$/, up: 'YU', down: 'YD', path: 'z3.volume', current: (s) => s.z3?.volume },
  { re: /^(\d{2})HZV$/, up: 'HZU', down: 'HZD', path: 'hdz.volume', current: (s) => s.hdz?.volume },
];

class Avr extends EventEmitter {
  constructor({ createSocket = nodeSocket } = {}) {
    super();
    this.createSocket = createSocket;
    this.state = newState();
    this.host = null;
    this.port = 8102;
    this.status = 'disconnected'; // disconnected | connecting | connected
    this.sock = null;
    this.queue = [];      // commandes de l'utilisateur (prioritaires)
    this.lowQueue = [];   // interrogations d'arrière-plan
    this.timer = null;
    this.retry = null;
    this.buf = '';
    this.wanted = false;
    this.syncTotal = 0;
    this.gapMs = 80;   // délai entre commandes (certains modèles exigent plus lent)
    this.helloMs = 700;   // délai entre deux « ?P » tant que l'ampli n'a rien répondu (voir HELLO_MAX)
  }

  setStatus(s, extra) {
    this.status = s;
    this.emit('status', { status: s, host: this.host, port: this.port, retry: this.wanted, ...extra });
  }

  connect(host, port = 8102, proto = null) {
    this.disconnect();
    this.proto = proto;
    this.host = host; this.port = port; this.wanted = true; this.stepOnly = false; this.attempts = 0;
    this._open();
  }

  _open() {
    this.setStatus('connecting');
    // Pioneer récents (eISCP) : le pont traduit, le reste de l'appli ne voit que le protocole classique
    const sock = this.proto === 'eiscp' || this.port === EISCP_PORT ? new EiscpBridge(this.createSocket, this.host, this.port) : this.createSocket(this.host, this.port);
    this.sock = sock;
    sock.setEncoding('latin1');
    sock.setTimeout(15000);
    sock.on('connect', () => {
      sock.setTimeout(0);
      sock.setKeepAlive?.(true, 10000);
      this.attempts = 0; this.lastRx = Date.now(); this.probeAt = 0;
      // Rien de ce qui a été appris sur la connexion précédente n'est gardé : ni « l'ampli répond », ni « il refuse
      // le volume absolu » (une erreur mal attribuée laissait sinon le réglage pas à pas jusqu'à la fermeture de l'appli)
      this.heard = false; this.hellos = 0; this.helloAt = 0;
      this.stepOnly = false; this.lowOpen = 0; this.quietUntil = 0; this.held = false;
      // Le volume affiché date de la connexion précédente : inconnu tant que l'ampli ne l'a pas redit, pour que le
      // bouton de volume ne parte pas d'une position qui n'est peut-être plus la bonne
      if (this.state.volume != null) { this.state.volume = null; this.emit('state', this.state); }
      clearInterval(this.watch);
      this.watch = setInterval(() => this._watchdog(), WATCH_MS);
      this.watch.unref?.();
      this.setStatus('connected');
      this.refresh();
    });
    sock.on('data', (d) => this._onData(d));
    sock.on('timeout', () => sock.destroy(new Error('timeout')));
    sock.on('error', (e) => { this.lastError = e.message; });
    sock.on('close', () => {
      if (this.sock !== sock) return;
      this.sock = null;
      clearInterval(this.watch); clearTimeout(this.followTimer); clearTimeout(this.recheckTimer); clearTimeout(this.holdTimer);
      this.queue = []; this.lowQueue = [];
      this.setStatus('disconnected', { error: this.lastError });
      // Reconnexion de plus en plus espacée (3 s, 6 s, 12 s… 30 s max) : l'ampli éteint au secteur ne sature pas le réseau
      const delay = Math.min(3000 * 2 ** (this.attempts || 0), 30000);
      this.attempts = (this.attempts || 0) + 1;
      if (this.wanted) this.retry = setTimeout(() => this._open(), delay);
    });
  }

  // Connexion muette depuis une minute (ampli débranché, Wi-Fi coupé…) : on interroge l'alimentation ; sans réponse
  // dans les 10 s, la connexion est considérée comme perdue et on se reconnecte.
  _watchdog() {
    if (!this.sock || this.status !== 'connected') return;
    const now = Date.now();
    if (this.probeAt && now - this.probeAt > 10000) { this.lastError = "l'ampli ne répond plus"; this.sock.destroy(); return; }
    if (!this.probeAt && now - this.lastRx > IDLE_MS) { this.probeAt = now; this.sock.write('?P\r'); }
  }

  // Interrogations de suivi, en arrière-plan, sans afficher la barre de synchronisation.
  _follow(cmds, delay) {
    clearTimeout(this.followTimer);
    this.followTimer = setTimeout(() => {
      if (!this.sock || this.status !== 'connected') return;
      if (!this.lowQueue.length) this.syncTotal = 0;
      for (const c of cmds) if (this._asks(c) && !this.lowQueue.includes(c)) this.lowQueue.push(c);
      this._pump();
    }, delay);
  }

  // Question utile à poser à cet ampli (un ampli à commandes réduites n'en connaît qu'une poignée).
  _asks(q) { return !this.state.limited || LIMITED_QUERIES.includes(q); }

  // Accusé « R » sans contenu. Pendant la lecture initiale, il signale un ampli à commandes réduites ; après une consigne
  // de volume absolu sur un tel ampli, il vaut refus (pas d'erreur E04 chez eux) : on passe au réglage pas à pas.
  _onAck() {
    const last = this.last, now = Date.now();
    if (!last || now - last.at > 1500) return;
    if (last.user) {
      const vol = this.state.limited && !this.stepOnly && VOLUME_STEPS.find((v) => v.re.test(last.cmd));
      if (vol) { this.last = null; this.stepOnly = true; this.emit('stepOnly', true); this.send(last.cmd); }
      return;
    }
    // Les touches de télécommande répondent aussi « R » : on ne compte pas ceux qui suivent une commande de l'utilisateur
    if (this.state.limited || !this.refreshing || this.fullRead || now - (this.userAt || 0) < 2000) return;
    if (++this.acks >= LIMITED_AFTER && this.state.mode == null && !this.state.display) this._limit();
  }

  _limit() {
    this.state.limited = true;
    this.lowQueue = LIMITED_QUERIES.filter((q) => this.lowQueue.includes(q) || LIMITED_EXTRA.includes(q));
    this.syncTotal = this.lowQueue.length;
    if (!this.lowQueue.length) this.refreshing = false;
    this.emit('state', this.state);
    this.emit('limited', true);
    this.emit('sync', { remaining: this.lowQueue.length, total: this.syncTotal });
  }

  disconnect() {
    this.wanted = false;
    clearInterval(this.watch); clearTimeout(this.followTimer); clearTimeout(this.recheckTimer); clearTimeout(this.holdTimer);
    clearTimeout(this.retry); clearTimeout(this.timer);
    this.timer = null; this.queue = []; this.lowQueue = []; this.last = null;
    this.held = false; this.lowOpen = 0; this.quietUntil = 0;
    if (this.stepping) { clearTimeout(this.stepping.timer); this.stepping = null; }
    if (this.sock) { const s = this.sock; this.sock = null; s.destroy(); }
    this.state = newState(); this.stepLearned = false;
    // L'interface ne garde pas l'état de l'ampli précédent pendant que le suivant se connecte
    this.emit('state', this.state);
    this.setStatus('disconnected');
  }

  _onData(d) {
    this.lastRx = Date.now(); this.probeAt = 0;
    this.buf += d;
    let i, restart = false;
    while ((i = this.buf.search(/\r\n|\r|\n/)) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i).replace(/^(\r\n|\r|\n)/, '');
      if (!line) continue;
      // Première réponse depuis la connexion, alors que la lecture avait fini par partir sans elle : à reprendre
      if (!this.heard) { this.heard = true; restart = this.hellos > HELLO_MAX; }
      this.lowOpen = 0;
      this.emit('line', line);
      if (line === 'APA') this.apaAt = Date.now();
      if (line === 'R') this._onAck();
      if (this.expects?.length) { const err = /^(E\d\d|B00|R)$/.test(line); for (const x of this.expects) if (err || line.startsWith(x.prefix)) x.seen = true; }
      const ev = parseLine(line);
      if (!ev) continue;
      if (ev.path) {
        const before = ev.path === 'power' || ev.path === 'input' || ev.path === 'volume' ? this.state[ev.path] : undefined;
        applyEvent(this.state, ev);
        if (ev.path === 'volume') this._learnStep(before);
        // Famille connue pour ses pas de 1 dB : on le suppose d'emblée (au pire le réglage s'arrête un cran sous la cible)
        if (ev.path === 'model' && !this.stepLearned && STEP_ONLY_MODELS.test(ev.value || '')) this.state.volumeStep = 2;
        this.emit('state', this.state);
        // À l'allumage l'ampli met quelques secondes à donner son état réel ; après un changement de source, le signal,
        // le mode d'écoute et la vidéo changent sans toujours être annoncés (comme aiopioneer, on les relit).
        if (ev.path === 'power' && ev.value === true && before === false) this._follow(AFTER_POWER_ON, 2500);
        // Niveau d'entrée de la nouvelle source (modèles récents ; les autres répondent E04, sans effet)
        if (ev.path === 'input' && ev.value !== before && this.sock && !this.state.limited) { const q = `?ILA${ev.value}`; if (!this.lowQueue.includes(q)) { if (!this.lowQueue.length) this.syncTotal = 0; this.lowQueue.push(q); this._pump(); } }
        if (ev.path === 'input' && before && ev.value !== before) this._follow(ev.value === '02' ? [...AFTER_INPUT, '?FR', '?PR'] : AFTER_INPUT, 1500);
        // Écho d'un pas de volume : le suivant peut partir (pas tant que le précédent attend encore dans la file)
        const st = this.stepping;
        if (st && ev.path === st.v.path && !(st.item && this.queue.includes(st.item))) this._step();
      }
      else {
        if (ev.error || ev.busy) this._onError(ev);
        this.emit('reply', ev);
      }
    }
    if (restart && this.sock && this.status === 'connected') { this.lowQueue = []; this.refresh({ full: this.fullRead }); }
    // L'ampli a parlé : ce qui attendait sa réponse (suite de la lecture, commande de l'utilisateur) peut partir, sans
    // raccourcir le délai entre deux commandes
    if (this.held && !this.lowOpen) {
      clearTimeout(this.timer); this.held = false;
      this.timer = setTimeout(() => { this.timer = null; this._pump(); }, Math.max(0, this.gapMs - (Date.now() - (this.wroteAt || 0))));
    }
  }

  // Réponse d'erreur : attribuée à la dernière commande écrite si elle vient de l'utilisateur et qu'elle est récente.
  // B00 (occupé) et E02 (indisponible pour l'instant, typique juste après la mise en marche) : on renvoie la commande
  // quelques fois si la renvoyer ne change rien (consigne de valeur, marche/arrêt) ; sinon l'erreur est signalée.
  _onError(ev) {
    const last = this.last;
    this.last = null;
    if (!last || !last.user || Date.now() - last.at > 1500) return;
    const code = ev.busy ? 'B00' : `E${ev.error}`;
    if ((code === 'B00' || code === 'E02') && idempotent(last.cmd) && last.tries < 4) {
      const tries = last.tries + 1;
      setTimeout(() => { if (this.sock && this.status === 'connected') { this.queue.unshift({ cmd: last.cmd, tries }); this._pump(); } }, 500 * tries);
      return;
    }
    // Volume en valeur absolue refusé : certains modèles (VSX-S510, VSX-528…) n'acceptent que +/− ; on bascule en pas à pas.
    const vol = VOLUME_STEPS.find((v) => v.re.test(last.cmd));
    if (vol && (code === 'E04' || code === 'E03') && !this.stepOnly) {
      // Un seul refus ne prouve rien : l'erreur peut répondre à une question de fond partie juste avant, ou à une
      // consigne reçue tronquée par un ampli qui commence à peine à écouter (relevé sur un VSX-921, qui accepte « VL »).
      // La consigne est reposée seule, au calme ; c'est un second refus qui fait passer au réglage pas à pas.
      if (!last.confirm) { this._confirmVolume(last.cmd, vol); return; }
      this.stepOnly = true;
      this.emit('stepOnly', true);
      this.send(last.cmd);
      return;
    }
    this.emit('rejected', { cmd: last.cmd, code });
  }

  // Repose une consigne de volume refusée : la plus récente du même réglage (curseur qu'on déplace), les autres sont
  // retirées de la file ; rien d'autre n'est écrit pendant QUIET_MS avant et après, pour que la réponse soit bien la sienne.
  _confirmVolume(cmd, vol) {
    const same = this.queue.filter((q) => vol.re.test(q.cmd));
    this.queue = this.queue.filter((q) => !vol.re.test(q.cmd));
    this.queue.unshift({ cmd: same.length ? same.at(-1).cmd : cmd, tries: 0, confirm: true });
    this.quietUntil = Date.now() + QUIET_MS;
    this._pump();
  }

  send(cmd, { low = false } = {}) {
    if (!this.sock || this.status !== 'connected') throw new Error('Non connecté');
    if (!low && this.isStepOnly()) {
      const v = VOLUME_STEPS.find((x) => x.re.test(cmd));
      if (v) { this._stepTo(v, +v.re.exec(cmd)[1]); return; }
    }
    if (low) this.lowQueue.push(cmd); else this.queue.push({ cmd, tries: 0 });
    this._pump();
  }

  isStepOnly() { return this.stepOnly || STEP_ONLY_MODELS.test(this.state.model || ''); }

  // Volume absolu sur un modèle qui ne connaît que +/− : un pas à la fois, chacun après l'écho du précédent (la taille
  // d'un pas varie selon les modèles). Arrêt à la cible, au dépassement, ou si l'ampli ne répond plus.
  _stepTo(v, target) {
    const st = this.stepping;
    if (st && st.v === v && st.item) {
      // Un seul pas en route à la fois : quand le curseur se déplace, chaque nouvelle cible ajoutait un pas à ceux
      // déjà partis, la file se remplissait et le volume dépassait la cible une fois le curseur lâché (+11 dB en essai).
      const i = this.queue.indexOf(st.item);
      // Pas déjà écrit : la nouvelle cible sera prise à son écho. Pas encore écrit : retiré, la nouvelle cible décide.
      if (i < 0) { st.target = target; st.n = 0; st.dir = 0; return; }
      this.queue.splice(i, 1);
    }
    if (st) clearTimeout(st.timer);
    this.stepping = { v, target, n: 0, dir: 0, item: null };
    this._step();
  }

  // Taille d'un pas « + / − » du volume principal, lue sur l'écho : 1 unité (0,5 dB) en général, 2 (1 dB, mesuré sur un
  // VSX-827) sur les amplis à commandes réduites. Sert à ne dépasser ni la cible ni le plafond.
  _learnStep(before) {
    const l = this.last, d = Math.abs(this.state.volume - before);
    if (!l || (l.cmd !== 'VU' && l.cmd !== 'VD') || Date.now() - l.at > 1500 || !Number.isInteger(d) || d < 1 || d > 4) return;
    this.state.volumeStep = d; this.stepLearned = true;
  }

  _step() {
    const st = this.stepping;
    if (!st) return;
    st.item = null;
    const cur = st.v.current(this.state);
    const dir = Math.sign(st.target - cur);
    // En montée, on s'arrête un cran sous la cible plutôt que de la dépasser
    const size = st.v.path === 'volume' ? this.state.volumeStep || 1 : 1;
    if (!Number.isInteger(cur) || !dir || st.n >= 120 || (st.dir && dir !== st.dir) || (dir > 0 && st.target - cur < size)) { clearTimeout(st.timer); this.stepping = null; return; }
    st.dir = dir; st.n++;
    st.item = { cmd: dir > 0 ? st.v.up : st.v.down, tries: 0 };
    this.queue.push(st.item);
    this._pump();
    clearTimeout(st.timer);
    st.timer = setTimeout(() => { if (this.stepping === st) this.stepping = null; }, 1500);
  }

  _pump() {
    if (this.timer || !(this.queue.length || this.lowQueue.length)) return;
    const now = Date.now();
    const later = (ms, held = false) => { this.held = held; this.timer = setTimeout(() => { this.timer = null; this.held = false; this._pump(); }, ms); };
    // Silence demandé avant de reposer une consigne de volume refusée (voir _onError)
    if (this.quietUntil > now) return later(this.quietUntil - now);
    this.quietUntil = 0;
    // Niveaux de canal en attente pendant que le menu des réglages audio est ouvert sur l'ampli (voir APA_MS)
    const held = (c) => LEVEL_WRITE.test(c) && Date.now() - (this.apaAt || 0) < APA_MS;
    let ui = this.queue.findIndex((q) => !held(q.cmd));
    if (ui < 0 && !this.lowQueue.length) {
      clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(() => this._pump(), APA_MS - (Date.now() - this.apaAt) + 50);
      return;
    }
    const fromLow = ui < 0;
    if (fromLow && !this.heard && this.hellos && this.hellos < HELLO_MAX) {
      // L'ampli n'a encore rien dit depuis la connexion : la suite de la lecture attend, « ?P » est reposée (voir HELLO_MAX)
      const rest = this.helloMs - (now - this.helloAt);
      if (rest > 0) return later(Math.min(rest, 100), true);
      this.sock.write('?P\r');
      this.last = { cmd: '?P', tries: 0, user: false, at: now };
      this.hellos++; this.helloAt = this.lowOpen = this.wroteAt = now;
      this.emit('sent', '?P');
      return later(Math.min(this.helloMs, 100), true);
    }
    if (!fromLow && this.lowOpen) {
      // La dernière question de fond n'a pas encore sa réponse : la commande de l'utilisateur attend (voir LOW_ANSWER_MS)
      const rest = LOW_ANSWER_MS - (now - this.lowOpen);
      if (rest > 0) return later(rest, true);
      this.lowOpen = 0;
    }
    const item = fromLow ? { cmd: this.lowQueue.shift(), tries: 0 } : this.queue.splice(ui, 1)[0];
    if (fromLow) this.emit('sync', { remaining: this.lowQueue.length, total: this.syncTotal });
    if (fromLow && !this.lowQueue.length && this.refreshing) { this.refreshing = false; this._recheck(); }
    // Allumage depuis la veille : Pioneer demande d'abord un retour chariot seul pour réveiller l'ampli, puis « PO »
    // 100 ms plus tard. Sans cela certains modèles (VSX-827, VSX-828…) ignorent la commande.
    if (item.cmd === 'PO' && this.state.power === false && !item.woke) {
      this.sock.write('\r');
      this.last = null;
      this.queue.unshift({ ...item, woke: true });
      this.timer = setTimeout(() => { this.timer = null; this._pump(); }, 100);
      return;
    }
    this.sock.write(item.cmd + '\r');
    this.last = { cmd: item.cmd, tries: item.tries, user: !fromLow, at: Date.now(), confirm: !!item.confirm };
    this.wroteAt = this.last.at;
    if (fromLow) { this.lowOpen = this.last.at; if (!this.heard) { this.hellos++; this.helloAt = this.last.at; } }
    else this.userAt = this.last.at;
    this.emit('sent', item.cmd);
    if (!fromLow && idempotent(item.cmd) && item.tries < 2) this._expectReply(item);
    // Après une commande de l'utilisateur, on laisse à l'ampli le temps de répondre avant de reprendre les interrogations :
    // une erreur éventuelle est ainsi attribuée à la bonne commande. Consigne de volume reposée pour confirmation : rien
    // d'autre avant sa réponse.
    const wait = item.confirm ? Math.max(this.gapMs, QUIET_MS) : !fromLow && !this.queue.length && this.lowQueue.length ? Math.max(this.gapMs, 250) : this.gapMs;
    later(wait);
  }

  // Consigne de l'utilisateur sans réponse correspondante (écho ou erreur) : renvoyée, deux fois au plus.
  _expectReply(item) {
    const code = /^[A-Z_]{3}\d{2}(CLV)$/.exec(item.cmd)?.[1] || item.cmd.replace(/^\d+/, '');
    const prefix = ECHO[code] || code, key = item.cmd.replace(/\d+/g, '');
    const p = { prefix, seen: false };
    (this.expects ||= []).push(p);
    (this.lastByKey ||= {})[key] = item.cmd;
    setTimeout(() => {
      this.expects = this.expects.filter((x) => x !== p);
      // Pas de renvoi si une consigne plus récente du même réglage est partie entre-temps (curseur qu'on déplace)
      if (p.seen || this.lastByKey[key] !== item.cmd || !this.sock || this.status !== 'connected') return;
      this.queue.unshift({ cmd: item.cmd, tries: item.tries + 1 });
      this._pump();
    }, LOST_MS).unref?.();
  }

  // Interrogation complète : l'essentiel d'abord, puis noms d'entrées, mémoires tuner et réglages système.
  // Ampli à commandes réduites déjà reconnu : seulement ce qu'il sait dire, sauf lecture complète demandée (diagnostic).
  refresh({ full = false } = {}) {
    const low = { low: true };
    this.acks = 0; this.fullRead = full;
    this.syncTotal = this.lowQueue.length;
    if (this.state.limited && !full) for (const q of LIMITED_QUERIES) this.send(q, low);
    else {
      for (const q of QUERIES) this.send(q, low);
      for (const q of INPUT_NAME_QUERIES) this.send(q, low);
      this.send(TUNER_NAME_QUERY, low);
      for (const i of SSC_ITEMS) this.send(`?SSC${i}`, low);
      if (full) for (const q of PROBE_QUERIES) this.send(q, low);
    }
    this.syncTotal = this.lowQueue.length;
    this.refreshing = true; this.rechecks = 0;
    this.emit('sync', { remaining: this.syncTotal, total: this.syncTotal });
  }

  // Juste après la connexion (ampli qui sort de veille réseau), les premières questions restent parfois sans
  // réponse : constaté sur un VSX-921, marche/volume/entrée restaient inconnus. On les repose en fin de lecture.
  _recheck() {
    clearTimeout(this.recheckTimer);
    this.recheckTimer = setTimeout(() => {
      if (!this.sock || this.status !== 'connected' || this.rechecks >= 3) return;
      const s = this.state, miss = [];
      if (s.power == null) miss.push('?P');
      if (s.power && s.volume == null) miss.push('?V');
      if (s.power && s.mute == null) miss.push('?M');
      if (s.power && s.input == null) miss.push('?F');
      if (s.power && s.mode == null && !s.limited) miss.push('?S');
      if (!miss.length) return;
      this.rechecks++;
      if (!this.lowQueue.length) this.syncTotal = 0;
      for (const c of miss) if (!this.lowQueue.includes(c)) this.lowQueue.push(c);
      this.refreshing = true;
      this._pump();
    }, 1000);
    this.recheckTimer.unref?.();
  }
}

module.exports = { Avr };
