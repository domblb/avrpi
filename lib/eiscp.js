'use strict';
// Pioneer récents (conception Onkyo, ~2016+) : protocole eISCP sur le port 60128 (spécification Pioneer ISCP v1.04).
// EiscpBridge est un socket de même interface que net.Socket, placé entre lib/avr.js et le réseau : l'appli continue de
// parler le protocole ASCII Pioneer (« ?V », « 085VL »…) et le pont traduit dans les deux sens. Ce qui n'a pas
// d'équivalent reçoit « E04 », si bien que l'interface masque d'elle-même les écrans correspondants.
// Non vérifié sur un vrai ampli : formats d'après la spécification et des réponses réelles publiées (projet onpc).
const { EventEmitter } = require('node:events');

const EISCP_PORT = 60128;
// Repère envoyé à l'appli à la connexion (voir parseLine) : l'état sait qu'il parle à un ampli eISCP.
const MARKER = 'EISCP1';
// Nom donné au récepteur tant que sa fiche NRI manque : pas un modèle (voir Avr._onData)
const PLACEHOLDER_MODEL = 'eISCP';

/* --- trames : "ISCP" + taille d'en-tête (16) + taille des données (big-endian) + version 1 + 3 octets réservés --- */
const u32 = (n) => String.fromCharCode((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const rd32 = (s, i) => ((s.charCodeAt(i) << 24) | (s.charCodeAt(i + 1) << 16) | (s.charCodeAt(i + 2) << 8) | s.charCodeAt(i + 3)) >>> 0;
function frame(body) { return `ISCP${u32(16)}${u32(body.length)}\x01\x00\x00\x00${body}`; }
// Le texte est de l'UTF-8 transporté octet par octet (chaînes latin1) : noms d'entrées, titres…
const utf8 = (s) => { try { return new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0))); } catch { return s; } };
const toLatin1 = (s) => Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join('');

// Découpe un flux en messages ; renvoie les corps sans "!1" ni terminateur (EOF 0x1A, CR, LF).
function createDeframer() {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    const out = [];
    for (;;) {
      const i = buf.indexOf('ISCP');
      if (i < 0) { buf = buf.slice(-3); break; }
      if (buf.length < i + 16) { buf = buf.slice(i); break; }
      const hs = rd32(buf, i + 4), ds = rd32(buf, i + 8);
      // En-tête impossible (moins de 16 octets, ou message démesuré) : ce « ISCP » n'en est pas un, on cherche le suivant.
      // Sans cela un en-tête nul bouclait sans fin sur place.
      if (hs < 16 || hs > 64 || ds > 1e6) { buf = buf.slice(i + 4); continue; }
      if (buf.length < i + hs + ds) { buf = buf.slice(i); break; }
      const body = buf.slice(i + hs, i + hs + ds);
      buf = buf.slice(i + hs + ds);
      const m = /^!.(.*?)[\x1a\r\n]*$/s.exec(body);
      if (m) out.push(m[1]);
    }
    return out;
  };
}

/* --- correspondances --- */
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const pad = (n, w) => String(n).padStart(w, '0');
// Volume : MVL / ZVL / VL3 comptent en pas de 0,5 dB (volstep="0" dans la fiche NRI) ou de 1 dB (volstep="1"), propres
// à chaque zone ; 82 dB absolus = 0 dB. Lu partout en 0,5 dB, un ampli à pas de 1 dB recevait le double du volume
// demandé, au-delà de la limite de sécurité.
// Plafond d'une échelle connue : le maximum du protocole, 100 dB absolus ("C8" = 200 pas de 0,5 dB d'après la fiche
// Pioneer 2016, 100 pas de 1 dB), et non volmax : les Pioneer annoncent volmax="82" et montent à 200, un TX-NR676
// annonce volmax="82" volstep="1" et monte à 100. volmax ne sert qu'au journal ; c'est la limite de sécurité de
// l'appli qui retient le volume (161 par défaut = 0 dB).
// Échelle inconnue (pas de fiche, fiche illisible, volstep absent ou autre que "0" / "1") : 1 dB supposé, la seule qui
// n'envoie jamais plus fort que demandé, plafond à 0 dB (82 dB absolus).
const VOLSTEP_DB = new Map([['0', 0.5], ['1', 1]]);   // Map : "constructor" ou "toString" n'y trouvent rien d'hérité
const UNKNOWN_SCALE = { db: 1, max: 82 };
function volScale(z) {
  const db = VOLSTEP_DB.get(z?.volstep);
  if (!db) return UNKNOWN_SCALE;
  return { db, max: Math.round(100 / db) };
}
// Échelle Pioneer classique : 161 = 0 dB, 0,5 dB par unité (0,5 dB par pas → VOL = MVL − 3). Envoi arrondi en dessous.
const mvlToVol = (sc, h) => clamp(Math.round(parseInt(h, 16) * sc.db * 2) - 3, 0, 185);
const volToMvl = (sc, v) => hex2(clamp(Math.floor((v + 3) / (sc.db * 2)), 0, sc.max));
// Zones : échelle classique 0..81 (81 = 0 dB, 1 dB par unité) ; ZVL et VL3 même codage que MVL.
// Lecture arrondie en dessous : relu puis réécrit (preset), un volume de zone impair remontait de 0,5 dB
const zvlToZone = (sc, h) => clamp(Math.floor(parseInt(h, 16) * sc.db) - 1, 0, 81);
const zoneToZvl = (sc, z) => hex2(clamp(Math.floor((z + 1) / sc.db), 0, sc.max));
// Entrées : code SLI (hex) → identifiant d'entrée Pioneer classique (icônes et commandes de lecture de l'appli).
const SLI_TO_FN = {
  '00': '15', '01': '06', '02': '49', '03': '29', '04': '14', '05': '27', '10': '25', '11': '10', '12': '05', '20': '03',
  '22': '00', '23': '01', '24': '02', '25': '02', '26': '02', '27': '44', '28': '38', '29': '17', '2A': '16', '2B': '26',
  '2D': '46', '2E': '33', '2F': '13', '30': '12', '33': '55', '55': '23', '56': '24', '57': '34',
};
const SLI_NAMES = {
  '00': 'VIDEO 1', '01': 'CBL/SAT', '02': 'GAME', '03': 'AUX', '04': 'GAME 2', '05': 'PC', '10': 'BD/DVD', '11': 'STRM BOX', '12': 'TV',
  '20': 'TAPE', '22': 'PHONO', '23': 'CD', '24': 'FM', '25': 'AM', '26': 'TUNER', '27': 'MUSIC SERVER', '28': 'INTERNET RADIO',
  '29': 'USB', '2A': 'USB (Rear)', '2B': 'NET', '2D': 'AirPlay', '2E': 'BLUETOOTH', '2F': 'USB DAC', '30': 'MULTI CH', '33': 'DAB',
  '55': 'HDMI 5', '56': 'HDMI 6', '57': 'HDMI 7',
};
// Identifiant Pioneer → code SLI (le tuner passe par 26, la bande se choisit avec 24/25).
const FN_TO_SLI = {};
for (const [s, f] of Object.entries(SLI_TO_FN)) if (!FN_TO_SLI[f] || s === '26') FN_TO_SLI[f] = s;
// Modes d'écoute : code LMD (hex) → identifiant de mode 5000 + valeur (noms dans protocol.js)
const lmdToSr = (h) => pad(5000 + parseInt(h, 16), 4);
const srToLmd = (id) => (+id >= 5000 && +id <= 5255 ? hex2(+id - 5000) : null);
// Lecture : commandes de l'appli (familles NW / IP / BT) → NTC. Avance et retour rapides n'existent pas sur les Pioneer.
const NTC = {
  NW: { 10: 'PLAY', 11: 'PAUSE', 12: 'TRDN', 13: 'TRUP', 20: 'STOP', 34: 'REPEAT', 35: 'RANDOM' },
  IP: { 0: 'PLAY', 1: 'PAUSE', 2: 'STOP', 3: 'TRDN', 4: 'TRUP', 7: 'REPEAT', 8: 'RANDOM' },
  BT: { 10: 'PLAY', 11: 'PAUSE', 12: 'STOP', 13: 'TRDN', 14: 'TRUP', 17: 'REPEAT', 18: 'RANDOM' },
};
// Tonalité : "+3" / "-A" / "00" (hex signé) ↔ dB
const toneVal = (s) => (s === '00' ? 0 : parseInt(s.slice(1), 16) * (s[0] === '-' ? -1 : 1));
const toneStr = (db) => (db === 0 ? '00' : `${db > 0 ? '+' : '-'}${Math.abs(db).toString(16).toUpperCase()}`);
// Tonalité de la zone 2 (ZTN, −10..+10 dB) : annoncée à l'appli sur l'échelle récente « ZGB50 » = 0 dB, la seule qui
// couvre ±10 ; une consigne reçue sur l'ancienne (« 06ZGB » = 0 dB, 12 au plus) reste comprise. Sans tonalité lue,
// l'appli envoie l'échelle récente : « 50ZGB » lu comme 6 − 50 partait en ZTNB-6.
const zoneToneDb = (n) => clamp(n > 12 ? n - 50 : 6 - n, -10, 10);
const zoneToneCode = (db) => pad(50 + clamp(db, -10, 10), 2);
// Ligne de l'appli tirée d'un texte de la fiche : sur une seule ligne
const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ');
// Présélections : 1..40 ↔ groupes de 9 de l'appli (A1..A9, B1…)
const prsToPr = (n) => `${String.fromCharCode(65 + Math.floor((n - 1) / 9))}${pad(((n - 1) % 9) + 1, 2)}`;
const prToPrs = (g, d) => hex2((g.charCodeAt(0) - 65) * 9 + d);
const hexText = (t) => Array.from(String(t).slice(0, 14).padEnd(14), (c) => (c.charCodeAt(0) < 128 ? c : '?').charCodeAt(0).toString(16).padStart(2, '0')).join('').toUpperCase();

/* --- diagnostic des amplis eISCP inconnus (Onkyo, Integra, Pioneer récents) --- */
// Ce que l'ampli sait faire, pour les rapports : sa fiche (champs choisis un par un), les codes reçus que le pont ne
// traduit pas, les commandes refusées « N/A » et les questions restées sans réponse. Jamais de nom réseau, de MAC, de
// numéro de série ni d'adresse : la fiche NRI en contient, elle n'est jamais recopiée telle quelle.
const DIAG_MAX = 60, CONTROLS_MAX = 200, SILENT_MS = 5000;
// Fiche NRI sans réponse dans les 3 s : redemandée quelques fois. Sans elle le volume reste caché à l'appli pour toute la
// connexion (échelle inconnue) ; une seule réponse perdue suffisait.
const NRI_RETRY_MS = 5000, NRI_RETRIES = 3;
// Consigne absolue de volume tenue pour en route, faute de compte égal reçu, pendant ce délai (voir volumeLimit)
const PENDING_MS = 3000;
// Lignes de volume rendues à l'appli (voir _out)
const VOLUME_LINE = /^(VOL\d{3}|ZV\d{2}|YV\d{2})$/;
// Texte libre (titres, artistes, listes du lecteur réseau, nom de l'appareil, afficheur) : le code seul, jamais la valeur
const TEXT_CODES = new Set(['NTI', 'NAT', 'NAL', 'NTM', 'NLS', 'NJA', 'NRI', 'NFI', 'NMS', 'NLT', 'NLU', 'NLA', 'NDN', 'NFN', 'NTR', 'NST', 'NSV',
  'NPU', 'NKY', 'NCP', 'NBS', 'NMD', 'NDS', 'NPR', 'FLD', 'UPD', 'AAT', 'AAL', 'ATI', 'ATM', 'UTI', 'UAT', 'UAL', 'MSV', 'CCD']);
// Codes que le pont traduit (voir _toPioneer) ; ECN (modèle / port / région) est gardé à part
const KNOWN_CODES = new Set(['PWR', 'AMT', 'MVL', 'ZPW', 'ZMT', 'ZVL', 'PW3', 'MT3', 'VL3', 'SLI', 'SLZ', 'SL3', 'LMD', 'TFR', 'ZTN', 'TUN', 'PRS', 'NTI', 'NRI', 'ECN', 'IFA', 'IFV']);
const SAMPLE_RE = /^[0-9A-Z+\-,/]{1,24}$/;
// Exemple de valeur gardé pour un code inconnu : court, en capitales sans espace ni point (pas d'adresse IP), sans longue
// suite hexadécimale (MAC, texte codé) ; sinon seulement sa longueur (« #33 »).
const sample = (code, v) => (TEXT_CODES.has(code) || !v ? '' : SAMPLE_RE.test(v) && !/[0-9A-F]{12}/.test(v) ? v : `#${Math.min(v.length, 9999)}`);
// Texte d'une fiche : lettres, chiffres et ponctuation simple, raccourci
const txt = (x, n = 40) => (typeof x === 'string' ? x.replace(/[^\w .+\-/()]/g, '').trim().slice(0, n) || null : null);
const CODE_RE = /^[A-Z0-9]{3}$/;
// Relevé repris d'une connexion précédente (état gardé de l'appli) : relu champ par champ
function keepDiag(d) {
  const out = { card: null, ecn: null, unknown: {}, na: {}, silent: {} };
  if (!d || typeof d !== 'object') return out;
  const n = (x) => (Number.isInteger(x) && x > 0 ? Math.min(x, 1e6) : 1);
  for (const k of ['unknown', 'na', 'silent']) {
    const src = d[k] && typeof d[k] === 'object' ? d[k] : {};
    for (const [c, e] of Object.entries(src).filter(([c, e]) => CODE_RE.test(c) && e && typeof e === 'object').slice(0, DIAG_MAX)) {
      out[k][c] = k === 'unknown' ? { n: n(e.n), v: typeof e.v === 'string' && (e.v === '' || SAMPLE_RE.test(e.v) || /^#\d{1,4}$/.test(e.v)) ? e.v : '' }
        : k === 'na' ? { n: n(e.n), sent: typeof e.sent === 'string' && /^[A-Z0-9]{3}[0-9A-Z+\-]{0,21}$/.test(e.sent) ? e.sent : null } : { n: n(e.n) };
    }
  }
  return out;
}

// Texte XML lisible : « Blu-ray &amp; DVD » s'affichait tel quel. En une passe : « &amp;lt; » reste « &lt; ».
const XML_CHARS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = (s) => String(s).replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (all, dec, hex, name) => {
  if (name) return XML_CHARS[name.toLowerCase()];
  const n = dec ? parseInt(dec, 10) : parseInt(hex, 16);
  return n >= 32 && n <= 0x10FFFF && !(n >= 0xD800 && n <= 0xDFFF) ? String.fromCodePoint(n) : all;
});

// Lecture de la fiche NRI (XML) : modèle, nom, version, zones, entrées, présélections.
function parseNri(xml) {
  const tag = (n) => unescapeXml((new RegExp(`<${n}>([^<]*)</${n}>`).exec(xml) || [])[1] || '') || null;
  const attrs = (s) => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], unescapeXml(m[2])]));
  const list = (n) => [...xml.matchAll(new RegExp(`<${n}\\s([^>]*?)/?>`, 'g'))].map((m) => attrs(m[1]));
  const zones = {}, scales = {}, announced = {};
  for (const z of list('zone')) {
    zones[z.id] = z.value === '1'; scales[z.id] = volScale(z);
    if (zones[z.id]) announced[z.id] = { volstep: z.volstep, volmax: z.volmax };   // tel qu'annoncé, pour le journal
  }
  const selectors = list('selector').filter((s) => s.value !== '0' && s.id).map((s) => ({ id: s.id.toUpperCase(), name: s.name, zone: parseInt(s.zone || '01', 16) }));
  const presets = list('preset').filter((p) => p.band && p.band !== '0').map((p) => ({ n: parseInt(p.id, 16), name: p.name || '' }));
  // Fiche pour les rapports : <controllist> est la liste des fonctions que l'ampli dit avoir (value 1 / 0)
  const controls = list('control').filter((c) => c.id);
  const opt = (c) => Object.fromEntries(['zone', 'min', 'max', 'step', 'code'].filter((k) => c[k] != null).map((k) => [k, txt(c[k], 12)]));
  const card = {
    brand: txt(tag('brand')), category: txt(tag('category')), year: txt(tag('year'), 8), model: txt(tag('model')), destination: txt(tag('destination'), 8),
    firmware: txt(tag('firmwareversion')),
    zones: list('zone').filter((z) => z.id).slice(0, 8).map((z) => ({ id: txt(z.id, 4), on: z.value === '1', volstep: txt(z.volstep, 4), volmax: txt(z.volmax, 4), name: txt(z.name, 16) })),
    selectors: selectors.slice(0, 60).map((x) => ({ id: txt(x.id, 4), zone: Number.isInteger(x.zone) ? x.zone : null })),
    presets: presets.length,
    controls: controls.slice(0, CONTROLS_MAX).map((c) => ({ id: txt(c.id), v: txt(c.value, 4), ...opt(c) })), controlsTotal: controls.length,
  };
  return { model: tag('model'), name: tag('friendlyname'), firmware: tag('firmwareversion'), zones, scales, announced, selectors, presets, card };
}

class EiscpBridge extends EventEmitter {
  // diag : relevé d'une connexion précédente au même ampli, repris (voir keepDiag)
  constructor(createRaw, host, port = EISCP_PORT, { diag = null, ceiling = (n) => n === '1' ? 161 : 81 } = {}) {
    super();
    this.ceiling = ceiling;
    this.diag = keepDiag(diag);
    this.silentMs = SILENT_MS;
    this.nriRetryMs = NRI_RETRY_MS; this.nriLeft = NRI_RETRIES;
    this.heardAt = {}; this.lastSent = {}; this.rawAsk = new Set();
    this.raw = createRaw(host, port);
    this.deframe = createDeframer();
    this.info = null; this.ready = false; this.closed = false; this.buf = '';
    this.st = { tunerFreq: null };
    this.counts = {};   // dernier compte de volume dit par l'ampli : MVL, ZVL, VL3
    this.pending = {};  // dernière consigne absolue envoyée, pas encore confirmée par un compte égal (voir volumeLimit)
    this.scaleEpoch = 0;   // change avec l'échelle de volume d'une zone (voir _out)
    // Dernière trame réellement reçue de l'ampli (0 : aucune). Les lignes produites par le pont (repère, E04, nom du
    // modèle par défaut…) n'en sont pas : une prise muette ne passe pas pour un ampli qui répond (voir Avr._onData).
    this.realAt = 0; this.openAt = 0;
    this.namesSent = new Set();   // entrées déjà nommées à l'appli (« RGB »), effacées si une fiche tardive les retire
    const raw = this.raw;
    if (raw.setEncoding) raw.setEncoding('latin1');
    raw.on('connect', () => {
      this.openAt = Date.now();
      raw.setKeepAlive?.(true, 10000);
      // L'en-tête TCP seul ne suffit pas. Si NRI reste muet, essayer PWR pendant le réveil.
      this.nriTimer = setTimeout(() => {
        if (this.closed || this.ready) return;
        if (this.realAt) return this._ready();
        this.emit('info', 'eiscpFirstFrame=none waitedMs=3000');
        this.probing = true;
        const probe = (left) => {
          if (this.ready || this.closed) return;
          if (!left) return this.destroy(new Error('Aucune réponse eISCP'));
          this.nriTimer = setTimeout(() => probe(left - 1), 4000);
          this._tx('PWRQSTN');
          if (left === 2 && !this.ready) this._tx('NRIQSTN');
        };
        probe(3);
      }, 3000);
      this._tx('NRIQSTN');
    });
    raw.on('data', (d) => this._rx(d));
    raw.on('timeout', () => this.emit('timeout'));
    raw.on('error', (e) => this.emit('error', e));
    raw.on('close', () => { this.closed = true; clearTimeout(this.nriTimer); clearTimeout(this.diagTimer); this.emit('close'); });
  }

  // Interface net.Socket utilisée par Avr
  setEncoding() {}
  setTimeout(ms) { this.raw.setTimeout?.(ms); }
  setKeepAlive() {}
  destroy(e) { this.closed = true; clearTimeout(this.nriTimer); clearTimeout(this.diagTimer); this.raw.destroy(e); }
  write(text) {
    this.buf += text;
    let i;
    while ((i = this.buf.search(/[\r\n]/)) >= 0) {
      const cmd = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (cmd) this._fromPioneer(cmd);
    }
  }

  _ready() {
    if (this.ready || this.closed) return;
    this.ready = true; clearTimeout(this.nriTimer);
    this.emit('connect');
    this._out([MARKER, ...this._zoneLines()]);
    this._note(this.info ? 'yes' : 'no');
    this._askNri();
  }
  // Entrées de chaque zone secondaire d'après les masques de la fiche (02 zone 2, 04 zone 3) : « EISCPZI2010206… »
  _zoneLines() {
    if (!this.info?.selectors?.length) return [];
    return [['2', 2], ['3', 4]].filter(([n]) => this._zone(n)).map(([n, bit]) => `EISCPZI${n}${Object.keys(this._inputs(bit)).sort().join('')}`);
  }
  _rgb(fn, name) { this.namesSent.add(fn); return `RGB${fn}0${oneLine(name)}`; }
  _tq() { return (this.info?.presets || []).filter((p) => p.n <= 45 && p.name).map((p) => { const pr = prsToPr(p.n); return `TQ${pr[0]}${+pr.slice(1)}"${oneLine(p.name).replace(/"/g, "'").slice(0, 32)}"`; }); }
  // Fiche arrivée après la connexion : l'appli tenait un modèle « eISCP », les entrées par défaut et les zones 1 et 2.
  // Identité, noms d'entrées (celles qui n'existent pas effacées), présélections, entrées par zone et zones réelles.
  _lateCard() {
    const i = this.info, names = this._inputs();
    const lines = [`RGD<${oneLine(i.model || PLACEHOLDER_MODEL)}/eISCP>`];
    if (i.firmware) lines.push(`SSI"${oneLine(i.firmware)}"`);
    if (i.name) lines.push(`SSO${oneLine(i.name)}`);
    for (const fn of [...this.namesSent]) if (!names[fn]) { this.namesSent.delete(fn); lines.push(`RGB${fn}0`); }
    for (const [fn, n] of Object.entries(names)) lines.push(this._rgb(fn, n));
    lines.push(...this._tq(), ...this._zoneLines());
    for (const n of ['2', '3']) if (!this._zone(n)) lines.push(`EISCPZ${n}-`);   // zone supposée qui n'existe pas
    this._out(lines);
    if (this._zone('2')) ['ZPWQSTN', 'ZMTQSTN', 'SLZQSTN', 'ZTNQSTN'].forEach((q) => this._tx(q));
    if (this._zone('3')) ['PW3QSTN', 'MT3QSTN', 'SL3QSTN'].forEach((q) => this._tx(q));
  }
  // Nouvelle question NRIQSTN tant que la fiche manque (NRI_RETRIES au plus) ; la fiche reçue passe par « late »
  _needsNri() {
    return !this.info || ['1', '2', '3'].some((n) => this.info.zones[n] && this._scale(n) === UNKNOWN_SCALE);
  }
  _askNri() {
    if (this.closed || !this._needsNri() || this.nriLeft <= 0) return;
    this.nriTimer = setTimeout(() => {
      if (this.closed || !this._needsNri()) return;
      this.nriLeft--; this._tx('NRIQSTN'); this._askNri();
    }, this.nriRetryMs);
    this.nriTimer.unref?.();
  }
  // Échelle de volume annoncée par l'ampli, zone par zone, notée au journal : un rapport dit ainsi ce que son modèle
  // annonce (aucune fiche connue pour certains), et qu'une échelle a été supposée faute de fiche. « ? » : absent ou illisible.
  _note(nri) {
    const a = this.info?.announced || {}, v = (x) => (/^\d{1,3}$/.test(x || '') ? x : '?');
    this.emit('info', [`eiscpNri=${nri}`, ...Object.keys(a).sort().flatMap((id) => [`volstep${id}=${v(a[id].volstep)}`, `volmax${id}=${v(a[id].volmax)}`])].join(' '));
  }
  _tx(body) {
    if (this.closed) return;
    const f = frame(`!1${body}\r`);
    this.raw.write(typeof Buffer !== 'undefined' ? Buffer.from(f, 'latin1') : f);
    const code = body.slice(0, 3), at = Date.now();
    this.lastSent[code] = body;
    // Question restée sans réponse : notée au bout de quelques secondes (rien de cet code reçu depuis)
    if (body.endsWith('QSTN')) {
      const t = setTimeout(() => {
        if (this.closed || (this.heardAt[code] || 0) >= at) return;
        this.rawAsk.delete(code);
        this._record('silent', code, {}, `eiscpSilent=${body}`);
      }, this.silentMs);
      t.unref?.();
    }
  }
  // Relevé du diagnostic : une entrée par code (DIAG_MAX au plus), une ligne au journal la première fois
  _record(kind, code, val, line) {
    const m = this.diag[kind];
    if (!m[code]) {
      if (Object.keys(m).length >= DIAG_MAX) return;
      m[code] = { ...val, n: 1 };
      this.emit('info', line);
      return this._diagChanged(true);
    }
    Object.assign(m[code], val); m[code].n++;
    this._diagChanged(false);
  }
  // L'appli est prévenue tout de suite d'une nouveauté ; d'un simple compte, au plus toutes les 5 s
  _diagChanged(now) {
    if (now) { clearTimeout(this.diagTimer); this.diagTimer = null; this.emit('diag'); return; }
    if (this.diagTimer) return;
    this.diagTimer = setTimeout(() => { this.diagTimer = null; if (!this.closed) this.emit('diag'); }, 5000);
    this.diagTimer.unref?.();
  }
  diagSnapshot() { return JSON.parse(JSON.stringify(this.diag)); }
  // Lignes rendues à l'appli au tour suivant, dans l'ordre. Volume converti avec une échelle remplacée depuis (fiche
  // corrigée dans le même paquet que le compte) : écarté, il est relu. Annoncé, il ressortait 20 dB plus fort d'un preset.
  _out(lines) {
    if (!lines.length) return;
    const epoch = this.scaleEpoch;
    setTimeout(() => {
      if (this.closed) return;
      const keep = epoch === this.scaleEpoch ? lines : lines.filter((l) => !VOLUME_LINE.test(l));
      if (keep.length) this.emit('data', keep.map((l) => l + '\r\n').join(''));
    }, 0);
  }
  _zone(n) { return !this.info || !Object.keys(this.info.zones).length ? n === '1' || n === '2' : !!this.info.zones[n]; }
  _scale(n) { return this.info?.scales?.[n] || UNKNOWN_SCALE; }
  // Le dernier compte brut borne le prochain pas, même quand son échelle reste inconnue ; une consigne absolue envoyée
  // depuis peu, pas encore confirmée, aussi (l'écho d'un preset réglé à la limite n'était pas encore arrivé). Aucun compte
  // reçu sur cette liaison : inconnu, même avec une consigne envoyée (refusée, elle laissait croire l'ampli plus bas).
  volumeLimit(n) {
    const code = { 1: 'MVL', 2: 'ZVL', 3: 'VL3' }[n];
    if (this.counts[code] == null) return null;
    const p = this.pending[code], sent = p && Date.now() - p.at < PENDING_MS ? p.n : -1;
    const sc = this._scale(n), max = this.ceiling(n);
    return Math.max(this.counts[code], sent) >= parseInt(n === '1' ? volToMvl(sc, max) : zoneToZvl(sc, max), 16);
  }
  _txVolume(code, hex) {
    this.pending[code] = { n: parseInt(hex, 16), at: Date.now() };
    this._tx(code + hex);
  }
  _upHeld(n, code) {
    if (this.volumeLimit(n) === false) return false;
    this._tx(code + 'QSTN');
    return true;
  }

  // Entrées disponibles : celles de la fiche NRI pour la zone donnée (masque 01 principale, 02 zone 2, 04 zone 3)
  _inputs(zoneBit = 1) {
    const sel = this.info?.selectors?.length ? this.info.selectors : Object.keys(SLI_NAMES).filter((s) => !['24', '25', '00', '04', '05', '20', '27', '28', '2A', '2D', '2F', '30', '33', '55', '56', '57'].includes(s)).map((id) => ({ id, name: SLI_NAMES[id], zone: 7 }));
    const out = {};
    for (const s of sel) {
      const fn = SLI_TO_FN[s.id];
      if (fn && (s.zone & zoneBit) && !out[fn]) out[fn] = (s.id === '24' || s.id === '25') ? 'TUNER' : s.name || SLI_NAMES[s.id];
    }
    return out;
  }

  /* --- appli → ampli --- */
  _fromPioneer(c) {
    const tx = (...cmds) => cmds.forEach((x) => this._tx(x));
    const local = (...lines) => this._out(lines);
    const no = () => local('E04');
    let m;
    const QUERIES = {
      '?P': 'PWRQSTN', '?V': 'MVLQSTN', '?M': 'AMTQSTN', '?F': 'SLIQSTN', '?S': 'LMDQSTN', '?BA': 'TFRQSTN', '?TR': 'TFRQSTN',
      '?FR': 'TUNQSTN', '?PR': 'PRSQSTN', '?AST': 'IFAQSTN', '?VST': 'IFVQSTN',
      '?AP': this._zone('2') && 'ZPWQSTN', '?ZV': this._zone('2') && 'ZVLQSTN', '?Z2M': this._zone('2') && 'ZMTQSTN', '?ZS': this._zone('2') && 'SLZQSTN',
      '?ZGA': this._zone('2') && 'ZTNQSTN', '?ZGB': this._zone('2') && 'ZTNQSTN', '?ZGC': this._zone('2') && 'ZTNQSTN',
      '?BP': this._zone('3') && 'PW3QSTN', '?YV': this._zone('3') && 'VL3QSTN', '?Z3M': this._zone('3') && 'MT3QSTN', '?ZT': this._zone('3') && 'SL3QSTN',
    };
    if (c in QUERIES) return QUERIES[c] ? tx(QUERIES[c]) : no();
    // Question eISCP posée telle quelle (vérification pilotée par le site) : « ?E_DIM » → « DIMQSTN ». Une question
    // seulement, jamais une valeur ; jamais la fiche NRI (elle contient le nom, la MAC et le numéro de série).
    if ((m = /^\?E_([A-Z0-9]{3})$/.exec(c)) && m[1] !== 'NRI') { this.rawAsk.add(m[1]); return tx(`${m[1]}QSTN`); }
    if (c.startsWith('?E_')) return no();
    switch (c) {
      case '?RGD': return local(`RGD<${this.info?.model || PLACEHOLDER_MODEL}/eISCP>`);
      case '?SSI': return this.info?.firmware ? local(`SSI"${this.info.firmware}"`) : no();
      case '?SSO': return this.info?.name ? local(`SSO${this.info.name}`) : no();
      case '?TO': return local('TO1');            // pas d'interrupteur de tonalité en eISCP : toujours active
      case '?FL': return local(`FL02${hexText(this.st.title || this.st.inputName || '')}`);
      case '?TQ': return local(...this._tq());
      case 'PO': return tx('PWR01');
      case 'PF': return tx('PWR00');
      case 'MO': return tx('AMT01');
      case 'MF': return tx('AMT00');
      case 'VU': return this._upHeld('1', 'MVL') ? undefined : tx('MVLUP');
      case 'VD': return tx('MVLDOWN');
      case 'APO': return tx('ZPW01');
      case 'APF': return tx('ZPW00');
      case 'Z2MO': return tx('ZMT01');
      case 'Z2MF': return tx('ZMT00');
      case 'ZU': return this._upHeld('2', 'ZVL') ? undefined : tx('ZVLUP');
      case 'ZD': return tx('ZVLDOWN');
      case 'BPO': return tx('PW301');
      case 'BPF': return tx('PW300');
      case 'Z3MO': return tx('MT301');
      case 'Z3MF': return tx('MT300');
      case 'YU': return this._upHeld('3', 'VL3') ? undefined : tx('VL3UP');
      case 'YD': return tx('VL3DOWN');
      case 'BI': return tx('TFRBUP');     // BI/BD : graves +/−, TI/TD : aigus +/− (même sens que l'appli)
      case 'BD': return tx('TFRBDOWN');
      case 'TI': return tx('TFRTUP');
      case 'TD': return tx('TFRTDOWN');
      case 'TFI': return tx('TUNUP');
      case 'TFD': return tx('TUNDOWN');
      case 'TPI': return tx('PRSUP');
      case 'TPD': return tx('PRSDOWN');
      case '00TN': return tx('SLI24');
      case '01TN': return tx('SLI25');
      case 'TAC': return tx('TUNDIRECT');
      // Télécommande : navigation dans les menus de l'ampli
      case 'CUP': return tx('OSDUP');
      case 'CDN': return tx('OSDDOWN');
      case 'CLE': return tx('OSDLEFT');
      case 'CRI': return tx('OSDRIGHT');
      case 'CEN': return tx('OSDENTER');
      case 'CRT': return tx('OSDEXIT');
      case 'HM': return tx('OSDHOME');
      case '1TO': case '0TO': return local('TO1');
      // Pas d'interrupteur de tonalité de zone 2 en eISCP : « ZGA1 » n'est dit qu'après une réponse ZTN réelle (_toPioneer)
      case '1ZGA': case '0ZGA': return no();
      default: break;
    }
    if ((m = /^\?RGB(\d{2})$/.exec(c))) { const n = this._inputs()[m[1]]; return local(n ? this._rgb(m[1], n) : 'E06'); }
    if ((m = /^(\d{3})VL$/.exec(c))) return this._txVolume('MVL', volToMvl(this._scale('1'), Math.min(+m[1], this.ceiling('1'))));
    if ((m = /^(\d{2})ZV$/.exec(c))) return this._txVolume('ZVL', zoneToZvl(this._scale('2'), Math.min(+m[1], this.ceiling('2'))));
    if ((m = /^(\d{2})YV$/.exec(c))) return this._txVolume('VL3', zoneToZvl(this._scale('3'), Math.min(+m[1], this.ceiling('3'))));
    if ((m = /^(\d{2})FN$/.exec(c))) return FN_TO_SLI[m[1]] ? tx(`SLI${FN_TO_SLI[m[1]]}`) : local('E06');
    if ((m = /^(\d{2})ZS$/.exec(c))) return FN_TO_SLI[m[1]] ? tx(`SLZ${FN_TO_SLI[m[1]]}`) : local('E06');
    if ((m = /^(\d{2})ZT$/.exec(c))) return FN_TO_SLI[m[1]] ? tx(`SL3${FN_TO_SLI[m[1]]}`) : local('E06');
    if ((m = /^(\d{4})SR$/.exec(c))) { const l = srToLmd(m[1]); return l ? tx(`LMD${l}`) : local('E06'); }
    if ((m = /^(\d{2})(BA|TR)$/.exec(c))) return tx(`TFR${m[2] === 'BA' ? 'B' : 'T'}${toneStr(clamp(6 - +m[1], -6, 6))}`);
    if ((m = /^(\d{2})(ZGB|ZGC)$/.exec(c))) return tx(`ZTN${m[2] === 'ZGB' ? 'B' : 'T'}${toneStr(zoneToneDb(+m[1]))}`);
    if ((m = /^([A-G])(\d{2})PR$/.exec(c))) return tx(`PRS${prToPrs(m[1], +m[2])}`);
    if ((m = /^(\d)TP$/.exec(c))) return tx(`TUN${m[1]}`);
    if ((m = /^(\d{2})(NW|IP|BT)$/.exec(c))) { const a = NTC[m[2]][+m[1]]; return a ? tx(`NTC${a}`) : no(); }
    return no();
  }

  /* --- ampli → appli --- */
  _rx(chunk) {
    if (this.closed) return;
    for (const body of this.deframe(chunk)) {
      const code = body.slice(0, 3), v = body.slice(3), now = Date.now();
      if (!CODE_RE.test(code) || !v || v === 'QSTN') continue;
      if (!this.ready && !KNOWN_CODES.has(code)) continue;
      if (code === 'PWR' && !/^(?:00|01|N\/A)$/.test(v)) continue;
      // Délai de la première trame réelle depuis l'ouverture de la prise, pour les rapports (ampli lent à répondre)
      if (!this.realAt) this.emit('info', `eiscpFirstFrameMs=${this.openAt ? now - this.openAt : 0} code=${CODE_RE.test(code) ? code : '?'}`);
      this.realAt = now;
      this.heardAt[code] = now;
      if (code === 'NRI') {
        // Une réponse indisponible ne doit ni écraser une fiche valide ni arrêter les relances.
        if (v === 'N/A' || !/<device(?:\s|>)/i.test(v) || !/<\/device>/i.test(v)) {
          this._ready();
          continue;
        }
        const late = this.ready;
        const previous = this.info;
        const before = ['1', '2', '3'].map((n) => this._scale(n));
        let read = true;
        try { this.info = parseNri(utf8(v)); } catch { read = false; /* fiche illisible : valeurs par défaut */ }
        if (read && late) {
          // Un volume lu avant un changement de pas ne doit pas être repris pendant la relecture.
          for (const [i, sc] of before.entries()) {
            const next = this._scale(String(i + 1));
            if (sc.db !== next.db || sc.max !== next.max) { this.scaleEpoch++; this.emit('info', `eiscpScale zone=${i + 1} db=${next.db}`); this.emit('scaleChanged', String(i + 1)); }
          }
        }
        if (read) { this.diag.card = this.info.card; this._diagChanged(true); }
        this._ready();
        // Fiche arrivée après les 3 s : les volumes, tus jusque-là (échelle seulement supposée), sont redemandés et annoncés ;
        // identité, entrées et zones sont redites (voir _lateCard)
        if (late && read && JSON.stringify(previous) !== JSON.stringify(this.info)) {
          this._note('late');
          this._tx('MVLQSTN');
          if (this._zone('2')) this._tx('ZVLQSTN');
          if (this._zone('3')) this._tx('VL3QSTN');
          this._lateCard();
        }
        continue;
      }
      if (!this.ready && this.probing) this._ready();
      if (!this.ready) continue;
      // Réponse à une question eISCP brute : rendue à l'appli (trace, rapport) sous la forme « E_DIM01 »
      const raw = this.rawAsk.delete(code) ? [`E_${code}${v === 'N/A' ? 'N/A' : sample(code, v)}`] : [];
      if (v === 'N/A') {
        this._record('na', code, { sent: this.lastSent[code] || null }, `eiscpNA=${this.lastSent[code] || code}`);
        // Question brute : sa réponse suffit, pas de refus « E02 » attribué à une commande de l'appli
        if (raw.length) { this._out(raw); continue; }
      } else if (!KNOWN_CODES.has(code) && CODE_RE.test(code)) {
        const sv = sample(code, v);
        this._record('unknown', code, { v: sv }, `eiscpUnknown=${code}${sv}`);
      } else if (code === 'ECN') {
        // Modèle / port / région ; le dernier champ (identifiant, souvent la MAC) n'est pas gardé
        const p = v.split('/');
        this.diag.ecn = { model: txt(p[0]), port: txt(p[1], 6), region: txt(p[2], 4) };
        this._diagChanged(true);
      }
      this._out([...raw, ...this._toPioneer(code, v)]);
    }
  }

  _toPioneer(code, v) {
    // Signal reçu (demandé par le propriétaire d'un VSX-935). Champs séparés par des virgules, dans l'ordre de la
    // documentation ISCP d'Onkyo : IFA = borne, format, fréquence, canaux reçus, mode d'écoute, canaux de sortie ;
    // IFV = borne, résolution, couleurs… Information seulement : « N/A » efface l'affichage, ce n'est pas un refus.
    if (code === 'IFA' || code === 'IFV') {
      if (v !== 'N/A') this.signalKnown = true;   // relu ensuite régulièrement (voir Avr._watchdog)
      const p = v === 'N/A' ? [] : v.split(',').map((x) => x.replace(/[^\w .:+\-/()]/g, '').replace(/\s+/g, ' ').trim().slice(0, 32));
      return [code === 'IFA' ? `EISCPSA|${p.slice(1, 4).join('|')}` : `EISCPSV|${p[1] || ''}`];
    }
    if (v === 'N/A') {
      // Volume refusé : dit à l'appli avec sa zone (l'erreur seule ne dit pas à quelle commande elle répond)
      const zone = { MVL: '1', ZVL: '2', VL3: '3' }[code];
      if (zone) this.emit('volumeRefused', zone);
      return ['E02'];   // commande indisponible pour l'instant (ou sur ce modèle)
    }
    // Volume sans fiche lue : l'échelle n'est que supposée (1 dB par pas). Annoncé ainsi, un volume gardé dans un preset
    // ressortait, la fiche arrivée en retard (0,5 dB par pas), au double du compte capté : 20 dB plus fort. Il reste donc
    // inconnu de l'appli (« + » / « − » marchent, un preset ne garde pas de volume) jusqu'à la fiche, qui le fait relire.
    if ((code === 'MVL' || code === 'ZVL' || code === 'VL3') && /^[0-9A-F]{2}$/.test(v)) {
      this.counts[code] = parseInt(v, 16);
      if (this.pending[code]?.n === this.counts[code]) delete this.pending[code];
      // Écho reçu mais tu : l'appli le sait quand même, pour laisser partir le « + » suivant (un seul sans écho à la fois)
      const zone = code === 'MVL' ? '1' : code === 'ZVL' ? '2' : '3';
      if (this._scale(zone) === UNKNOWN_SCALE) { this.emit('hiddenVolume', zone); return []; }
    }
    const b01 = (x) => (x === '01' ? '0' : '1');   // Pioneer : 0 = marche / sourdine active
    switch (code) {
      case 'PWR': return [`PWR${b01(v)}`];
      case 'AMT': return [`MUT${b01(v)}`];
      case 'MVL': return /^[0-9A-F]{2}$/.test(v) ? [`VOL${pad(mvlToVol(this._scale('1'), v), 3)}`] : [];
      case 'ZPW': return [`APR${b01(v)}`];
      case 'ZMT': return [`Z2MUT${b01(v)}`];
      case 'ZVL': return /^[0-9A-F]{2}$/.test(v) ? [`ZV${pad(zvlToZone(this._scale('2'), v), 2)}`] : [];
      case 'PW3': return [`BPR${b01(v)}`];
      case 'MT3': return [`Z3MUT${b01(v)}`];
      case 'VL3': return /^[0-9A-F]{2}$/.test(v) ? [`YV${pad(zvlToZone(this._scale('3'), v), 2)}`] : [];
      case 'SLI': case 'SLZ': case 'SL3': {
        const fn = SLI_TO_FN[v.toUpperCase()];
        if (!fn) return [];
        const out = [code === 'SLI' ? `FN${fn}` : code === 'SLZ' ? `Z2F${fn}` : `Z3F${fn}`];
        if (code === 'SLI') {
          this.st.inputName = this._inputs()[fn] || SLI_NAMES[v.toUpperCase()] || ''; this.st.title = null;
          out.push(`FL02${hexText(this.st.inputName)}`);
          if (fn === '02') this._tx('TUNQSTN');
        }
        return out;
      }
      case 'LMD': return /^[0-9A-F]{2}$/i.test(v) ? [`SR${lmdToSr(v)}`] : [];
      case 'TFR': case 'ZTN': {
        const m = /^B([+-][0-9A-F]|00)T([+-][0-9A-F]|00)$/i.exec(v);
        if (!m) return [];
        const c = (db) => pad(6 - clamp(db, -6, 6), 2);
        // Zone 2 : tonalité réellement lue, donc présente (« ZGA1 »), sur l'échelle récente (voir zoneToneDb)
        return code === 'TFR' ? [`BA${c(toneVal(m[1]))}`, `TR${c(toneVal(m[2]))}`] : ['ZGA1', `ZGB${zoneToneCode(toneVal(m[1]))}`, `ZGC${zoneToneCode(toneVal(m[2]))}`];
      }
      case 'TUN': {
        if (!/^\d{5}$/.test(v)) return [];
        return [+v >= 2000 ? `FRF${v}` : `FRA${v}`];
      }
      case 'PRS': return /^[0-9A-F]{2}$/i.test(v) && parseInt(v, 16) > 0 ? [`PR${prsToPr(parseInt(v, 16))}`] : [];
      case 'NTI': { this.st.title = utf8(v); return [`FL02${hexText(this.st.title)}`]; }
      default: return [];
    }
  }
}

module.exports = { EISCP_PORT, MARKER, PLACEHOLDER_MODEL, EiscpBridge, frame, createDeframer, parseNri, unescapeXml, volScale, zvlToZone, zoneToZvl, SLI_TO_FN, SLI_NAMES, lmdToSr, toLatin1, utf8, zoneToneDb, zoneToneCode };
