'use strict';
// Point d'entrée de l'APK : le moteur de l'appli tourne dans la WebView. On remplace fetch('/api/…') et EventSource('/events')
// par des appels directs, ce qui laisse l'interface identique à la version navigateur.
const { Capacitor, registerPlugin } = require('@capacitor/core');
const { isLocalApi } = require('./route');
const { Avr } = require('../../lib/avr');
const { createEngine } = require('../../lib/engine');
const { createProbes, deviceFromXml, rankPrefixes, discoverWith, parseEcn, eiscpPortsFor, CONTROL_PORTS, EISCP_PORT } = require('../../lib/discovery-core');
const { createSocketFactory, startDemo } = require('./socket');
const { createBackground } = require('./background');
const { createJsonCache } = require('./json-cache');
const { createSettingsCopy } = require('./settings-copy');
const { APP_INFO } = require('../../public/version');

const plugin = Capacitor.isNativePlatform() ? registerPlugin('PioneerNet') : null;
const createSocket = createSocketFactory(plugin);
const probes = createProbes(createSocket);

/* --- stockage : réglages et préréglages dans la WebView --- */
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } };
// La WebView n'écrit son stockage sur le disque qu'avec retard : si Android ferme l'appli juste après, la lecture gardée
// était perdue et tout était relu. Elle est donc copiée aussi dans le stockage natif, écrit sur-le-champ : à chaque
// nouvelle lecture (at) et à chaque mise à jour de la lecture gardée (rev, réglage changé depuis).
let cacheTag = '';
const config = createJsonCache(localStorage, 'pioneer.config', () => ({}));
const loadPresets = () => { const l = read('pioneer.presets', []); return Array.isArray(l) ? l : []; };
const copy = createSettingsCopy({ storage: localStorage, save: (value) => { plugin?.saveCache?.({ key: 'settings', value }).catch(() => {}); } });
const store = {
  getConfig: config.get,
  saveConfig: (c) => {
    config.set(c);
    copy.changed(c, loadPresets());
    const tag = c?.cache?.at ? `${c.cache.at}.${c.cache.rev || 0}` : '';
    if (tag && tag !== cacheTag) { cacheTag = tag; plugin?.saveCache?.({ value: JSON.stringify(c.cache) }).catch(() => {}); }
  },
  loadPresets, savePresets: (l) => { write('pioneer.presets', l); copy.changed(config.get(), l); },
};

/* --- découverte : SSDP natif (multicast) et ECN eISCP natif (diffusion UDP), puis balayage TCP du sous-réseau --- */
// Réponses ECN brutes du greffon ({ host, data } : texte latin1), lues comme sur le serveur (parseEcn) ; le texte brut
// n'est gardé nulle part. Greffon ancien sans « ecn » (appel refusé) : SSDP et balayage TCP seulement.
// ecnPorts : port annoncé par hôte à la dernière recherche, en mémoire seulement. L'identification et le diagnostic
// testent ce port (60129…) en plus du 60128 ; l'identifiant (ecnId) reste sur la fiche, jamais copié ici.
let ecnPorts = new Map();
const ecnFrom = (responses) => {
  const list = (Array.isArray(responses) ? responses : []).map((r) => parseEcn(r?.host, r?.data)).filter((d) => d?.host);
  ecnPorts = new Map(list.map((d) => [d.host, d.port]));
  return list;
};
const eiscpPorts = (h) => eiscpPortsFor(h, { announced: ecnPorts, saved: store.getConfig() });
const avr = new Avr({ createSocket });
// Android 16+ : accès au réseau local (permission d'exécution ; ignorée sur les versions antérieures). Demandée une fois,
// au lancement, et attendue avant toute connexion ou recherche : avec l'API 37, une tentative partie avant l'accord échoue
// (l'ampli mémorisé passait pour injoignable). Refusée ou indisponible : on essaie quand même, l'échec est alors expliqué.
let permission = null;
const localNetwork = () => (permission ||= plugin ? plugin.requestPermissions().catch(() => null) : Promise.resolve(null));
async function discoverFn({ onProgress = () => {}, avoid, stop } = {}) {
  if (!plugin) return { found: [] };
  await localNetwork();
  return discoverWith({
    ssdp: async () => ((await plugin.ssdp({ timeout: 3000 })).responses || []).map((r) => deviceFromXml(r.host, r.xml)).filter(Boolean),
    ecn: typeof plugin.ecn === 'function' ? async () => ecnFrom((await plugin.ecn({ timeout: 3000 })).responses) : null,
    networks: async () => rankPrefixes((await plugin.localAddresses()).addresses.map((a) => a.split('.').slice(0, 3).join('.'))),
    scan: (o) => probes.scan(o),
    scanOpts: { concurrency: 48, timeout: 800, retryTimeout: 2000 },
    onProgress, avoid, stop,
  });
}

// Port eISCP (60128, ou annoncé : 60129…) : il ne comprend pas « ?P ». Le réveil d'un port muet y repose la question eISCP.
const wakeFn = (h, p) => (p === EISCP_PORT || eiscpPorts(h).includes(p) ? probes.askEiscp(h, p, 5000, { patience: 25000, every: 1000 }).then((r) => r.ok) : probes.wake(h, p));
const engine = createEngine({ avr, store, discoverFn,
  identifyFn: (h) => probes.identify(h, CONTROL_PORTS, undefined, { eiscpPorts: eiscpPorts(h) }),
  diagnoseFn: (h) => probes.diagnose(h, CONTROL_PORTS, undefined, { eiscpPorts: eiscpPorts(h) }),
  wakeFn, idFn: (h, p) => probes.askIdentity(h, p), upnpMacFn: (h) => probes.upnpMac(h), netProbeFn: probes.netProbe, startDemo,
  // Greffon ancien sans « wol » : l'appel est refusé, le moteur s'en tient aux tentatives de connexion
  wolFn: plugin ? (mac) => localNetwork().then(() => plugin.wol({ mac })).then(() => true) : null });

/* --- remplacement du transport HTTP/SSE --- */
const realFetch = window.fetch.bind(window);
window.fetch = async (url, opts = {}) => {
  if (!isLocalApi(url, location.href)) return realFetch(url, opts);
  const u = new URL(url, location.href);
  let body = {};
  try { body = opts.body ? JSON.parse(opts.body) : {}; } catch { /* corps vide */ }
  const r = await engine.handle((opts.method || 'GET').toUpperCase(), u.pathname, body);
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
};

class LocalEventSource {
  constructor() {
    this.handlers = {};
    this.unsub = engine.subscribe((ev, data) => this._fire(ev, data));
    setTimeout(() => this._fire('init', engine.snapshot()), 0);
  }
  addEventListener(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
  close() { this.unsub(); }
  _fire(ev, data) { for (const fn of this.handlers[ev] || []) fn({ data: JSON.stringify(data) }); }
}
window.EventSource = LocalEventSource;
window.PIONEER_NATIVE = {
  native: !!plugin, version: APP_INFO.version,
  // Boutons de volume du téléphone → volume de l'ampli (activé seulement quand l'option est cochée et l'ampli connecté)
  setVolumeKeys: (on) => { if (plugin) plugin.setVolumeKeys({ enabled: !!on }).catch(() => {}); },
  // Robot de test de Google (Firebase Test Lab) : l'appli n'y est ni comptée ni rapportée (voir createSiteFetch)
  testLab: () => (plugin ? plugin.isTestLab().then((r) => r.testLab === true) : Promise.resolve(false)),
  // Numéro de version Android installé (versionCode), joint aux rapports
  appBuild: () => (plugin ? plugin.appBuild().then((r) => r.build) : Promise.resolve(null)),
  // Rapport de diagnostic (fichier joint au mail ou partagé) et liens externes
  shareReport: (r) => plugin.shareReport(r),
  openUrl: (url) => { plugin?.openUrl({ url }).catch(() => {}); },
};

/* --- arrière-plan : l'ampli n'accepte qu'un client à la fois. Après une minute en arrière-plan on libère la connexion
   (télécommande d'origine, PC…) ; au retour on se reconnecte, ce qui relit aussi tout l'état. --- */
const background = createBackground({ avr, isDemo: () => engine.isDemo() });
// Wi-Fi revenu (signalé par Android) : nouvelle tentative de connexion sans attendre
plugin?.addListener?.('wifiAvailable', () => avr.retryNow());
document.addEventListener('visibilitychange', () => { if (document.hidden) { engine.flushCache(); background.hidden(); } else background.visible(); });

/* --- reconnexion automatique à l'ampli mémorisé --- */
window.addEventListener('DOMContentLoaded', async () => {
  // Réglages d'abord (limite de volume, Solo, adresse, presets) : la lecture gardée se compare à l'adresse retenue
  const kept = await plugin?.loadCache?.({ key: 'settings' }).catch(() => null);
  const back = copy.restore(kept?.value, store.getConfig(), loadPresets());
  if (back) {
    config.set(back.config); write('pioneer.presets', back.presets);
    engine.settingsRestored();
  }
  // Copie native plus récente que celle de la WebView (appli fermée avant l'écriture sur disque) : c'est elle qui vaut
  const saved = await plugin?.loadCache?.().catch(() => null);
  let k = null;
  try { k = saved?.value ? JSON.parse(saved.value) : null; } catch { k = null; }
  const c0 = store.getConfig();
  const newer = (a, b) => (a.at || 0) > (b?.at || 0) || ((a.at || 0) === (b?.at || 0) && (a.rev || 0) > (b?.rev || 0));
  if (k?.host && k.host === c0.host && newer(k, c0.cache)) config.set({ ...c0, cache: k });
  await localNetwork();
  const c = store.getConfig();
  if (c.host && c.port && avr.status === 'disconnected' && !avr.host) { avr.connect(c.host, c.port, c.proto); avr.wake(); }
});
