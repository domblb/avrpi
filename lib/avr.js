'use strict';
const { EventEmitter } = require('node:events');
const { QUERIES, INPUT_NAME_QUERIES, TUNER_NAME_QUERY, SSC_ITEMS, PARAMS, CLV_CODES, newState, parseLine, applyEvent } = require('./protocol');


// Socket TCP par défaut (Node). L'application Android injecte un socket natif de même interface :
// setEncoding, setTimeout, write, destroy et les événements connect / data / timeout / error / close.
const { EiscpBridge, EISCP_PORT, PLACEHOLDER_MODEL } = require('./eiscp');
const nodeSocket =(host, port) => require('node:net').createConnection({ host, port });

// Commandes qu'on peut renvoyer sans effet de bord (consigne de valeur "nnnXX", marche/arrêt, sourdine) ;
// pas les bascules ni les pas (VU, VD, MZ, 9xxx = « suivant »…).
// La forme « chiffres + lettres » ne suffit pas : c'est aussi celle des touches (« 13NW » = piste suivante, « 5TP » =
// chiffre du tuner), qui étaient renvoyées deux à trois fois faute de réponse reprenant leur code. Seules les
// consignes connues comptent.
const SETPOINTS = new Set(['VL', 'FN', 'SR', 'ZV', 'ZS', 'YV', 'ZT', 'HZV', 'ZEA', 'TO', 'BA', 'TR', 'SPK', 'ZGA', 'ZGB', 'ZGC', 'ILV', 'SSC', ...Object.keys(PARAMS)]);
// Tonalité, graves, aigus : réglés au curseur, une valeur en chasse une autre (voir send)
const TONE_WRITE = /^\d+(TO|BA|TR)$/;
const MODE_WRITE = /^\d{4}SR$/;
// Volume d'une zone en valeur absolue : son silence est dit après les relances (voir _expectReply)
const ZONE_VOLUME = /^\d{2}(ZV|YV|HZV)$/;
const setpointCode = (cmd) => { const m = /^\d+([A-Z]+)$/.exec(cmd); return m && !/^9+[A-Z]/.test(cmd) && (SETPOINTS.has(m[1]) || /^VT[B-T]$/.test(m[1])) ? m[1] : null; };
// Niveau d'une enceinte (CLV) : code canal de 3 caractères, chiffres compris (« SW2 », 2e caisson), comme le lit
// protocol.js. Écrit « [A-Z_]{3} », SW2 n'était ni relu, ni relancé, ni retenu : sa remise Solo échouait toujours.
const CLV_WRITE = /^([A-Z][A-Z0-9_]{2})(\d{2})CLV$/, CLV_ASK = /^\?([A-Z][A-Z0-9_]{2})CLV$/;
const idempotent = (cmd) => !!setpointCode(cmd) || CLV_WRITE.test(cmd) || /^(PO|PF|MO|MF|APO|APF|BPO|BPF|ZEO|ZEF|Z2MO|Z2MF|Z3MO|Z3MF|HZMO|HZMF)$/.test(cmd);
// Réglage visé par une commande, sans sa valeur (« 131VL » et « 101VL » visent le même)
// Marche et arrêt d'un même réglage (PO/PF, MO/MF, APO/APF…) visent le même : un contre-ordre remplace l'ordre précédent,
// qui ne doit plus être renvoyé (relevé sur un SC-2023 : « PF » reparti 170 ms après « PO »).
const ON_OFF = /^(P|M|AP|BP|ZE|Z2M|Z3M|HZM)[OF]$/;
const keyOf = (cmd) => { const m = ON_OFF.exec(cmd); return m ? `${m[1]}O` : cmd.replace(/\d+/g, ''); };
// État de marche demandé par une commande
const POWER_WANTED = { PO: true, PF: false };
// Sans aucune réponse dans ce délai, une consigne est considérée comme perdue (ampli occupé à afficher un autre
// réglage : constaté sur un VSX-921, un niveau de canal envoyé juste après Dialog Enhancement était ignoré).
const LOST_MS = 1200;
// Temps laissé à l'ampli pour répondre à « ?P » quand la liaison semble morte
const PROBE_MS = 10000;
// Des commandes partent et plus un octet ne revient depuis ce délai : « ?P » est posé sans attendre (liaison morte
// pendant la lecture des réglages : 235 questions envoyées dans le vide à un VSX-828).
const SILENT_MS = 3000;
// Certains amplis coupent leur réseau une à deux minutes et demie après l'allumage (relevé sur un VSX-828 sorti de la
// veille réseau) : une coupure dans les 90 s qui suivent « allumer » ouvre une fenêtre de 3 min où l'on retente à
// intervalle court, et où l'écran l'annonce comme un redémarrage plutôt qu'une panne.
const REBOOT_AFTER_MS = 90000, REBOOT_WINDOW_MS = 180000;
// Ampli mis en veille qui quitte le réseau peu après (relevé sur un VSX-1122, dont la veille réseau ne se lit pas :
// injoignable une minute après « éteindre ») : sa veille réseau est sans doute désactivée. Une coupure dans ce délai
// après la mise en veille est annoncée ainsi, pas comme une panne, tant que la veille réseau n'est pas connue active.
const STANDBY_DROP_MS = 600000;
// Juste après « allumer », un refus « E02 » est celui d'un ampli qui démarre : la consigne est reposée (voir _onError)
const AWAKE_MS = 15000;
// Marche et arrêt (zone principale et zones), et mode de fonctionnement (Basic / Expert) : toujours utiles, même en veille
const KEEP_ASLEEP = /^(PO|PF|APO|APF|BPO|BPF|ZEO|ZEF|\d+SSA)$/;
// Consignes propres à une zone : utiles tant que cette zone est allumée, même zone principale en veille
const ZONE_CMDS = [[/^(\d+(ZV|ZS|ZG[ABC])|Z2M[OF])$/, 'z2'], [/^(\d+(YV|ZT)|Z3M[OF])$/, 'z3'], [/^(\d+(HZV|ZEA)|HZM[OF])$/, 'hdz']];
// Allumage d'une zone : ses consignes refusées pendant qu'elle démarre sont reposées (voir _asleepFor)
const ZONE_ON = { APO: 'z2', BPO: 'z3', ZEO: 'hdz' };
// Réglages audio refusés en mode de fonctionnement Basic (« SSA2 », relevé sur un VSX-923 : graves, tonalité, niveaux)
const AUDIO_GROUPS = new Set(['dialogue', 'espace', 'synchro', 'correction', 'signal']);
const basicAudio = (cmd) => { const c = CLV_WRITE.test(cmd) ? 'CLV' : setpointCode(cmd); return !!c && (['TO', 'BA', 'TR', 'ILV', 'CLV'].includes(c) || AUDIO_GROUPS.has(PARAMS[c]?.group)); };
// Un réglage audio (ATH, ATM…) ouvre sur l'ampli le menu des paramètres audio, annoncé par « APA » ; tant qu'il reste
// affiché (une dizaine de secondes), les niveaux de canal sont ignorés sans réponse (constaté sur un VSX-921).
const APA_MS = 10500, LEVEL_WRITE = /^([A-Z][A-Z0-9_]{2}\d{2}CLV|\d+ILV)$/;
// Menu de réglage de l'ampli ouvert sur son afficheur (« FL03… », relevé sur un SC-LX87 resté vingt minutes dans
// System Setup › Input Setup) : il refuse alors graves, tonalité, égaliseur, niveaux et mode d'écoute (« E02 »), le volume
// passe. Reconnu à une entrée numérotée du menu (« 4b.Input Setup », « 4f3.Remote », « 1.MCACC PRO »), ou à un même texte
// « 03 » resté affiché plus de MENU_MS : un réglage montré après une consigne (« TONE ON », niveau d'enceinte) s'efface en
// une dizaine de secondes, et « APA » l'annonce. Un refus menu ouvert n'est pas renvoyé : rien ne changera avant sa fermeture.
const MENU_MS = 12000, SETUP_ENTRY = /^\d[a-z\d]*\.\S/i;
// Début de la réponse quand elle ne reprend pas le code de la commande
const ECHO = { VL: 'VOL', HZV: 'XV', PO: 'PWR', PF: 'PWR', MO: 'MUT', MF: 'MUT', Z2MO: 'Z2MUT', Z2MF: 'Z2MUT', Z3MO: 'Z3MUT', Z3MF: 'Z3MUT', HZMO: 'HZMUT', HZMF: 'HZMUT', APO: 'APR', APF: 'APR', BPO: 'BPR', BPF: 'BPR', ZEO: 'ZEP', ZEF: 'ZEP', ZS: 'Z2F', ZT: 'Z3F', ZEA: 'ZEA', FN: 'FN', SR: 'SR', TO: 'TO', BA: 'BA', TR: 'TR' };
const WATCH_MS = 15000, IDLE_MS = 60000;
// Fin de lecture complète : la liaison doit avoir parlé après la dernière question (sinon « ?P » lui est posé) avant
// que la lecture soit tenue pour faite et gardée. Une liaison morte sans être fermée (Wi-Fi qui décroche) avalait
// sinon des dizaines de questions, et la lecture trouée était gardée un jour entier (niveaux d'un VSX-923 jamais lus).
// ANSWER_GRACE_MS : une question partie depuis moins longtemps que cela avant la dernière ligne reçue n'a peut-être
// pas eu sa réponse ; elle est reposée à la reprise.
const END_MS = 400, ANSWER_GRACE_MS = 1000;
// Ampli qui ne répond pas encore juste après la connexion (relevé sur un VSX-921 : 31 questions sans réponse, d'où une
// zone 2, un égaliseur et un volume inconnus) : tant qu'il n'a rien dit, seule la première question est reposée, ce
// nombre de fois au plus (environ 21 s pour couvrir les 18,26 s du SC-LX58), au lieu de dérouler toute la lecture dans le vide. Passé ce délai la lecture
// part quand même ; elle est reprise du début dès que l'ampli se met à répondre.
const HELLO_MAX = 31;
// Un pair qui répond, mais jamais par une ligne du protocole (invite de connexion d'une box, d'un NAS…), n'est pas un
// récepteur : après ce nombre de « ?P » la liaison est abandonnée, la lecture complète ne lui est pas envoyée.
const FOREIGN_HELLOS = 3, NOT_AVR = 'not a Pioneer receiver';
// Ligne plus longue que tout ce qu'un récepteur envoie : le reste en attente est jeté
const BUF_MAX = 8192;
// Une question de fond attend sa réponse au plus ce délai avant qu'une commande de l'utilisateur soit écrite : une
// erreur arrivée en retard serait sinon attribuée à cette commande (2,5 % des réponses dépassent le délai habituel).
const LOW_ANSWER_MS = 250;
// Silence avant et après une consigne de volume reposée pour confirmation (voir _onError)
const QUIET_MS = 300;
// Rythme des questions de fond réglé sur l'ampli : si plus de deux questions attendent encore leur réponse au moment
// d'en écrire une autre (relevé sur un SC-LX87 : réponses en 80 à 100 ms pour un écart de 80 ms), l'écart grandit de
// LOW_STEP_MS, jusqu'à LOW_EXTRA_MAX de plus ; il redescend d'1 ms par réponse arrivée alors que plus rien n'attend.
// Une question que l'ampli ignore n'est pas une réponse en retard (un VSX-921 en laisse plusieurs sans aucune ligne) :
// elle est soldée dès qu'arrive la réponse à une question plus récente, reconnue à ses premières lettres (l'ampli répond
// dans l'ordre), et au plus tard après LOW_SILENT_MS. Une ligne non reconnue (E04, R…) solde la plus ancienne.
// « ?FL » ne compte pas : sa réponse ne se distingue pas de l'afficheur, qui parle tout seul.
const LOW_STEP_MS = 20, LOW_EXTRA_MAX = 220, LOW_SILENT_MS = 400;
// Début de la réponse à une question quand il ne reprend pas ses lettres
const ASK_ECHO = { P: 'PWR', V: 'VOL', M: 'MUT', F: 'FN', S: 'SR', L: 'LM', AP: 'APR', BP: 'BPR', ZS: 'Z2F', ZT: 'Z3F', Z2M: 'Z2MUT', Z3M: 'Z3MUT', HZM: 'HZMUT', HZV: 'XV' };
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
// Reconnexion au même ampli (coupure, téléphone sorti de veille) : seulement ce qui a pu changer entre-temps, et que
// cet ampli possède. Les noms d'entrées, niveaux d'enceintes, réglages vidéo et système, déjà lus, ne bougent pas.
// Une entrée changée entre-temps relance d'elle-même la relecture du mode, du signal et de la vidéo (AFTER_INPUT) ;
// l'allumage, celle de l'état complet (AFTER_POWER_ON). Zones : seulement celles que l'ampli a déclarées.
function quickQueries(s) {
  const q = ['?P'];
  if (s.power !== false) q.push('?V', '?M', '?F', '?S', '?FL');
  if (s.z2?.power != null) q.push('?AP', ...(s.z2.power ? ['?ZV', '?Z2M', '?ZS'] : []));
  if (s.z3?.power != null) q.push('?BP', ...(s.z3.power ? ['?YV', '?Z3M', '?ZT'] : []));
  if (s.hdz?.power != null) q.push('?ZEP', ...(s.hdz.power ? ['?HZV', '?HZM', '?ZEA'] : []));
  if (s.power !== false && s.input === '02') q.push('?FR', '?PR');
  if (s.power !== false && s.protocol === 'eiscp') q.push('?AST', '?VST');   // signal reçu : a pu changer entre-temps
  // Niveaux des enceintes et égaliseur : l'appli les réécrit à partir de ce qu'elle a en mémoire (un bloc entier sur les
  // VSX-921/1021). Réglés entre-temps sur l'ampli (calibrage MCACC refait, télécommande), ils étaient écrasés par les
  // anciennes valeurs à la première enceinte bougée. Ils sont donc relus à chaque connexion.
  if (s.power !== false) {
    // Par enceinte : toutes les questions, pour retrouver aussi un niveau dont la réponse s'était perdue
    if (s.levelsMode === 'CLV') q.push(...Object.values(CLV_CODES).map((c) => `?${c}CLV`));
    else if (s.levels) q.push('?ILV');
    if (s.eq) q.push('?ATB');
  }
  return q;
}
// Volumes d'une connexion précédente : inconnus tant que l'ampli ne les a pas redits. Celui d'une zone aussi : éteinte
// avant la coupure et rallumée entre-temps, elle gardait à l'écran son ancien volume, et un preset qui la montait de
// 50 dB passait pour une hausse de 5 dB. La sourdine aussi : gardée « non » alors que l'ampli avait été mis en sourdine
// entre-temps, un preset qui la retire envoyait « MF » sans attendre son volume (le son revenait à l'ancien niveau).
// Retourne vrai si quelque chose a été oublié.
const ZONE_AFTER_ON = { 'z2.power': ['?ZV', '?Z2M', '?ZS'], 'z3.power': ['?YV', '?Z3M', '?ZT'], 'hdz.power': ['?HZV', '?HZM', '?ZEA'] };
// Délai avant de redemander le volume d'une zone qui vient de s'allumer et ne l'a pas dit (voir _zoneVolumeAgain)
const ZONE_AGAIN_MS = 2000;
function forgetVolumes(s) {
  let forgot = s.volume != null || s.mute != null;
  s.volume = null; s.mute = null;
  for (const z of ['z2', 'z3', 'hdz']) if (s[z]?.volume != null) { s[z].volume = null; forgot = true; }
  return forgot;
}
// Tout ce que pose une lecture complète, dans l'ordre (vérification de compatibilité)
const FULL_QUERIES = [...new Set([...QUERIES, ...INPUT_NAME_QUERIES, TUNER_NAME_QUERY, ...SSC_ITEMS.map((i) => `?SSC${i}`), ...PROBE_QUERIES])];
const LIMITED_AFTER = 4;
// Appareil de la même famille qui se tait au lieu de dire « R » (micro-chaîne réseau XC-HM72, rapports du 19 décembre :
// marche, volume, sourdine, entrée et modèle répondent, rien d'autre, ni « R » ni « E04 ») : autant de questions de la
// lecture initiale restées sans aucune réponse d'affilée, puis l'ampli qui répond à « ?P » (la liaison est donc vivante).
// Un ampli complet répond toujours dans l'ordre : ses réponses en retard arrivent avant celle de « ?P ».
const LIMITED_SILENT = 20;
// Modèles connus pour refuser le volume absolu (aiopioneer pour le VSX-S510, propriétaires de VSX-528 sur le forum
// Domoticz : « 060VL » y reçoit un simple « R » ; même constat mesuré sur un VSX-827 ; le VSX-828 partage leur châssis).
// Les autres sont détectés à l'usage.
// Même famille, années 2012 et 2013, avec leurs versions américaines (VSX-822/1022, VSX-823/1023) et Elite (VSX-42 et
// VSX-43, les mêmes appareils). Année 2014 : VSX-529 et VSX-824, dont les rapports montrent chaque « nnnVL » accusé « R »
// sans effet. Un autre modèle qui refuse le volume absolu est de toute façon reconnu à l'usage.
const STEP_ONLY_MODELS = /^VSX-(S510|527|827|822|1022|42|528|828|823|1023|43|529|824)\b/;
const VOLUME_STEPS = [
  { re: /^(\d{3})VL$/, up: 'VU', down: 'VD', path: 'volume', current: (s) => s.volume },
  { re: /^(\d{2})ZV$/, up: 'ZU', down: 'ZD', path: 'z2.volume', current: (s) => s.z2?.volume },
  { re: /^(\d{2})YV$/, up: 'YU', down: 'YD', path: 'z3.volume', current: (s) => s.z3?.volume },
  { re: /^(\d{2})HZV$/, up: 'HZU', down: 'HZD', path: 'hdz.volume', current: (s) => s.hdz?.volume },
];

// Pas « + / − » : code de la commande → chemin d'état de son écho. Un pas écrit dont l'écho n'est pas encore arrivé
// (au plus STEP_ECHO_MS) compte comme « en vol » : le volume affiché ne le contient pas encore.
const STEP_PATH = Object.fromEntries(VOLUME_STEPS.flatMap((v) => [[v.up, v.path], [v.down, v.path]]));
// Réglage visé par une commande, pas « + / − » compris : un pas remplace la consigne absolue du même volume. Une
// consigne de 121 restée sans écho (pont eISCP sans fiche) repartait après six « − », et le volume remontait de 6 dB.
const STEP_KEY = { VU: 'VL', VD: 'VL', ZU: 'ZV', ZD: 'ZV', YU: 'YV', YD: 'YV', HZU: 'HZV', HZD: 'HZV' };
const resourceOf = (cmd) => STEP_KEY[cmd] || keyOf(cmd);
// Écho d'un volume tu par le pont eISCP (échelle inconnue) : la consigne est arrivée (voir _expectReply)
const HIDDEN_ECHO = { 1: 'VOL', 2: 'ZV', 3: 'YV' };
// Zone d'un volume, au sens de volumeCeiling (voir _overCeiling)
const VOLUME_ZONE = { volume: '1', 'z2.volume': '2', 'z3.volume': '3', 'hdz.volume': '4' };
// Questions sur un volume : leur réponse est un écho de ce volume (voir _ioWritten)
const VOLUME_QUERY = { '?V': 'volume', '?ZV': 'z2.volume', '?YV': 'z3.volume', '?HZV': 'hdz.volume' };
// Écritures et questions de niveaux d'enceintes : bloc entier (ILV) ou par enceinte, clé = code CLV (voir _ioWritten)
const levelKey = (cmd) => (/^(\d{14,}ILV|\?ILV)$/.test(cmd) ? 'ILV' : (CLV_WRITE.exec(cmd) || CLV_ASK.exec(cmd) || [])[1] || null);
// Au-delà, une écriture restée sans réponse est tenue pour perdue (refusée, ignorée)
const IO_LOST_MS = 10000;
// Commande partie seule : rien d'écrit dans ce délai avant elle, la réponse à la précédente est arrivée (voir _refusalSure)
const ALONE_MS = 400;
const VOLUME_PATHS = new Set(Object.values(VOLUME_QUERY));
const STEP_ECHO_MS = 1500;
// Avance pas à pas demandée volume inconnu, ou zone pas encore allumée (preset qui l'allume puis règle son volume) :
// attente de la première lecture de ce volume, au plus ce délai (la question d'une zone qui s'allume peut être reposée
// au bout de ZONE_AGAIN_MS). L'avance partait d'un volume inconnu, ou de celui d'avant l'extinction, et s'arrêtait aussitôt.
const STEP_WAIT_MS = 4000;

class Avr extends EventEmitter {
  constructor({ createSocket = nodeSocket } = {}) {
    super();
    this.createSocket = createSocket;
    this.state = newState();
    this.host = null;
    this.port = 8102;
    this.status = 'disconnected'; // disconnected | connecting | connected
    this.sock = null;
    this.link = 0;        // numéro de liaison : ce qui a été lancé sur une liaison n'agit pas sur la suivante (événement « link »)
    this.flying = [];     // pas de volume écrits, écho pas encore reçu (voir pendingSteps)
    this.io = []; this.unconfirmed = []; this.volumeWrittenAt = {}; this.volumeAnsweredAt = {};   // voir _ioWritten
    this.lowAsked = [];   // questions de fond écrites, réponse pas encore reçue (voir LOW_STEP_MS)
    this.lowExtra = 0;
    this.queue = [];      // commandes de l'utilisateur (prioritaires)
    this.lowQueue = [];   // interrogations d'arrière-plan
    this.timer = null;
    this.retry = null;
    this.buf = '';
    this.wanted = false;
    this.syncTotal = 0;
    this.gapMs = 80;   // délai entre commandes (certains modèles exigent plus lent)
    this.lostMs = LOST_MS; this.probeMs = PROBE_MS; this.silentMs = SILENT_MS; this.menuMs = MENU_MS;
    this.helloMs = 700;   // délai entre deux « ?P » tant que l'ampli n'a rien répondu (voir HELLO_MAX)
    this.retryMs = 3000;   // premier délai avant reconnexion, doublé à chaque échec (30 s au plus)
    this.stableMs = 10000;   // durée à partir de laquelle une liaison a « tenu »
    this.wokeAt = 0; this.wakeStaleMs = 1000; this.wakeWindowMs = 15000; this.wakeRetryMs = 1000;   // voir wake()
    this.settleUntil = 0; this.settleMs = 8000; this.settleRetryMs = 500;   // place pas encore rendue, voir connect()
    this.followMs = 2500;   // temps laissé à l'ampli après l'allumage avant de relire son état
  }

  setStatus(s, extra) {
    this.status = s;
    this.emit('status', { status: s, host: this.host, port: this.port, retry: this.wanted, ...extra });
  }

  // justAsked : l'appli vient d'interroger cet ampli par une autre connexion (port cherché, ampli reconnu). Il n'accepte
  // qu'un client et met un instant à rendre la place : la première tentative était refusée en 15 ms et la suivante partait
  // trois secondes plus tard, après un échec affiché (27 premières connexions sur 67 dans les rapports de décembre). Il a
  // répondu, donc un refus n'est pas une panne : il est redemandé de près, sans annoncer d'échec, pendant settleMs.
  connect(host, port = 8102, proto = null, { justAsked = false } = {}) {
    this.disconnect();
    this.settleUntil = justAsked ? Date.now() + this.settleMs : 0;
    this.proto = proto;
    this.host = host; this.port = port; this.wanted = true; this.stepOnly = new Set(); this.attempts = 0;
    this.poweredAt = 0; this.rebootUntil = 0; this.standbyAt = 0; this.standbyDrop = false;
    // Lecture complète gardée de ce même ampli (voir cacheFor, fourni par le moteur) : l'état est repris tel quel et la
    // connexion ne relit que ce qui a pu changer, plus le modèle pour s'assurer que c'est bien le même ampli.
    const cached = this.cacheFor?.(host, port, proto);
    const rest = Array.isArray(cached?.remaining) ? cached.remaining.filter((q) => typeof q === 'string') : [];
    // Lecture partielle faite ampli en veille : tout ce qui est parti avait été refusé, elle n'est pas reprise
    if (cached?.state && !(rest.length && cached.state.power === false)) {
      this.state = { ...newState(), ...JSON.parse(JSON.stringify(cached.state)) };
      forgetVolumes(this.state);
      this.readDone = !rest.length; this.resumeQueue = rest.length ? rest : null; this.seeded = cached.state.model || null;
      this.emit('state', this.state);
    }
    this._open('select');
  }

  // Réseau revenu (Wi-Fi rallumé, téléphone réveillé) : la tentative suivante part tout de suite au lieu d'attendre
  // son tour (jusqu'à 30 s). true si une tentative est lancée.
  retryNow() {
    if (!this.wanted || this.sock || this.status === 'connected' || this.status === 'connecting') return false;
    clearTimeout(this.retry); this.retry = null;
    this._open('retry');
    return true;
  }

  // Appli revenue au premier plan (ou lancée). Android coupe les liaisons d'une appli cachée et la fige : la tentative
  // partie avant le gel échouait au retour, et la suivante attendait jusqu'à 30 s (VSX-923 choisi de nouveau à la main).
  // Tentative d'avant le retour : remplacée par une neuve. Coupure ou refus dans les secondes qui suivent (réseau pas
  // encore rendu à l'appli, ampli qui tient encore l'ancienne prise) : nouvel essai rapproché (voir « close »).
  wake() {
    if (!this.wanted || !this.host) return;
    const now = Date.now();
    this.wokeAt = now; this.attempts = 0;
    if (this.status === 'connecting' && this.sock && now - this.openingAt >= this.wakeStaleMs) {
      const s = this.sock;
      this.sock = null; s.destroy();
      this._open('retry');
    } else this.retryNow();
  }

  _rebooting() { return this.wanted && Date.now() < (this.rebootUntil || 0); }

  // reason : choix d'un ampli (select), nouvelle tentative (retry), retour au premier plan (reopen), pour le journal
  _open(reason = 'retry') {
    this.openingAt = Date.now();
    this.setStatus('connecting', this._rebooting() ? { rebooting: true } : undefined);
    // Pioneer récents (eISCP) : le pont traduit, le reste de l'appli ne voit que le protocole classique
    // Relevé du diagnostic eISCP (state.eiscp : fiche, codes inconnus, refus, silences) repris de la connexion précédente
    const eiscp = this.proto === 'eiscp' || this.port === EISCP_PORT;
    const sock = eiscp ? new EiscpBridge(this.createSocket, this.host, this.port, { diag: this.state.eiscp, ceiling: this.volumeCeiling }) : this.createSocket(this.host, this.port);
    this.sock = sock;
    // Identité et canaux effectivement relus sur cette liaison, jamais issus du cache.
    this.live = { channels: new Set() };
    this.heard = false;
    if (eiscp) {
      this.state.eiscp = sock.diagSnapshot();
      delete this.state.zoneInputs;
      // Ni une tonalité simulée par une ancienne version, ni une lecture d'une autre session.
      Object.assign(this.state.z2, { tone: null, bass: null, treble: null, toneScale: null });
    }
    // Réponses, erreurs et relances ne concernent que la prise qui a émis la commande.
    this.last = null; this.lastByKey = {}; this.expects = []; this.refusedKeys = new Set(); this.asked = {}; this.zonePoweredAt = {}; this.unconfirmed = [];
    this.io = []; this.flying = []; this.volumeWrittenAt = {}; this.volumeAnsweredAt = {};
    this.lastError = null;
    // Bilan de la liaison, dit au journal à sa fermeture : commandes écrites, reprises, abandonnées, refusées
    this.stats = { sent: 0, retried: 0, dropped: 0, refused: 0 };
    this._newLink(reason);
    sock.setEncoding('latin1');
    sock.setTimeout(15000);
    sock.on('connect', () => {
      if (this.sock !== sock) return;   // prise abandonnée entre-temps (déconnexion demandée, autre connexion lancée)
      sock.setTimeout(0);
      sock.setKeepAlive?.(true, 10000);
      this.lastRx = Date.now(); this.probeAt = 0; this.openedAt = Date.now(); this.strange = 0;
      this.buf = ''; this.lastError = null;   // ni fin de ligne coupée, ni erreur de la connexion précédente
      this.retryNote = null;                  // la prochaine coupure sera de nouveau notée (voir « linkInfo »)
      // Rien de ce qui a été appris sur la connexion précédente n'est gardé : ni « l'ampli répond », ni « il refuse
      // le volume absolu » (une erreur mal attribuée laissait sinon le réglage pas à pas jusqu'à la fermeture de l'appli)
      this.heard = false; this.hellos = 0; this.helloAt = 0; this.readOff = false; this.quickOff = false; this.mutedRun = 0;
      this._endClear();
      this.stepOnly = new Set(); this.lowOpen = 0; this.quietUntil = 0; this.held = false; this.lowAsked = []; this.lowExtra = 0;
      // Le volume affiché date de la connexion précédente : inconnu tant que l'ampli ne l'a pas redit, pour que le
      // bouton de volume ne parte pas d'une position qui n'est peut-être plus la bonne
      if (forgetVolumes(this.state)) this.emit('state', this.state);
      clearInterval(this.watch);
      this.watch = setInterval(() => this._watchdog(), WATCH_MS);
      this.watch.unref?.();
      this.rebootUntil = 0; this.standbyAt = 0; this.standbyDrop = false; this.settleUntil = 0;
      this.setStatus('connected');
      this.refresh({ quick: this.readDone });
      if (eiscp && this.quickRead && sock._zone('2')) this.send('?ZGA', { low: true });
      if (this.needsSoloIdentity?.()) {
        for (const q of ['?RGD', '?SVB']) if (!this.lowQueue.includes(q)) this.send(q, { low: true });
      }
    });
    sock.on('data', (d) => { if (this.sock === sock) this._onData(d); });
    // Pont eISCP : ce qu'il apprend de la fiche de l'ampli (échelle de volume) va au journal
    sock.on('info', (t) => { if (this.sock === sock) this.emit('linkInfo', t); });
    // Ce que l'ampli eISCP sait faire, pour les rapports (voir EiscpBridge._record)
    sock.on('diag', () => { if (this.sock === sock) { this.state.eiscp = sock.diagSnapshot(); this.emit('state', this.state); } });
    // Écho de volume reçu mais tu par le pont (ampli sans fiche, échelle inconnue) : le pas « + / − » en vol est arrivé,
    // le moteur peut en laisser partir un autre (voir stepGate)
    sock.on('scaleChanged', (zone) => {
      if (this.sock !== sock) return;
      const s = zone === '1' ? this.state : this.state['z' + zone];
      s.volume = null;
      this.emit('state', this.state);
    });
    sock.on('hiddenVolume', (zone) => {
      if (this.sock !== sock) return;
      const path = { 1: 'volume', 2: 'z2.volume', 3: 'z3.volume' }[zone];
      // L'écho, même tu, répond à la plus ancienne écriture de ce volume encore sans réponse : seulement à un pas ou à une
      // question (le pont a alors un compte frais et retient lui-même le pas suivant au plafond), il en laisse partir un
      // autre. L'écho d'une consigne absolue libérait le pas qui la suivait, encore en route.
      const answered = this._ioAnswered(path);
      for (const x of this.expects || []) if (x.prefix === HIDDEN_ECHO[zone]) x.seen = true;
      if (!answered || answered.kind !== 'abs') this.emit('volumeEcho', path);
    });
    // Question ou consigne de volume refusée « N/A » : le pont sait à quel volume répond le refus. Il répond à la plus
    // ancienne écriture ou question de ce volume encore sans réponse, qui n'en attend plus d'autre. Ce n'est pas une
    // mesure : compté comme volume relu, il laissait un preset rendre le son à un volume jamais relu (12 dB trop fort).
    sock.on('volumeRefused', (zone) => {
      if (this.sock !== sock) return;
      const path = { 1: 'volume', 2: 'z2.volume', 3: 'z3.volume' }[zone];
      this._ioForget(this.io.find((x) => x.key === path));
    });
    sock.on('timeout', () => sock.destroy(new Error('timeout')));
    sock.on('error', (e) => { if (this.sock === sock) this.lastError = e.message; });
    sock.on('close', () => {
      if (this.sock !== sock) return;
      this._linkStats();
      this.sock = null;
      clearTimeout(this.timer); this.timer = null;
      if (this.stepping) { clearTimeout(this.stepping.timer); this.stepping = null; }
      this.stepWait = [];
      clearInterval(this.watch); clearTimeout(this.followTimer); clearTimeout(this.modeTimer); clearTimeout(this.powerTimer); clearTimeout(this.recheckTimer); clearTimeout(this.holdTimer);
      this._keepRest(); this._endClear();
      this.queue = []; this.lowQueue = []; this.flying = []; this.io = []; this.unconfirmed = [];
      if (this.wanted && !this.openedAt && Date.now() < this.settleUntil && /refused/i.test(this.lastError || '')) {
        const note = `settle retryMs=${this.settleRetryMs}`;
        if (note !== this.retryNote) { this.retryNote = note; this.emit('linkInfo', note); }
        this.retry = setTimeout(() => { if (this.wanted && !this.sock) this._open('retry'); }, this.settleRetryMs);
        return;
      }
      // Une veille confirmée après l'allumage efface poweredAt à la réception de PWR1.
      // Sauf « allumer » parti vers un ampli mis en veille pendant la liaison, sans un mot de lui depuis : il n'a pas
      // redémarré, il a quitté le réseau en veille (VSX-2021, étape « Veille et allumage » de la découverte guidée).
      // « Le récepteur redémarre son réseau » faisait attendre un retour qui ne viendra pas sans sa télécommande.
      const unheard = this.standbyAt && this.state.power === false && (this.lastRx || 0) < this.poweredAt;
      if (this.poweredAt && !unheard && Date.now() - this.poweredAt < REBOOT_AFTER_MS) this.rebootUntil = Date.now() + REBOOT_WINDOW_MS;
      this.poweredAt = 0;
      // Coupure peu après une mise en veille (voir STANDBY_DROP_MS) : dite à chaque échec, jusqu'à la reconnexion
      if (this.standbyAt && this.state.power === false && Date.now() - this.standbyAt < STANDBY_DROP_MS && this.state.params?.STJ !== 1
        && this.proto !== 'eiscp' && this.port !== EISCP_PORT) this.standbyDrop = true;
      const rebooting = this._rebooting();
      this.setStatus('disconnected', { error: this.lastError, ...(rebooting ? { rebooting: true } : this.standbyDrop ? { standbyDrop: true } : {}) });
      // Reconnexion de plus en plus espacée (3 s, 6 s, 12 s… 30 s max) : l'ampli éteint au secteur ne sature pas le réseau.
      // Elle ne repart de 3 s qu'après une liaison qui a tenu (l'ampli a parlé, une dizaine de secondes au moins) : un pair
      // qui accepte la connexion puis la ferme aussitôt n'est pas rappelé toutes les trois secondes.
      const held = !!this.openedAt && this.heard && Date.now() - this.openedAt >= this.stableMs, refused = !this.openedAt;
      if (held) this.attempts = 0;
      this.openedAt = 0;
      // Juste après le retour dans l'appli : liaison coupée pendant l'absence, reprise aussitôt ; tentative refusée,
      // reposée chaque seconde. L'espacement habituel reprend ensuite.
      const waking = !rebooting && (held || refused) && Date.now() - this.wokeAt < this.wakeWindowMs;
      const delay = waking ? Math.min(held ? 100 : this.wakeRetryMs, this.retryMs) : rebooting ? this.retryMs : Math.min(this.retryMs * 2 ** (this.attempts || 0), 30000);
      if (!waking) this.attempts = (this.attempts || 0) + 1;
      if (this.wanted && !this.sock) {
        this.retry = setTimeout(() => this.retryNow(), delay);
        const cause = rebooting ? 'reboot' : !this.lastError ? 'close' : /timeout/i.test(this.lastError) ? 'timeout' : 'error';
        // Une ligne par tentative tant que le délai ou la cause change. Délai au plafond, coupure qui dure (ampli
        // débranché pour la nuit) : plus rien, sinon la trace, circulaire, perdait ce qui avait précédé la coupure.
        const note = `retryMs=${delay} cause=${cause}`;
        if (note !== this.retryNote) { this.retryNote = note; this.emit('linkInfo', `attempt=${this.attempts} ${note}`); }
      }
    });
  }

  // Lecture complète interrompue : ce qu'il reste à lire, et les dernières questions parties (réponse peut-être perdue).
  // Ampli en veille pendant la lecture : rien à reprendre, ce qui est parti a été refusé ; reprise, elle se disait finie
  // sans niveaux, zones ni réglages, et la lecture gardée ainsi valait un jour.
  readRest() {
    if (!this.refreshing || this.quickRead || this.readDone || this.readOff || this.state.power === false) return null;
    const rl = this.recentLow || [], since = (this.lastRx || 0) - this._grace();
    const open = rl.filter((x, i) => i >= rl.length - 3 || x.at > since).map((x) => x.cmd);
    return [...new Set([...open, ...this.lowQueue])];
  }
  _grace() { return Math.min(ANSWER_GRACE_MS, Math.max(50, this.gapMs * 12)); }
  // Question de fond partie : gardée tant que rien ne prouve que sa réponse a pu arriver (les 3 dernières toujours)
  _noteLow(cmd) {
    const rl = (this.recentLow ||= []), since = (this.lastRx || 0) - this._grace();
    rl.push({ cmd, at: Date.now() });
    let cut = 0;
    while (rl.length - cut > 3 && rl[cut].at <= since) cut++;
    if (rl.length - cut > 400) cut = rl.length - 400;
    if (cut) rl.splice(0, cut);
  }
  _endClear() { clearTimeout(this.endTimer); this.readEnding = 0; this.endProbe = false; }
  // Dernière question de la lecture complète partie depuis un instant : la liaison a-t-elle parlé depuis ?
  _readEnd() {
    if (!this.readEnding || !this.sock || this.status !== 'connected') return;   // prise fermée : la reprise s'en charge
    if ((this.lastRx || 0) > this.readEnding) return this._readFinal();
    if (!this.heard) { this._endClear(); this.refreshing = false; return; }   // ampli jamais entendu : rien n'a été lu
    this.endProbe = true; this._probeNow();   // sans réponse, la liaison est fermée et la lecture reprise
  }
  _readFinal() {
    this._endClear();
    if (this.lowQueue.length) return;   // des questions se sont ajoutées : la fin sera constatée après elles
    this.refreshing = false;
    if (!this.quickRead && this.state.power === true) { this.readDone = true; this.emit('read', this.state); }
  }
  _keepRest() { const r = this.readRest(); if (r?.length) this.resumeQueue = r; this.refreshing = false; }

  // Nouvelle liaison (ou plus de liaison) : le moteur oublie ce qu'il attendait de la précédente
  _newLink(reason = 'close') {
    this.link++; this.linkReason = reason; this.menuShown = null;
    this.emit('link', { seq: this.link, reason, host: this.sock ? this.host : null, port: this.port, proto: this.proto });
  }
  _linkStats() {
    const s = this.stats;
    this.stats = null;
    if (s?.sent) this.emit('linkInfo', `linkStats sent=${s.sent} retried=${s.retried} dropped=${s.dropped} refused=${s.refused}`);
  }

  // Arrière-plan : libère l'ampli (un seul client à la fois) sans oublier ce qui a été lu ; reopen() reprend.
  release() {
    this._keepRest();
    const keep = { state: this.state, readDone: this.readDone, resumeQueue: this.resumeQueue, stepLearned: this.stepLearned, seeded: this.seeded };
    this.disconnect();
    Object.assign(this, keep);
    this.emit('state', this.state);
  }
  reopen() { if (!this.host) return; this.wanted = true; this.attempts = 0; this._open('reopen'); }

  // Connexion muette depuis une minute (ampli débranché, Wi-Fi coupé…) : on interroge l'alimentation ; sans réponse
  // dans les 10 s, la connexion est considérée comme perdue et on se reconnecte.
  _watchdog() {
    if (!this.sock || this.status !== 'connected') return;
    const now = Date.now();
    if (this.probeAt && now - this.probeAt > this.probeMs) { this.lastError = "l'ampli ne répond plus"; this.sock.destroy(); return; }
    if (!this.probeAt && now - this.lastRx > IDLE_MS) { this.probeAt = now; this.sock.write('?P\r'); return; }
    // Signal reçu : l'ampli eISCP ne l'annonce pas de lui-même. Lu au seul changement d'entrée, il restait celui du menu
    // une fois le film lancé. Redemandé un passage sur deux (30 s), seulement à un ampli allumé qui sait répondre.
    this.signalTurn = !this.signalTurn;
    if (!this.signalTurn && this.sock.signalKnown && this.state.power === true && !this.lowQueue.length) this._follow(['?AST', '?VST'], 0, 'signalTimer');
  }

  // Consigne restée sans écho ET silence complet d'un ampli qui parlait jusque-là : la liaison est peut-être morte (réseau
  // de l'ampli qui redémarre à l'allumage, relevé sur un VSX-828 : 80 s avant que l'appli s'en aperçoive, des dizaines
  // de commandes parties dans le vide). « ?P » est posé tout de suite, sans attendre la minute de silence ; un ampli
  // vivant y répond toujours. Un ampli qui n'a encore rien dit sur cette connexion sort peut-être de veille : on l'attend.
  _probeNow() {
    if (this.probeAt || !this.heard || !this.sock || this.status !== 'connected') return;
    this.probeAt = Date.now();
    this.sock.write('?P\r');
    this.emit('sent', '?P');
    clearTimeout(this.probeTimer);
    this.probeTimer = setTimeout(() => this._watchdog(), this.probeMs + 20);
    this.probeTimer.unref?.();
  }

  // Interrogations de suivi, en arrière-plan, sans afficher la barre de synchronisation.
  // slot : une minuterie par cause. Partagée, un choix de source juste après l'allumage annulait la lecture de l'état
  // complet : ancien volume affiché, et la limite de volume pouvait être dépassée.
  _follow(cmds, delay, slot = 'followTimer') {
    clearTimeout(this[slot]);
    this[slot] = setTimeout(() => {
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
    // Ampli à commandes réduites : « R » est toute sa réponse (refus d'une consigne de volume absolu, question inconnue),
    // aucun écho ne suivra
    if (this.state.limited && this._refusalSure(last)) this._ioRefused(last);
    if (last.user) {
      const vol = this.state.limited && VOLUME_STEPS.find((v) => v.re.test(last.cmd) && !this.stepOnly?.has(v.path));
      if (vol) {
        this.last = null; (this.stepOnly ||= new Set()).add(vol.path); this._absRefused(vol.path); this.emit('stepOnly', vol.path);
        // Remplacée entre-temps par une demande plus récente du même volume : l'ancienne consigne ne repart pas pas à pas
        if (!this._retryDrop({ cmd: last.cmd })) this.send(last.cmd);
      }
      return;
    }
    // Les touches de télécommande répondent aussi « R » : on ne compte pas ceux qui suivent une commande de l'utilisateur
    // Ni ceux d'un ampli en veille : il accuse alors tout sans rien dire, quel que soit le modèle
    if (this.state.limited || !this.refreshing || this.fullRead || this.state.power === false || now - (this.userAt || 0) < 2000) return;
    if (++this.acks >= LIMITED_AFTER && this.state.mode == null && !this.state.display) this._limit();
  }

  // Réponse de l'alimentation après une série de questions muettes (voir LIMITED_SILENT)
  _onMuted() {
    // La série continue : « ?P » est posé de lui-même toutes les quelques secondes de silence (voir _probeNow)
    const run = this.mutedRun || 0;
    if (this.state.limited || !this.refreshing || this.fullRead || this.state.power !== true) return;
    if (this.proto === 'eiscp' || this.port === EISCP_PORT) return;
    if (run >= LIMITED_SILENT && this.state.mode == null && !this.state.display) this._limit();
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
    clearInterval(this.watch); clearTimeout(this.followTimer); clearTimeout(this.modeTimer); clearTimeout(this.powerTimer); clearTimeout(this.recheckTimer); clearTimeout(this.holdTimer);
    clearTimeout(this.retry); clearTimeout(this.timer); clearTimeout(this.probeTimer); this.rebootUntil = 0; this.poweredAt = 0; this.settleUntil = 0;
    this.standbyAt = 0; this.standbyDrop = false;
    this.timer = null; this.queue = []; this.lowQueue = []; this.flying = []; this.io = []; this.last = null; this.buf = '';
    this.held = false; this.lowOpen = 0; this.quietUntil = 0; this.lowAsked = []; this.lowExtra = 0;
    if (this.stepping) { clearTimeout(this.stepping.timer); this.stepping = null; }
    this.stepWait = []; this.asked = {}; this.unconfirmed = [];
    if (this.sock) { const s = this.sock; this._linkStats(); this.sock = null; s.destroy(); }
    this._newLink();
    this.state = newState(); this.stepLearned = false; this.readDone = false; this.seeded = null; this.resumeQueue = null; this.recentLow = [];
    this._endClear();
    // L'interface ne garde pas l'état de l'ampli précédent pendant que le suivant se connecte
    this.emit('state', this.state);
    this.setStatus('disconnected');
  }

  _onData(d) {
    // Pont eISCP : il répond lui-même à certaines questions (repère, E04, modèle par défaut). Seule une trame réelle de
    // l'ampli (realAt) prouve sa présence : une prise muette n'est ni « entendue », ni tenue pour vivante après « ?P ».
    const bridge = typeof this.sock?.realAt === 'number' ? this.sock : null;
    this.lastRx = bridge ? bridge.realAt : Date.now();
    if (!bridge || bridge.realAt >= this.probeAt) this.probeAt = 0;
    this.buf += d;
    if (this.buf.length > BUF_MAX && !/[\r\n]/.test(this.buf)) this.buf = '';
    let i, restart = false;
    while ((i = this.buf.search(/\r\n|\r|\n/)) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i).replace(/^(\r\n|\r|\n)/, '');
      if (!line) continue;
      // Première réponse depuis la connexion, alors que la lecture avait fini par partir sans elle : à reprendre
      // (une ligne que le protocole ne connaît pas ne compte pas : voir FOREIGN_HELLOS)
      const ev = parseLine(line);
      if (!this.heard) {
        if (ev) {
          this.heard = true; restart = this.hellos > HELLO_MAX;
          if (this.port !== EISCP_PORT && this.proto !== 'eiscp') this.emit('linkInfo', `firstReplyMs=${Date.now() - this.openedAt} queries=${this.hellos}`);
        } else this.strange++;
      }
      this.lowOpen = 0;
      // Réponse à une question de fond (voir LOW_STEP_MS)
      if (this.lowAsked.length && !line.startsWith('FL')) {
        let k = this.lowAsked.length - 1;
        while (k >= 0 && !line.startsWith(this.lowAsked[k].key)) k--;
        this.lowAsked.splice(0, k >= 0 ? k + 1 : 1);
        if (!this.lowAsked.length && this.lowExtra) this.lowExtra--;
      }
      this.emit('line', line);
      if (line === 'APA') this.apaAt = Date.now();
      if (line === 'R') this._onAck();
      // Questions de la lecture restées muettes (voir LIMITED_SILENT) : toute réponse autre que l'alimentation remet à zéro
      else if (ev?.path === 'power') this._onMuted();
      else this.mutedRun = 0;
      // L'ampli écrit « NOT AVAILABLE » sur son afficheur quand un réglage lui est interdit dans son état (tonalité
      // contournée, mode Direct…), ou « Basic Mode Now » en mode de fonctionnement Basic (relevé sur un VSX-923 : graves,
      // tonalité et niveaux refusés) : un refus « E02 » qui l'accompagne ne vient pas d'un moment d'occupation (voir _onError)
      if (ev?.path === 'display' && /NOT AVAILABLE|BASIC MODE/i.test(ev.value || '')) this.notAvailAt = Date.now();
      // Menu à l'afficheur (voir MENU_MS) : depuis quand ce texte y est, et si le menu de réglage s'est montré depuis son ouverture
      if (ev?.path === 'display') {
        const m = this.menuShown;
        if (!ev.menu) this.menuShown = null;
        else if (m?.text !== ev.value) this.menuShown = { text: ev.value, since: Date.now(), entry: !!m?.entry || SETUP_ENTRY.test(ev.value || '') };
      }
      if (this.expects?.length) {
        const err = /^(E\d\d|B00|R)$/.test(line);
        for (const x of this.expects) {
          if (err && line !== 'R') x.refused = true;
          if (err || line.startsWith(x.prefix)) x.seen = true;
          // Réglage déjà refusé une fois et accepté cette fois : son écho exact est revenu (« 47ZGB » → « ZGB47 ») sans
          // erreur avant lui. Signalé pour que le rapport montre dans quel état l'ampli l'accepte.
          if (line === x.echo && !x.refused && !x.echoed && this.refusedKeys?.has(x.key)) { x.echoed = true; this.emit('accepted', { cmd: x.cmd }); }
        }
      }
      if (!ev) continue;
      // Nom par défaut du pont eISCP tant que sa fiche manque : ni un modèle, ni le signe d'un autre ampli
      if (ev.path === 'model' && ev.value === PLACEHOLDER_MODEL && this.state.model) continue;
      if (ev.path) {
        const before = ev.path === 'power' || ev.path === 'input' || ev.path === 'volume' ? this.state[ev.path] : undefined;
        const zoneAsk = ZONE_AFTER_ON[ev.path], zoneWas = zoneAsk ? this.state[ev.path.split('.')[0]]?.power : undefined;
        // Zone allumée qui s'éteint : elle ne démarre plus (voir _asleepFor)
        if (zoneAsk && ev.value === false && zoneWas === true && this.zonePoweredAt) this.zonePoweredAt[ev.path.split('.')[0]] = 0;
        applyEvent(this.state, ev);
        if (this.live) {
          if (ev.path === 'mac' || ev.path === 'model') this.live[ev.path] = ev.value;
          if (ev.path === 'levels') this.live.block = ev.value.length;
          if (ev.path === 'levels.clv') this.live.channels.add(ev.value.ch);
          // Heure d'écriture de la question ou de la consigne à laquelle répond ce niveau (réponses dans l'ordre), pas
          // l'heure de réception : une réponse en retard à une question d'avant la remise d'un Solo ne la confirme pas.
          // Par enceinte (CLV) : chacune la sienne, une réponse ne vaut pas pour les autres (voir levelsRead).
          if (ev.path === 'levels') this.live.levelsAt = this._ioAnswered('ILV')?.at || 0;
          if (ev.path === 'levels.clv') (this.live.channelAt ||= {})[ev.value.ch] = this._ioAnswered(CLV_CODES[ev.value.ch])?.at || 0;
        }
        // Zone connue éteinte qui s'allume (depuis l'appli, ou trouvée allumée à la reconnexion) : son volume, sa sourdine
        // et sa source ne sont lus que zone allumée (quickQueries), ils le sont donc maintenant.
        // Son volume d'avant l'extinction n'est plus sûr (réglé ailleurs entre-temps) : oublié, pour qu'une question perdue
        // soit reposée (voir _zoneVolumeAgain) et qu'une avance pas à pas parte du volume relu.
        if (zoneAsk && ev.value === true && zoneWas === false && this.sock) {
          this.state[ev.path.split('.')[0]].volume = null;
          if (!this.lowQueue.length) this.syncTotal = 0;
          for (const q of zoneAsk) if (this._asks(q) && !this.lowQueue.includes(q)) this.lowQueue.push(q);
          this._pump();
          if (this._asks(zoneAsk[0])) this._zoneVolumeAgain(ev.path.split('.')[0], zoneAsk[0]);
        }
        // Écho d'un volume : il répond à la plus ancienne écriture ou question de ce volume encore sans réponse (pas, consigne
        // absolue, « ?V »). Une réponse à « ?V » ne passe plus pour l'écho d'un pas encore en route.
        const answered = VOLUME_PATHS.has(ev.path) ? this._ioAnswered(ev.path) : null;
        // Consigne absolue atteinte : elle n'est plus « demandée » (voir askedTarget)
        if (this.asked) for (const v of VOLUME_STEPS) if (v.path === ev.path && this.asked[v.up]?.target === v.current(this.state)) delete this.asked[v.up];
        if (ev.path === 'volume') this._learnStep(before, answered);
        // Famille connue pour ses pas de 1 dB : on le suppose d'emblée (au pire le réglage s'arrête un cran sous la cible)
        if (ev.path === 'model' && !this.stepLearned && STEP_ONLY_MODELS.test(ev.value || '')) this.state.volumeStep = 2;
        // Lecture gardée, mais un autre modèle répond à cette adresse : rien de gardé ne vaut, tout est relu
        if (ev.path === 'model' && this.seeded) {
          const other = ev.value && ev.value !== this.seeded;
          this.seeded = null;
          if (other) {
            // Le protocole de la liaison et le relevé eISCP restent ceux de cette prise, s'il s'agit bien d'une liaison
            // eISCP : repris d'une lecture gardée d'un ampli eISCP, ils figeaient un ampli classique en eISCP. Le pas de
            // volume appris était celui de l'autre ampli : un ampli à pas de 1 dB (VSX-828) passait le plafond d'un cran.
            const eiscpLink = this.proto === 'eiscp' || this.port === EISCP_PORT;
            const { protocol, eiscp } = eiscpLink ? this.state : {};
            this.state = { ...newState(), model: ev.value, ...(protocol ? { protocol } : {}), ...(eiscp ? { eiscp } : {}) };
            this.stepLearned = false;
            if (STEP_ONLY_MODELS.test(ev.value || '')) this.state.volumeStep = 2;
            this.readDone = false; this.lowQueue = [];
            this.emit('state', this.state);
            this.refresh();
            continue;
          }
        }
        this.emit('state', this.state);
        // À l'allumage l'ampli met quelques secondes à donner son état réel ; après un changement de source, le signal,
        // le mode d'écoute et la vidéo changent sans toujours être annoncés (comme aiopioneer, on les relit).
        // Ampli trouvé en veille pendant la lecture : il n'a répondu qu'à « ?P », tout le reste est à lire une fois allumé
        if (ev.path === 'power' && ev.value === false && this.refreshing) this.readOff = true;
        // Mise en veille constatée pendant la liaison (voir STANDBY_DROP_MS) ; allumé, il n'y a plus rien à craindre
        if (ev.path === 'power') {
          this.standbyAt = ev.value !== false ? 0 : before === true ? Date.now() : this.standbyAt;
          if (before === true && ev.value === false) this.poweredAt = 0;
        }
        if (ev.path === 'power' && ev.value === true && before === false) {
          // Volume d'avant la veille plus sûr (réglé en façade ou par une autre appli) : oublié jusqu'à sa relecture, comme
          // pour les zones. Tenu pour vrai, un « + » était accepté alors que l'ampli était déjà à la limite.
          this.state.volume = null;
          this.emit('state', this.state);
          // Lecture faite ampli en veille (complète, ou rapide d'un ampli déjà connu : niveaux, égaliseur, volume, source
          // sautés) : reprise une fois allumé. Sans cela, après un Solo interrompu par une mise en veille, les niveaux n'étaient
          // jamais relus et la sauvegarde restait bloquée (« plan ») pour de bon.
          if (this.readOff || this.quickOff) {
            this.readOff = false; this.quickOff = false;
            clearTimeout(this.powerTimer);
            const quick = this.readDone;
            this.powerTimer = setTimeout(() => { if (this.sock && this.status === 'connected') { this.lowQueue = []; this.refresh({ quick }); } }, this.followMs);   // lecture reprise du début
            this.powerTimer.unref?.();
          } else this._follow(AFTER_POWER_ON, this.followMs, 'powerTimer');
        }
        // Niveau d'entrée de la nouvelle source (modèles récents ; les autres répondent E04, sans effet)
        if (ev.path === 'input' && ev.value !== before && this.sock && !this.state.limited) { const q = `?ILA${ev.value}`; if (!this.lowQueue.includes(q)) { if (!this.lowQueue.length) this.syncTotal = 0; this.lowQueue.push(q); this._pump(); } }
        if (ev.path === 'input' && before && ev.value !== before) this._follow(ev.value === '02' ? [...AFTER_INPUT, '?FR', '?PR'] : AFTER_INPUT, 1500);
        // Mode d'écoute changé : les enceintes qui jouent changent avec lui (centre muet en stéréo…), voir la carte « Voix et basses »
        if (ev.path === 'mode' && before && ev.value !== before) this._follow(['?AST'], 1200, 'modeTimer');
        // Écho d'un pas de volume : le suivant peut partir (pas tant que le précédent attend encore dans la file, ni tant
        // qu'un pas de l'avance est parti sans écho : l'écho reçu répondait à « ?V » ou à un pas de l'utilisateur, et deux
        // pas automatiques en route dépassaient la cible). Écho apparié à une question alors que le volume a changé depuis
        // le départ du pas : la question était restée sans réponse (zone éteinte qui se tait), c'est l'écho du pas.
        const st = this.stepping;
        if (st && ev.path === st.v.path && !(st.item && this.queue.includes(st.item))) {
          const now = Date.now(), cur = st.v.current(this.state);
          const auto = this.flying.find((x) => x.auto && x.key === st.v.path && now - x.at < STEP_ECHO_MS);
          const stolen = auto && answered?.kind === 'query' && answered.at < auto.at && cur !== auto.from;
          if (stolen) this._ioForget(auto);
          if (!auto || stolen) this._step();
        }
      }
      else {
        if (ev.error || ev.busy) this._onError(ev);
        this.emit('reply', ev);
      }
    }
    if (restart && this.sock && this.status === 'connected') { this.lowQueue = []; this.refresh({ full: this.fullRead }); }
    if (this.readEnding && this.endProbe) this._readFinal();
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
    if (!last || Date.now() - last.at > 1500) return;
    // Question de fond refusée (« ?V » en veille) comprise : sans réponse, elle aurait pris l'écho suivant de ce volume.
    // Retirée seulement si le refus répond sûrement à cette commande (voir _refusalSure).
    const sure = this._refusalSure(last);
    if (sure) this._ioRefused(last);
    if (!last.user) return;
    const code = ev.busy ? 'B00' : `E${ev.error}`;
    // Marche ou arrêt déjà obtenu : l'erreur ne demande plus rien. Un SC-2023 répond « PWR1 » puis « E02 » à « PF » :
    // l'extinction repartait quatre fois, puis un refus était noté au journal alors que l'ampli s'était éteint.
    if (POWER_WANTED[last.cmd] !== undefined && this.state.power === POWER_WANTED[last.cmd]) return;
    // Tonalité de la zone 2 refusée « pour l'instant » : c'est un réglage de l'ampli qui l'interdit (relevé sur un SC-LX87
    // en configuration d'enceintes « 7.1ch + ZONE 2 »), pas un moment d'occupation. La renvoyer quatre fois ne servait à
    // rien : 97 écritures refusées en deux minutes et demie, et le refus n'était dit que cinq secondes plus tard.
    // Spotify (« 53FN ») refusé « pour l'instant » : l'entrée ne s'ouvre que depuis l'appli Spotify (Spotify Connect),
    // la renvoyer n'y change rien (VSX-1123 : 15 écritures refusées en quelques secondes).
    // Mode d'écoute refusé par un ampli eISCP (« N/A ») : il ne va pas avec le signal en cours, et l'ampli n'est pas occupé
    // (VSX-935 : « 5031SR » écrit sept fois). Sauf juste après l'allumage.
    const eiscpMode = (this.proto === 'eiscp' || this.port === EISCP_PORT) && /^\d{4}SR$/.test(last.cmd) && !(this.poweredAt && Date.now() - this.poweredAt < AWAKE_MS);
    const stateRefusal = code === 'E02' && (/^\d+ZG[ABC]$/.test(last.cmd) || last.cmd === '53FN' || eiscpMode);
    // Ampli en veille (éteint par son téléviseur, relevé sur un SC-LX57) : il refuse tout sauf l'allumage, l'entrée
    // renvoyée quatre fois l'était en vain. Sauf juste après « allumer » : c'est alors un ampli qui démarre.
    const asleep = code === 'E02' && this._asleepFor(last.cmd);
    // Menu de réglage ouvert sur l'ampli (voir MENU_MS) : refus dit aussitôt, avec sa cause
    const menu = code === 'E02' && this._menuOpen();
    if ((code === 'B00' || code === 'E02') && !stateRefusal && !asleep && !menu && idempotent(last.cmd) && last.tries < 4) {
      // Relance dans la file, différée (notBefore) : elle meurt avec la liaison, une consigne plus récente du même réglage
      // la remplace, et ce qui attend la fin des écritures (restauration Solo, preset) la voit. Au moment de l'écrire,
      // _retryDrop relit l'état (zone passée en veille, mode Basic, « NOT AVAILABLE » affiché depuis l'envoi).
      const tries = last.tries + 1;
      this.queue.unshift({ cmd: last.cmd, tries, reason: code, retry: { code, at: last.at, cmd: last.cmd }, notBefore: Date.now() + 500 * tries });
      this._pump();
      return;
    }
    // Volume en valeur absolue refusé : certains modèles (VSX-S510, VSX-528…) n'acceptent que +/− ; on bascule en pas à pas.
    const vol = VOLUME_STEPS.find((v) => v.re.test(last.cmd));
    if (vol && (code === 'E04' || code === 'E03') && !this.stepOnly?.has(vol.path)) {
      // Un seul refus ne prouve rien : l'erreur peut répondre à une question de fond partie juste avant, ou à une
      // consigne reçue tronquée par un ampli qui commence à peine à écouter (relevé sur un VSX-921, qui accepte « VL »).
      // La consigne est reposée seule, au calme ; c'est un second refus qui fait passer au réglage pas à pas.
      if (!last.confirm) { this._confirmVolume(last.cmd, vol); return; }
      // Ce volume seulement : un refus du volume HDZone ne fait pas passer la zone principale au pas à pas
      (this.stepOnly ||= new Set()).add(vol.path);
      this._absRefused(vol.path);
      this.emit('stepOnly', vol.path);
      // Remplacée entre-temps (« − » pressé pendant la confirmation) : rien ne repart vers l'ancienne consigne
      if (this._retryDrop({ cmd: last.cmd })) { this.emit('linkInfo', `retryDropped=superseded code=${keyOf(last.cmd)}`); return; }
      this.send(last.cmd);
      return;
    }
    this._refused(last.cmd, code, sure, menu);
  }

  // Menu de réglage de l'ampli ouvert sur son afficheur (voir MENU_MS)
  _menuOpen() {
    const m = this.menuShown, now = Date.now();
    if (!m || !this.state.displayMenu) return false;
    return m.entry || (now - m.since >= this.menuMs && now - (this.apaAt || 0) >= APA_MS);
  }

  // Zone principale en veille (hors démarrage tout juste demandé) : la commande n'y peut rien, sauf marche, arrêt, mode
  // de fonctionnement, ou consigne d'une zone allumée. Consigne d'une zone éteinte (hors allumage tout juste demandé) :
  // inutile aussi, même zone principale allumée (zone 2 éteinte entre un refus et sa relance).
  _asleepFor(cmd) {
    if (KEEP_ASLEEP.test(cmd)) return false;
    const now = Date.now(), zone = ZONE_CMDS.find(([re]) => re.test(cmd));
    const mainOff = this.state.power === false && !(this.poweredAt && now - this.poweredAt < AWAKE_MS);
    if (!zone) return mainOff;
    const power = this.state[zone[1]]?.power, woke = this.zonePoweredAt?.[zone[1]];
    // Zone tout juste allumée (« APO »…) : elle démarre, sa consigne refusée est reposée, zone principale en veille ou non
    if (woke && now - woke < AWAKE_MS) return false;
    return power === false || (mainOff && power !== true);
  }

  // Relance d'une consigne devenue inutile, jugée au moment de l'écrire : remplacée par une plus récente du même réglage
  // (curseur qu'on déplace, « − » après un preset), zone en veille, réglage audio refusé par le mode Basic connu (« SSA2 »,
  // même sans « Basic Mode Now » sur l'afficheur), ou « NOT AVAILABLE » affiché depuis l'envoi (relevé sur un SC-LX56
  // tonalité contournée : les graves étaient renvoyés quatre fois). null : elle peut partir.
  _retryDrop(item) {
    const key = resourceOf(item.cmd), r = item.retry;
    // Comparée à la consigne telle qu'écrite : capVolume a pu la ramener au plafond depuis, elle n'est pas remplacée pour autant
    if (this.lastByKey?.[key] !== (r?.cmd || item.cmd) || this.queue.some((q) => q !== item && resourceOf(q.cmd) === key)) return 'superseded';
    if (this._asleepFor(item.cmd)) return 'standby';
    if (r?.code === 'E02' && this.state.params?.SSA === 2 && basicAudio(item.cmd)) return 'basic';
    if (r?.code === 'E02' && this._menuOpen()) return 'menu';
    if (r?.code === 'E02' && (this.notAvailAt || 0) >= r.at) return 'notAvailable';
    return null;
  }
  _dropRetry(item, why) {
    if (this.stats) this.stats.dropped++;
    this.emit('linkInfo', `retryDropped=${why} code=${keyOf(item.cmd)}`);
    if (item.retry && (why === 'basic' || why === 'notAvailable' || why === 'menu')) this._refused(item.cmd, item.retry.code, false, why === 'menu');
  }

  // sure : refus qui répond sûrement à cette commande (voir _refusalSure)
  // menu : refusé menu de réglage de l'ampli ouvert (voir MENU_MS)
  _refused(cmd, code, sure = false, menu = false) {
    if (this.stats) this.stats.refused++;
    (this.refusedKeys ||= new Set()).add(keyOf(cmd));
    this.emit('rejected', { cmd, code, ...(sure ? { sure } : {}), ...(menu ? { menu: true } : {}) });
  }

  // Repose une consigne de volume refusée : la plus récente du même réglage (curseur qu'on déplace), les autres sont
  // retirées de la file ; rien d'autre n'est écrit pendant QUIET_MS avant et après, pour que la réponse soit bien la sienne.
  _confirmVolume(cmd, vol) {
    const same = this.queue.filter((q) => vol.re.test(q.cmd));
    this.queue = this.queue.filter((q) => !vol.re.test(q.cmd));
    // Marquée comme relance : un « + / − » demandé pendant le silence qui l'entoure la remplace (voir send, _retryDrop)
    this.queue.unshift({ cmd: same.length ? same[same.length - 1].cmd : cmd, tries: 0, confirm: true, retry: { code: 'confirm', at: Date.now(), cmd } });
    this.quietUntil = Date.now() + QUIET_MS;
    this._pump();
  }

  send(cmd, { low = false } = {}) {
    if (!this.sock || this.status !== 'connected') throw new Error('Non connecté');
    // « − » demandé pendant une montée pas à pas du même volume : l'utilisateur reprend la main, la montée s'arrête là.
    // Elle continuait jusqu'à sa cible (de 91 vers 117, « − » pressé à 95 : arrivée à 117 quand même).
    const lower = !low && VOLUME_STEPS.find((x) => x.down === cmd);
    if (lower) this._stepCancelUp(lower);
    // Consigne absolue de volume : retenue un instant, le volume affiché restant l'ancien tant que l'ampli n'a pas répondu
    const abs = !low && VOLUME_STEPS.find((x) => x.re.test(cmd));
    if (abs) (this.asked ||= {})[abs.up] = { target: +abs.re.exec(cmd)[1], at: Date.now() };
    const stepped = !low && VOLUME_STEPS.find((x) => x.re.test(cmd));
    if (stepped && this.isStepOnly(stepped.path)) { this._stepTo(stepped, +stepped.re.exec(cmd)[1]); return; }
    // Consigne de volume absolue : seule la plus récente attend. Un curseur déplacé plus vite que l'ampli n'écrit
    // rejouait sinon tout son trajet (montée jusqu'au maximum touché, puis retour, plusieurs secondes après le geste).
    const vol = !low && VOLUME_STEPS.find((x) => x.re.test(cmd));
    if (vol) {
      const asked = this.queue.find((q) => q.confirm && vol.re.test(q.cmd));
      this.queue = this.queue.filter((q) => q === asked || !vol.re.test(q.cmd));
      if (asked) { asked.cmd = cmd; this._pump(); return; }
    }
    if (low) this.lowQueue.push(cmd); else {
      // Nouvelle demande sur un réglage : la relance en attente d'une consigne précédente du même réglage n'a plus lieu
      const key = resourceOf(cmd);
      const gone = this.queue.filter((q) => q.retry && resourceOf(q.cmd) === key);
      if (gone.length) { this.queue = this.queue.filter((q) => !gone.includes(q)); for (const q of gone) this._dropRetry(q, 'superseded'); }
      // Tonalité refusée « pour l'instant » : la nouvelle valeur prend la place de la relance, avec son délai et son compte.
      // Partie aussitôt, elle repartait de zéro à chaque cran du curseur : 105 « 1TO » refusés sur un VSX-1028, sans que le
      // refus soit jamais dit.
      const held = TONE_WRITE.test(cmd) && gone.find((q) => (q.retry.code === 'E02' || q.retry.code === 'B00') && keyOf(q.cmd) === keyOf(cmd));
      this.queue.push(held ? { ...held, cmd } : { cmd, tries: 0 });
    }
    this._pump();
  }

  // Retire de la file les commandes de l'utilisateur pas encore écrites que `match` reconnaît (consigne remplacée
  // par une plus récente du même réglage).
  dropQueued(match) { this.queue = this.queue.filter((q) => q.confirm || !match(q.cmd)); }

  // Question de fond posée avant celles qui attendent (identité de l'ampli au départ d'un Solo)
  askFirst(q) {
    if (!this.sock || this.status !== 'connected' || !this._asks(q)) return;
    this.lowQueue = [q, ...this.lowQueue.filter((x) => x !== q)];
    this._pump();
  }

  // Pas « + / − » de ce code pas encore appliqués : en attente dans la file, ou écrits sans écho reçu.
  pendingSteps(cmd) {
    const now = Date.now();
    this.flying = this.flying.filter((x) => now - x.at < STEP_ECHO_MS);
    return { queued: this.queue.filter((q) => q.cmd === cmd).length, flying: this.flying.filter((x) => x.cmd === cmd).length };
  }

  // Écritures et questions qui attendent leur réponse, dans l'ordre où elles sont parties : volumes (pas, consigne
  // absolue, « ?V ») et niveaux d'enceintes (bloc ILV ou enceinte CLV). L'ampli répond dans l'ordre : une réponse
  // correspond à la plus ancienne encore sans réponse de son réglage (_ioAnswered). Une écriture refusée laisse la sienne
  // en place jusqu'à IO_LOST_MS : les réponses suivantes sont alors rapportées à plus ancien qu'elles, jamais à plus récent.
  _ioWritten(cmd, at, fromLow, auto = false) {
    const abs = !fromLow && VOLUME_STEPS.find((v) => v.re.test(cmd)), level = levelKey(cmd);
    const e = STEP_PATH[cmd] ? { key: STEP_PATH[cmd], kind: 'step', auto }
      : abs ? { key: abs.path, kind: 'abs', up: abs.up, target: +abs.re.exec(cmd)[1] }
      : VOLUME_QUERY[cmd] ? { key: VOLUME_QUERY[cmd], kind: 'query' }
      : level ? { key: level, kind: cmd.startsWith('?') ? 'query' : 'write' } : null;
    if (!e) return;
    e.cmd = cmd; e.at = at;
    // Pas d'une avance pas à pas : volume au départ (voir l'écho d'un pas dans _onData)
    if (e.kind === 'step' && auto) e.from = VOLUME_STEPS.find((v) => v.path === e.key)?.current(this.state);
    this.io.push(e);
    if (e.kind === 'step') this.flying.push(e);
    if (e.kind === 'abs') this.unconfirmed.push(e);
    if (e.kind === 'step' || e.kind === 'abs') this.volumeWrittenAt[e.key] = at;
  }
  _ioAnswered(key) {
    const now = Date.now();
    this.io = this.io.filter((x) => now - x.at < IO_LOST_MS);
    const i = this.io.findIndex((x) => x.key === key);
    if (i < 0) return null;
    const [x] = this.io.splice(i, 1);
    if (x.kind === 'step' && this.flying.includes(x)) this.flying.splice(this.flying.indexOf(x), 1);
    if (x.kind === 'abs' && this.unconfirmed.includes(x)) this.unconfirmed.splice(this.unconfirmed.indexOf(x), 1);
    if (VOLUME_PATHS.has(key)) this.volumeAnsweredAt[key] = Math.max(this.volumeAnsweredAt[key] || 0, x.at);
    return x;
  }
  // Écriture refusée par l'ampli (erreur qui lui est attribuée) : sans effet ni écho, elle ne compte plus
  _ioRefused(last) { this._ioForget(this.io.find((e) => e.at === last.at && e.cmd === last.cmd)); }
  // Refus qui répond sûrement à la dernière commande écrite : partie seule, rien d'écrit dans les ALONE_MS d'avant
  // (au-delà, la réponse de la précédente est arrivée), et sur un ampli classique (le pont eISCP dit lui-même à quel
  // volume répond un refus, voir volumeRefused). Sinon le refus peut répondre à la précédente (ampli lent, lecture en
  // cours) : retirer un pas encore en route laissait partir un « + » de trop. Gardée à tort, une écriture ne rend le
  // moteur que plus prudent, le temps de son expiration.
  _refusalSure(last) {
    return this.proto !== 'eiscp' && this.port !== EISCP_PORT && (last.confirm || last.at - (last.prevAt || 0) >= ALONE_MS);
  }
  // Volume absolu refusé pour de bon (passage au pas à pas) : aucune de ses consignes n'aura d'écho. Restées dans l'ordre
  // des réponses, elles prenaient l'écho des premiers pas, et l'avance s'arrêtait.
  _absRefused(path) { for (const x of this.io.filter((e) => e.key === path && e.kind === 'abs')) this._ioForget(x); }
  _ioForget(x) {
    if (!x) return;
    if (this.io.includes(x)) this.io.splice(this.io.indexOf(x), 1);
    if (this.flying.includes(x)) this.flying.splice(this.flying.indexOf(x), 1);
    if (this.unconfirmed.includes(x)) this.unconfirmed.splice(this.unconfirmed.indexOf(x), 1);
  }
  // Volume relu depuis sa dernière consigne : la réponse la plus récente répond à une écriture ou une question partie
  // après elle, et aucune consigne de ce volume n'attend plus son écho (voir volumeSettled dans le moteur)
  volumeSettledRead(path = 'volume') {
    const now = Date.now();
    if (this.io.some((x) => x.key === path && x.kind !== 'query' && now - x.at < 2 * STEP_ECHO_MS)) return false;
    return (this.volumeAnsweredAt[path] || 0) >= (this.volumeWrittenAt[path] || 0);
  }

  // Consigne absolue demandée depuis peu pour le réglage dont « up » est le pas « + » (null sinon). Une consigne déjà
  // écrite et pas encore confirmée compte aussi, la plus haute : un preset réglé à la limite puis une consigne plus basse
  // (curseur), l'écho du premier pas encore arrivé, et « + » partait de la seconde alors que l'ampli était à la limite.
  askedTarget(up) {
    const now = Date.now(), a = this.asked?.[up];
    let t = a && now - a.at < 2 * STEP_ECHO_MS ? a.target : null;
    for (const u of this.unconfirmed || []) if (u.up === up && now - u.at < 2 * STEP_ECHO_MS && (t == null || u.target > t)) t = u.target;
    return t;
  }

  // Un « + » de plus franchirait-il le plafond de sécurité (volumeCeiling, fourni par le moteur) ? Calculé comme le moteur
  // à la demande (stepGate) : depuis le volume connu ou la consigne absolue en route, pas déjà écrits sans écho compris,
  // pas de 1 dB supposé tant que sa taille n'est pas lue. Volume et consigne inconnus : le moteur en a décidé.
  // own : pas d'une avance pas à pas, dont la cible est la consigne en route (elle ne compte pas comme volume atteint).
  _overCeiling(v, own = false) {
    const max = this.volumeCeiling?.(VOLUME_ZONE[v.path]);
    if (!Number.isInteger(max)) return false;
    const cur = v.current(this.state), target = own ? null : this.askedTarget(v.up);
    const ref = Math.max(Number.isInteger(cur) ? cur : -1, Number.isInteger(target) ? target : -1);
    if (ref < 0) return false;
    const size = v.path === 'volume' ? Math.max(this.state.volumeStep || 1, this.stepLearned ? 1 : 2) : 1;
    return ref + size * (1 + this.pendingSteps(v.up).flying) > max;
  }

  // Consigne absolue de volume ramenée au plafond retenu par capVolume (inchangée sinon, ou si ce n'en est pas une)
  _capped(cmd) {
    const v = VOLUME_STEPS.find((x) => x.re.test(cmd)), max = v && this.caps?.[v.path];
    const m = v && v.re.exec(cmd);
    return m && Number.isInteger(max) && +m[1] > max ? String(max).padStart(m[1].length, '0') + cmd.slice(m[1].length) : cmd;
  }

  // Volume réglé par « + / − » seulement : refus du volume absolu constaté pour ce volume, ou famille connue pour cela
  isStepOnly(path = 'volume') { return !!this.stepOnly?.has(path) || STEP_ONLY_MODELS.test(this.state.model || ''); }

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
    // Un autre volume est en route (preset qui règle la zone 2 puis le volume principal) : celui-ci attend son tour.
    // Il le remplaçait, et le premier s'arrêtait après un seul pas.
    if (st && st.v !== v) { this.stepWait = (this.stepWait || []).filter((w) => w.v !== v); this.stepWait.push({ v, target }); return; }
    if (st) clearTimeout(st.timer);
    this.stepping = { v, target, n: 0, dir: 0, item: null };
    this._step();
  }
  // Fin d'une avance pas à pas : la suivante en attente démarre
  _stepEnd(st) {
    if (this.stepping !== st) return;
    clearTimeout(st.timer); this.stepping = null;
    if (this.asked) delete this.asked[st.v.up];   // arrivé, ou arrêté un cran sous la cible : plus rien en route
    // Liaison tombée entre-temps : les cibles en attente sont oubliées, jamais rejouées plus tard
    if (!this.sock || this.status !== 'connected') { this.stepWait = []; return; }
    const next = (this.stepWait || []).shift();
    if (next) this._stepTo(next.v, next.target);
  }

  // Montée pas à pas de ce volume, en cours ou en attente de son tour : abandonnée (voir send, pas « − »). Une descente
  // n'est jamais abandonnée par un « + ».
  _stepCancelUp(v) {
    const cur = v.current(this.state);
    if (this.stepWait) this.stepWait = this.stepWait.filter((w) => w.v !== v || (Number.isInteger(cur) && w.target <= cur));
    const st = this.stepping;
    // Sens pas encore fixé (cible déplacée pendant qu'un pas est en route, voir _stepTo) : c'est la cible qui le dit.
    // « − » ne voyait alors aucune montée à arrêter, et elle reprenait à l'écho du pas.
    if (!st || st.v !== v || st.dir < 0 || (!st.dir && Number.isInteger(cur) && st.target <= cur)) return;
    const i = st.item ? this.queue.indexOf(st.item) : -1;
    if (i >= 0) this.queue.splice(i, 1);   // pas suivant pas encore écrit : il ne part pas
    this._stepEnd(st);
  }

  // Plafond abaissé (limite de sécurité) : rien de ce qui est en route ne le dépasse. Une montée pas à pas, en cours ou
  // en attente, s'arrête au nouveau plafond (elle continuait jusqu'à son ancienne cible) ; une consigne absolue pas
  // encore écrite y est ramenée. Un pas déjà écrit arrive encore : au plus un cran au-dessus.
  // Le plafond est retenu : une consigne reposée plus tard (refus B00/E02, écho perdu) y est ramenée au moment d'être
  // écrite (voir _capped). Un « + » en file qui le franchirait n'est pas écrit (de 91 à 93 pour une limite ramenée à 91).
  capVolume(path, max) {
    const v = VOLUME_STEPS.find((x) => x.path === path);
    if (!v) return;
    (this.caps ||= {})[path] = max;
    for (const w of this.stepWait || []) if (w.v === v && w.target > max) w.target = max;
    for (const q of this.queue) q.cmd = this._capped(q.cmd);
    if (this.asked?.[v.up]?.target > max) this.asked[v.up].target = max;
    const st = this.stepping;
    // Pas « + » de l'utilisateur en file (pas celui d'une avance pas à pas, réglée plus bas) : chacun compte à partir du
    // volume connu et des pas déjà écrits sans écho. Volume inconnu : aucun ne part.
    const cur = v.current(this.state), size = path === 'volume' ? Math.max(this.state.volumeStep || 1, this.stepLearned ? 1 : 2) : 1;
    let ups = this.pendingSteps(v.up).flying;
    this.queue = this.queue.filter((q) => q.cmd !== v.up || q === st?.item || (Number.isInteger(cur) && cur + size * ++ups <= max));
    if (!st || st.v !== v || st.target <= max) return;
    st.target = max;
    const i = st.item ? this.queue.indexOf(st.item) : -1;
    if (i >= 0) { this.queue.splice(i, 1); this._step(); }   // pas suivant pas encore écrit : la nouvelle cible décide
  }

  // Zone qui vient de s'allumer (voir ZONE_AFTER_ON) : l'ampli, occupé à l'allumer, laisse parfois la question sur son
  // volume sans réponse. Volume toujours inconnu ZONE_AGAIN_MS plus tard : elle est reposée, une seule fois (le curseur
  // de la zone restait inactif jusqu'au premier « − / + »). Question pas encore partie (lecture en cours) : on attend.
  _zoneVolumeAgain(zone, q, waits = 15) {
    const sock = this.sock;
    clearTimeout(this.zoneTimers?.[zone]);
    const t = setTimeout(() => {
      if (this.sock !== sock || this.status !== 'connected' || this.state[zone]?.power !== true || this.state[zone].volume != null) return;
      if (this.lowQueue.includes(q)) { if (waits > 0) this._zoneVolumeAgain(zone, q, waits - 1); return; }
      if (!this.lowQueue.length) this.syncTotal = 0;
      this.lowQueue.push(q); this._pump();
    }, ZONE_AGAIN_MS);
    t.unref?.();
    (this.zoneTimers ||= {})[zone] = t;
  }

  // Taille d'un pas « + / − » du volume principal, lue sur l'écho : 1 unité (0,5 dB) en général, 2 (1 dB, mesuré sur un
  // VSX-827) sur les amplis à commandes réduites. Sert à ne dépasser ni la cible ni le plafond.
  // Rien n'est appris d'un pas parti d'un volume inconnu (l'écart se comptait depuis zéro), ni d'un pas parti de la butée
  // basse ou arrêté par elle (un demi-pas : de 0 à 1 sur un ampli dont la grille de 1 dB tombe sur les impairs) : un
  // ampli à pas de 1 dB passait alors pour un ampli à pas de 0,5 dB.
  // Taille d'un pas apprise sur l'écho d'un pas (VU/VD) : celui qui répond à ce pas d'après l'ordre des réponses, pas la
  // dernière commande écrite (un « VD » parti juste avant l'écho d'une consigne absolue faisait apprendre un faux pas).
  // Pas appris si l'écho va dans le sens du pas, et si aucune consigne absolue partie depuis n'attend encore son écho :
  // un pas ignoré par l'ampli prenait l'écho de la consigne suivante (120 après « − » : pas de 0,5 dB appris à tort).
  _learnStep(before, answered) {
    const d = Math.abs(this.state.volume - before);
    if (!Number.isInteger(before) || before <= 0 || this.state.volume <= 0) return;
    if (answered?.kind !== 'step' || Date.now() - answered.at > 1500 || !Number.isInteger(d) || d < 1 || d > 4) return;
    if (Math.sign(this.state.volume - before) !== (answered.cmd === 'VU' ? 1 : -1)) return;
    if (this.io.some((x) => x.key === 'volume' && x.kind === 'abs' && x.at >= answered.at)) return;
    this.state.volumeStep = d; this.stepLearned = true;
  }

  _step() {
    const st = this.stepping;
    if (!st) return;
    st.item = null;
    const zone = st.v.path === 'volume' ? null : this.state[st.v.path.split('.')[0]];
    const cur = zone && zone.power !== true ? null : st.v.current(this.state);
    if (!Number.isInteger(cur) && !st.n && !st.waited) {
      st.waited = true;
      clearTimeout(st.timer);
      st.timer = setTimeout(() => this._stepEnd(st), STEP_WAIT_MS);
      return;
    }
    const dir = Math.sign(st.target - cur);
    // En montée, on s'arrête un cran sous la cible plutôt que de la dépasser
    // Taille pas encore lue sur un écho (ampli reconnu « + / − » à l'instant) : supposée de 1 dB, comme pour la limite.
    // Supposée de 0,5 dB, la première montée dépassait d'un cran sa cible, et la limite de sécurité avec elle.
    const size = st.v.path === 'volume' ? Math.max(this.state.volumeStep || 1, this.stepLearned ? 1 : 2) : 1;
    if (!Number.isInteger(cur) || !dir || st.n >= 120 || (st.dir && dir !== st.dir) || (dir > 0 && st.target - cur < size)) { this._stepEnd(st); return; }
    st.dir = dir; st.n++; st.from = cur;
    st.item = { cmd: dir > 0 ? st.v.up : st.v.down, tries: 0 };
    this.queue.push(st.item);
    this._pump();
    clearTimeout(st.timer);
    st.timer = setTimeout(() => this._stepStalled(st), 1500);
  }
  // Avance sans écho de son dernier pas depuis 1,5 s. En descente, volume descendu depuis ce pas : son écho a été pris par
  // une écriture refusée gardée par prudence (« − » refusé « occupé » juste avant un preset), il est arrivé, l'avance
  // reprend ; elle s'arrêtait à 89 pour un preset à 79. En montée, elle s'arrête là (au pire sous sa cible).
  _stepStalled(st) {
    if (this.stepping !== st) return;
    const cur = st.v.current(this.state);
    // Sens remis à zéro par une cible déplacée pendant le pas (voir _stepTo) : c'est la cible qui le dit. L'avance s'arrêtait
    // à 89 pour une cible à 56 (curseur déplacé dès la connexion, rejoué d'après le rapport d'un VSX-824).
    const down = st.dir < 0 || (!st.dir && Number.isInteger(cur) && st.target < cur);
    if (down && Number.isInteger(cur) && Number.isInteger(st.from) && cur < st.from && !(st.item && this.queue.includes(st.item))) {
      for (const x of this.flying.filter((e) => e.auto && e.key === st.v.path)) this._ioForget(x);
      this._step();
      return;
    }
    this._stepEnd(st);
  }

  _pump() {
    if (this.timer || !(this.queue.length || this.lowQueue.length)) return;
    const now = Date.now();
    const later = (ms, held = false) => { this.held = held; this.timer = setTimeout(() => { this.timer = null; this.held = false; this._pump(); }, ms); };
    // Silence demandé avant de reposer une consigne de volume refusée (voir _onError)
    if (this.quietUntil > now) return later(this.quietUntil - now);
    this.quietUntil = 0;
    // Niveaux de canal en attente pendant que le menu des réglages audio est ouvert sur l'ampli (voir APA_MS), et relance
    // pas encore due (notBefore, voir _onError)
    const held = (c) => LEVEL_WRITE.test(c) && Date.now() - (this.apaAt || 0) < APA_MS;
    let ui = this.queue.findIndex((q) => !held(q.cmd) && !(q.notBefore > now));
    if (ui < 0 && !this.lowQueue.length) {
      const waits = this.queue.map((q) => Math.max(held(q.cmd) ? APA_MS - (now - this.apaAt) + 50 : 0, q.notBefore > now ? q.notBefore - now : 0));
      clearTimeout(this.holdTimer);
      this.holdTimer = setTimeout(() => this._pump(), Math.max(10, Math.min(...waits)));
      return;
    }
    const fromLow = ui < 0;
    if (fromLow && !this.heard && this.strange && this.hellos >= FOREIGN_HELLOS) { this.lastError = NOT_AVR; this.sock.destroy(); return; }
    if (fromLow && !this.heard && this.hellos && this.hellos < HELLO_MAX) {
      // L'ampli n'a encore rien dit depuis la connexion : la suite de la lecture attend, « ?P » est reposée (voir HELLO_MAX)
      const rest = this.helloMs - (now - this.helloAt);
      if (rest > 0) return later(Math.min(rest, 100), true);
      this.sock.write('?P\r');
      this.last = { cmd: '?P', tries: 0, user: false, at: now, prevAt: this.wroteAt || 0 };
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
    if (fromLow) this._noteLow(item.cmd);
    if (fromLow && this.refreshing && item.cmd !== '?P') this.mutedRun = (this.mutedRun || 0) + 1;
    if (fromLow) this.emit('sync', { remaining: this.lowQueue.length, total: this.syncTotal, next: item.cmd });
    if (fromLow && !this.lowQueue.length && this.refreshing && !this.readEnding) {
      this._recheck();
      // Lecture complète : tenue pour faite une fois la liaison prouvée vivante après cette dernière question (END_MS)
      if (!this.quickRead && this.state.power === true) {
        this.readEnding = Date.now();
        clearTimeout(this.endTimer);
        this.endTimer = setTimeout(() => this._readEnd(), this.endMs ?? Math.min(END_MS, Math.max(20, this.gapMs * 5)));
        this.endTimer.unref?.();
      } else this.refreshing = false;
    }
    // Relance différée (refus B00/E02) : jugée au moment de l'écrire, sur l'état de cet instant (voir _retryDrop)
    if (item.retry) { const why = this._retryDrop(item); if (why) { this._dropRetry(item, why); return this._pump(); } }
    // « + » de l'utilisateur : plafond relu au moment de l'écrire (voir _overCeiling). Une avance pas à pas s'arrête
    // d'elle-même sous sa cible, elle n'est pas concernée.
    const up = !fromLow && item !== this.stepping?.item && VOLUME_STEPS.find((v) => v.up === item.cmd);
    if (up && this._overCeiling(up)) { this.emit('linkInfo', `guard=ceiling code=${item.cmd}`); return this._pump(); }
    // Pas d'une avance pas à pas : recalculé au moment de l'écrire, depuis le volume relu et les pas du même sens encore
    // sans écho (de l'utilisateur ou de l'avance). Calculé au départ, il dépassait sa cible, et la limite avec elle ; en
    // descente, un « − » de l'utilisateur en route la faisait passer sous la cible.
    const st = this.stepping;
    if (st && item === st.item && (item.cmd === st.v.up || item.cmd === st.v.down)) {
      const cur = st.v.current(this.state), size = st.v.path === 'volume' ? Math.max(this.state.volumeStep || 1, this.stepLearned ? 1 : 2) : 1;
      const now = Date.now(), inFlight = this.flying.filter((x) => x.cmd === item.cmd && now - x.at < STEP_ECHO_MS).length;
      const over = item.cmd === st.v.up ? cur + size * (1 + inFlight) > st.target || this._overCeiling(st.v, true) : cur - size * inFlight <= st.target;
      if (!Number.isInteger(cur) || over) {
        this.emit('linkInfo', `guard=step code=${item.cmd}`);
        this._stepEnd(st);
        return this._pump();
      }
    }
    // Allumage depuis la veille : Pioneer demande d'abord un retour chariot seul pour réveiller l'ampli, puis « PO »
    // 100 ms plus tard. Sans cela certains modèles (VSX-827, VSX-828…) ignorent la commande.
    if (item.cmd === 'PO' && this.state.power !== true && !item.woke) {
      this.sock.write('\r');
      this.last = null;
      this.queue.unshift({ ...item, woke: true });
      this.timer = setTimeout(() => { this.timer = null; this._pump(); }, 100);
      return;
    }
    // Consigne de volume reposée (refus B00/E02, écho perdu) ou restée en file : le plafond est relu au moment de l'écrire.
    // Abaissé entre-temps, il ne l'arrêtait pas (151 reposé pour une limite ramenée à 125).
    if (!fromLow) item.cmd = this._capped(item.cmd);
    const before = this.wroteAt || 0;
    this.sock.write(item.cmd + '\r');
    // prevAt : écriture précédente (voir _refusalSure)
    this.last = { cmd: item.cmd, tries: item.tries, user: !fromLow, at: Date.now(), confirm: !!item.confirm, prevAt: this.wroteAt || 0 };
    this.wroteAt = this.last.at;
    if (item.cmd === 'PO') this.poweredAt = this.wroteAt;
    if (ZONE_ON[item.cmd]) (this.zonePoweredAt ||= {})[ZONE_ON[item.cmd]] = this.wroteAt;
    this._ioWritten(item.cmd, this.wroteAt, fromLow, !!st && item === st.item);
    // Déjà écrit depuis la dernière réponse, et plus rien reçu depuis un moment : la liaison est peut-être morte
    if (before > (this.lastRx || 0) && this.wroteAt - (this.lastRx || 0) > this.silentMs) this._probeNow();
    if (!fromLow) (this.lastByKey ||= {})[resourceOf(item.cmd)] = item.cmd;
    if (item.retry) item.retry = { ...item.retry, cmd: item.cmd };   // valeur changée en attendant son tour (voir send)
    // Un ampli muet n'est pas lent : rien ne compte tant qu'il n'a pas parlé, et un silence remet le rythme à zéro
    if (fromLow && this.heard) {
      const at = this.last.at, code = item.cmd.slice(1);
      if (at - (this.lastRx || 0) > LOW_SILENT_MS) { this.lowAsked = []; this.lowExtra = 0; }
      while (this.lowAsked.length && at - this.lowAsked[0].at > LOW_SILENT_MS) this.lowAsked.shift();
      if (code !== 'FL') this.lowAsked.push({ key: ASK_ECHO[code] || code, at });
      if (this.lowAsked.length > 2 && this.lowExtra < LOW_EXTRA_MAX) this.lowExtra = Math.min(LOW_EXTRA_MAX, this.lowExtra + LOW_STEP_MS);
    }
    if (fromLow) { this.lowOpen = this.last.at; if (!this.heard) { this.hellos++; this.helloAt = this.last.at; } }
    else this.userAt = this.last.at;
    if (!fromLow && item.tries) this.emit('linkInfo', `writeRetry=${item.tries} reason=${item.reason || 'silent'}`);
    if (!fromLow && this.stats) { this.stats.sent++; if (item.tries) this.stats.retried++; }
    this.emit('sent', item.cmd);
    // Commandes réduites : « 0005SR » y passe au mode suivant, comme la touche de la télécommande. Souvent sans réponse, elle
    // partait trois fois et sautait deux modes (relevé sur un VSX-529) : elle n'est jamais renvoyée.
    const cycles = this.state.limited && MODE_WRITE.test(item.cmd);
    if (!fromLow && !cycles && idempotent(item.cmd) && (item.tries < 2 || (item.tries === 2 && ZONE_VOLUME.test(item.cmd)))) this._expectReply(item);
    // Après une commande de l'utilisateur, on laisse à l'ampli le temps de répondre avant de reprendre les interrogations :
    // une erreur éventuelle est ainsi attribuée à la bonne commande. Consigne de volume reposée pour confirmation : rien
    // d'autre avant sa réponse.
    const wait = item.confirm ? Math.max(this.gapMs, QUIET_MS) : !fromLow && !this.queue.length && this.lowQueue.length ? Math.max(this.gapMs, 250) : fromLow ? this.gapMs + (this.lowExtra || 0) : this.gapMs;
    later(wait);
  }

  // Consigne de l'utilisateur sans réponse correspondante (écho ou erreur) : renvoyée, deux fois au plus.
  _expectReply(item) {
    // Niveau d'une enceinte : seul l'écho de cette enceinte compte (« L__56CLV » → « CLVL__56 »). Celui d'une autre
    // enceinte de la même série marquait la commande perdue comme arrivée : jamais relancée.
    const clv = CLV_WRITE.exec(item.cmd);
    const code = item.cmd.replace(/^\d+/, '');
    const prefix = clv ? `CLV${clv[1]}` : ECHO[code] || code, key = keyOf(item.cmd);
    // echo : la réponse exacte attendue d'une consigne à valeur (« 47ZGB » → « ZGB47 »)
    const arg = clv ? clv[2] : /^\d+/.exec(item.cmd)?.[0];
    const p = { prefix, seen: false, cmd: item.cmd, key, echo: arg ? prefix + arg : null }, at = Date.now();
    const socket = this.sock;
    (this.expects ||= []).push(p);
    setTimeout(() => {
      if (this.sock !== socket) return;
      this.expects = this.expects.filter((x) => x !== p);
      if (p.seen || !this.sock || this.status !== 'connected') return;
      if (this.lastRx <= at) this._probeNow();   // pas un octet depuis l'envoi
      // Tonalité ou mode suivis de « NOT AVAILABLE » sur l'afficheur, sans code d'erreur (VSX-921) : c'est un refus, la
      // renvoyer deux fois n'y changeait rien
      if ((this.notAvailAt || 0) >= at && (TONE_WRITE.test(item.cmd) || MODE_WRITE.test(item.cmd))) { this._dropRetry(item, 'notAvailable'); return; }
      // Même jugement qu'une relance après refus : remplacée par une demande plus récente du même réglage (un « − »
      // compris), ou zone passée en veille depuis l'envoi
      const why = this._retryDrop(item);
      if (why) { this._dropRetry(item, why); return; }
      // Volume de zone ignoré trois fois par un ampli qui répond au reste (VSX-1028 : seize « nnZV » sans un mot) : dit, au
      // lieu de laisser le curseur sans effet. Pas si la zone est déjà à ce volume.
      if (item.tries >= 2) {
        const v = VOLUME_STEPS.find((x) => x.re.test(item.cmd));
        if (this.lastRx > at && v && v.current(this.state) !== +v.re.exec(item.cmd)[1]) this._refused(item.cmd, 'silent');
        return;
      }
      // Relance marquée comme telle : remplacée par une demande plus récente si elle attend encore son tour dans la file
      this.queue.unshift({ cmd: item.cmd, tries: item.tries + 1, retry: { code: 'silent', at, cmd: item.cmd } });
      this._pump();
    }, this.lostMs).unref?.();
  }

  // Interrogation complète : l'essentiel d'abord, puis noms d'entrées, mémoires tuner et réglages système.
  // Ampli à commandes réduites déjà reconnu : seulement ce qu'il sait dire, sauf lecture complète demandée (diagnostic).
  refresh({ full = false, quick = false } = {}) {
    const low = { low: true };
    this._endClear();
    this.acks = 0; this.mutedRun = 0; this.fullRead = full; this.quickRead = quick && !full;
    // Lecture partielle d'un ampli déjà connu : son modèle est redemandé, un autre appareil a pu prendre l'adresse
    if (!full && !this.seeded && this.state.model && this.state.model !== PLACEHOLDER_MODEL) this.seeded = this.state.model;
    // Et sa MAC, quand il la donne : c'est elle qui identifie l'ampli (sauvegarde Solo, changement d'adresse)
    const identity = this.seeded ? ['?RGD', ...(this.state.mac && this.proto !== 'eiscp' && this.port !== EISCP_PORT ? ['?SVB'] : [])] : [];
    this.syncTotal = this.lowQueue.length;
    if (this.state.limited && !full) for (const q of LIMITED_QUERIES) this.send(q, low);
    else if (this.quickRead) {
      this.quickOff = this.state.power === false;   // relue en entier à l'allumage (voir l'écho de « ?P »)
      for (const q of [...quickQueries(this.state), ...identity]) if (this._asks(q)) this.send(q, low);
    }
    else if (!full && this.resumeQueue?.length) {
      // Lecture interrompue : l'état courant, puis la suite là où elle s'était arrêtée (pas de retour au début)
      const rest = this.resumeQueue; this.resumeQueue = null;
      for (const q of [...new Set([...quickQueries(this.state), ...identity, ...rest])]) if (this._asks(q)) this.send(q, low);
    }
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
      // Zone allumée dont le volume n'est pas venu : son curseur reste inactif tant qu'il est inconnu
      for (const [path, asks] of Object.entries(ZONE_AFTER_ON)) { const z = s[path.split('.')[0]]; if (z?.power === true && z.volume == null && this._asks(asks[0])) miss.push(asks[0]); }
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

module.exports = { Avr, FULL_QUERIES };
