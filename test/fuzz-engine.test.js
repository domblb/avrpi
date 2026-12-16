'use strict';
// Simulation de pannes (plan de fiabilisation, phase 7) : des suites d'actions tirées au hasard, à graine fixe, sur trois
// amplis simulés (a et b classiques, chacun sa MAC ; c en eISCP, avec ou sans fiche NRI, pas de 0,5 ou 1 dB). Réponses
// retardées (dans l'ordre, comme sur une liaison TCP), refusées (B00, E02) ou absentes ; volume changé au bouton de
// l'ampli, parfois au-delà de la limite de l'appli ; actions en rafale, juste après une connexion. Horloge simulée : des
// dizaines de secondes de jeu en une fraction de seconde. Règles vérifiées :
//  I1 rien n'arrive à un ampli sans action de l'utilisateur depuis le passage sur lui (sauf la remise des niveaux
//     d'origine après un Solo interrompu) ;
//  I3 (amplis classiques) une consigne absolue de volume ou d'entrée n'est jamais renvoyée après une demande plus
//     récente du même réglage, un « − » compris ;
//  I4 l'appli ne monte jamais le volume au-delà du plafond en vigueur (un seul pas à l'aveugle, volume encore inconnu) ;
//  I7 des niveaux laissés à l'écoute isolée ont toujours leur sauvegarde Solo.
// En cas d'échec, la graine est dans le message : FUZZ_SEED=<graine> la rejoue, FUZZ_TRACE=1 joint les derniers
// événements. FUZZ_SEEDS=<n> en tire n (200 par défaut).
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createDevice } = require('../lib/fake-device');
const { createEiscpDevice } = require('../lib/fake-eiscp');
const { frame, createDeframer } = require('../lib/eiscp');

// Générateur pseudo-aléatoire à graine (mulberry32)
function prng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
}

const ORIGINAL_LEVELS = [54, 50, 52, ...Array(14).fill(50)];
const ORIGINAL_ILV = ORIGINAL_LEVELS.map((v) => String(v).padStart(2, '0')).join('') + 'ILV';
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

async function runSeed(t, seed) {
  const rnd = prng(seed);
  const violations = [];
  const trace = [], soloTrace = [], log = (s) => {
    const line = `${Date.now() % 1e6} ${s}`;
    trace.push(line); if (trace.length > 30) trace.shift();
    if (/ILV|solo|choix|E02|B00/.test(s)) { soloTrace.push(line); if (soloTrace.length > 40) soloTrace.shift(); }
  };
  const report = (s, lines = trace) => violations.push(process.env.FUZZ_TRACE ? `${s}\n    ${lines.join('\n    ')}` : s);
  let cfg = { commandDelay: 30, maxVolume: rnd.pick([101, 121, 141, 161]) };
  const ceilingDb = () => (cfg.maxVolume - 161) / 2;

  // Amplis : volume en dB (0 dB = référence), droit de recevoir une commande, dernier changement au bouton
  const devices = {};
  for (const [host, mac] of [['a', '0200000000AA'], ['b', '0200000000BB']]) {
    const dev = createDevice({ demo: true, profile: 'fy11' });
    dev.state.volume = clamp(cfg.maxVolume + 2 * rnd.int(-20, 4), 0, 185);
    dev.state.levels = [...ORIGINAL_LEVELS];
    const handle = dev.handle;
    dev.handle = (cmd) => (cmd === '?SVB' ? [`SVB${mac}`] : handle(cmd));
    devices[host] = { host, dev, port: 23, db: () => (dev.state.volume - 161) / 2,
      knob: (db) => { dev.state.volume = clamp(161 + 2 * Math.round(db), 0, 185); return `VOL${String(dev.state.volume).padStart(3, '0')}\r\n`; } };
  }
  {
    const step = rnd.pick([0.5, 1]), dev = createEiscpDevice({ nri: rnd.chance(0.5), zones: { 1: { volstep: step === 1 ? 1 : 0 } } });
    const count = (db) => clamp(Math.round((82 + db) / step), 0, Math.round(100 / step));
    dev.state.MVL = count(ceilingDb() + rnd.int(-20, 4));
    devices.c = { host: 'c', dev, port: 60128, eiscp: true, db: () => dev.state.MVL * step - 82,
      knob: (db) => { dev.state.MVL = count(db); return frame(`!1MVL${hex2(dev.state.MVL)}\x1a\r\n`); } };
  }
  for (const d of Object.values(devices)) Object.assign(d, { actedSince: false, knobAt: -Infinity, hist: {}, asked: {} });
  // I3, jugée sur l'ordre des écritures reçues par l'ampli : chaque demande d'une consigne absolue (volume, entrée) en
  // permet une écriture. Une écriture de plus est une relance : périmée si une commande différente du même réglage (un
  // pas compris) est partie depuis la dernière écriture de cette consigne.
  const RESOURCE = [[/^(\d{3}VL|VU|VD)$/, 'volume'], [/^\d{2}FN$/, 'input']];
  const resourceOf = (cmd) => RESOURCE.find(([re]) => re.test(cmd))?.[1];
  const stale = (d, res, cmd) => {
    if (d.asked[cmd] > 0) { d.asked[cmd]--; return false; }
    const h = d.hist[res] || [];
    let last = -1;
    for (let i = 0; i < h.length; i++) if (h[i] === cmd) last = i;
    return last >= 0 && h.slice(last + 1).some((w) => w !== cmd);
  };
  let current = null;   // ampli choisi en dernier par l'utilisateur

  class Link extends EventEmitter {
    constructor(d) { super(); this.d = d; this.blinds = 0; if (d) d.link = this; setTimeout(() => (d ? this.emit('connect') : this.emit('error', new Error('no route'))), 0); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    destroy() { this.dead = true; setTimeout(() => this.emit('close'), 0); }
    // Une liaison TCP rend les réponses dans l'ordre : un retard repousse aussi celles qui suivent
    reply(data, ms, text) {
      if (!data) return;
      const at = Math.max(Date.now() + ms, this.nextAt || 0);
      this.nextAt = at;
      setTimeout(() => { if (!this.dead) { log(`${this.d.host} -> ${text}`); this.emit('data', data); } }, at - Date.now());
    }
    receive(cmd, query, run) {
      const d = this.d;
      if (!query && cmd !== ORIGINAL_ILV && !d.actedSince) report(`I1 ${d.host} a reçu ${cmd} sans action de l'utilisateur depuis le passage sur lui`);
      const res = !d.eiscp && resourceOf(cmd);
      if (res) {
        if (/^\d/.test(cmd) && stale(d, res, cmd)) report(`I3 ${d.host} : ${cmd} renvoyé après une commande plus récente du même réglage`);
        (d.hist[res] ||= []).push(cmd);
      }
      const fault = query ? 'ok' : rnd.pick(['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'late', 'busy', 'busy', 'silent']);
      if (!query) log(`${d.host} <- ${cmd} ${fault} (appli : volume ${avr.state.volume}, plafond ${cfg.maxVolume})`);
      if (fault === 'busy' && !d.eiscp) return this.reply(`${rnd.pick(['B00', 'E02'])}\r\n`, rnd.int(5, 80), 'refus');
      if (fault === 'busy' || fault === 'silent') return;
      // Volume encore inconnu de l'appli (classique) : un seul pas part à l'aveugle, annulé dès que le volume est connu
      const blind = !d.eiscp && cmd === 'VU' && avr.state.volume == null;
      if (cmd === 'VU' && !blind) this.blinds = 0;
      if (blind && ++this.blinds > 1) report(`I4 ${d.host} : plusieurs « + » à l'aveugle`);
      const before = d.db(), out = run(), after = d.db();
      // Juste après un changement au bouton de l'ampli, l'appli ne peut pas encore le savoir
      const known = Date.now() - d.knobAt > 1000;
      if (known && !blind && after > before && after > ceilingDb() + 0.01) report(`I4 ${d.host} : ${cmd} porte le volume de ${before} à ${after} dB (plafond ${ceilingDb()} dB)`);
      this.reply(out, fault === 'late' ? rnd.int(300, 900) : rnd.int(5, 120), String(out).replace(/[^\x20-\x7e]/g, '').slice(0, 40));
    }
  }
  class Classic extends Link {
    write(raw) {
      for (const cmd of String(raw).split('\r').filter(Boolean)) {
        this.receive(cmd, cmd.startsWith('?'), () => this.d.dev.handle(cmd).map((l) => l + '\r\n').join(''));
      }
    }
  }
  class Eiscp extends Link {
    constructor(d) { super(d); this.io = d.dev.stream(); this.df = createDeframer(); }
    write(raw) {
      for (const body of this.df(typeof raw === 'string' ? raw : raw.toString('latin1'))) this.receive(body, body.endsWith('QSTN'), () => this.io(frame(`!1${body}\r`)));
    }
  }
  const avr = new Avr({ createSocket: (host) => (devices[host]?.eiscp ? new Eiscp(devices[host]) : new Classic(devices[host] || null)) });
  let presets = [
    { id: 'p1', name: 'Film', data: { volume: cfg.maxVolume, mute: false } },
    { id: 'p2', name: 'Nuit', data: { volume: cfg.maxVolume - 40 } },
    { id: 'p3', name: 'Mesuré', data: { volume: cfg.maxVolume - 4 }, verifiedVolumes: { main: true, z2: false } },
  ];
  const store = { getConfig: () => cfg, saveConfig: (c) => { cfg = c; }, loadPresets: () => presets, savePresets: (l) => { presets = l; } };
  const engine = createEngine({ avr, store, discoverFn: async () => [], identifyFn: async () => null });
  avr.gapMs = 30;
  const post = (path, body) => engine.handle('POST', path, body).catch((e) => ({ status: 500, body: { error: e.message } }));
  // Horloge simulée : chaque pas de 10 ms laisse passer les promesses en attente
  const flush = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
  const advance = async (ms) => { for (let i = 0; i < ms; i += 10) { t.mock.timers.tick(10); await flush(); } };
  const pause = () => advance(rnd.chance(0.3) ? rnd.int(0, 30) : rnd.int(20, 450));   // parfois en rafale
  const choose = async (host) => {
    current = host;
    log(`choix de ${host}`);
    // L'ampli visé n'a encore rien demandé sur la nouvelle liaison. La demande de connexion est traitée avant toute
    // minuterie, comme dans l'appli : ce qui attendait encore pour l'ancien ampli meurt avec sa liaison.
    devices[host].actedSince = false;
    void post('/api/connect', { host, port: devices[host].port, ...(devices[host].eiscp ? { proto: 'eiscp' } : {}) });
    await flush();
    await advance(rnd.chance(0.3) ? rnd.int(0, 40) : rnd.int(200, 900));
  };
  // L'utilisateur agit : l'ampli choisi y a droit à partir de maintenant. asked : consigne absolue demandée (pour I3)
  const act = (path, body, asked = null) => {
    log(`action ${path} ${JSON.stringify(body)}`);
    const d = devices[current];
    d.actedSince = true;
    if (asked) d.asked[asked] = (d.asked[asked] || 0) + 1;
    void post(path, body);
  };
  const vl = (v) => `${String(v).padStart(3, '0')}VL`;
  const preset = (id) => { const p = presets.find((x) => x.id === id); return act(`/api/presets/${id}/apply`, {}, vl(Math.min(p.data.volume, cfg.maxVolume))); };
  const actions = [
    () => { const v = rnd.int(40, 185); act('/api/cmd', { name: 'volumeSet', arg: v }, v <= cfg.maxVolume ? vl(v) : null); },
    () => act('/api/cmd', { name: 'volumeUp' }),
    () => act('/api/cmd', { name: 'volumeUp' }),
    () => act('/api/cmd', { name: 'volumeDown' }),
    () => act('/api/cmd', { name: 'volumeDown' }),
    () => preset(rnd.pick(['p1', 'p2', 'p3'])),
    () => act('/api/cmd', { name: rnd.pick(['muteOn', 'muteOff']) }),
    () => { const i = rnd.pick(['01', '04', '25']); act('/api/cmd', { name: 'inputSet', arg: i }, `${i}FN`); },
    () => act('/api/solo', { index: rnd.int(0, 2) }),
    () => act('/api/solo', { restore: true }),
    () => {
      // Limite abaissée : une consigne en route y est ramenée (comme si elle avait été demandée à cette valeur)
      const v = Math.max(81, cfg.maxVolume - 2 * rnd.int(1, 10));
      log(`limite ${v}`);
      for (const d of Object.values(devices)) d.asked[vl(v)] = (d.asked[vl(v)] || 0) + 1;
      void post('/api/config', { maxVolume: v });
    },
    () => {
      // Bouton de volume de l'ampli : l'ampli l'annonce de lui-même
      const d = devices[current], link = d.link;
      if (!link || link.dead) return;
      d.knobAt = Date.now();
      const out = d.knob(ceilingDb() + rnd.int(-20, 6));
      log(`${d.host} bouton ${d.db()} dB`);
      link.reply(out, 0, 'bouton');
    },
  ];
  try {
    await choose(rnd.pick(['a', 'c']));
    await advance(rnd.chance(0.5) ? rnd.int(0, 40) : 1500);
    for (let i = 0; i < 40; i++) {
      if (rnd.chance(0.08)) await choose(rnd.pick(Object.keys(devices).filter((h) => h !== current)));
      else rnd.pick(actions)();
      await pause();
    }
    // Fin du jeu : Solo relâché, puis le temps que relances, relectures et restaurations se terminent
    act('/api/solo', { restore: true });
    await advance(20000);
  } finally {
    avr.wanted = false; avr.disconnect(); avr.removeAllListeners();
  }
  for (const d of Object.values(devices)) {
    const levels = d.dev.state.levels;
    if (levels && levels.some((v, i) => v !== ORIGINAL_LEVELS[i]) && cfg.soloBackup?.host !== d.host) report(`I7 ${d.host} : niveaux ${levels.slice(0, 4).join(',')}… sans sauvegarde Solo`, soloTrace);
  }
  return violations;
}

const only = process.env.FUZZ_SEED ? [Number(process.env.FUZZ_SEED)] : null;
const seeds = only || Array.from({ length: Number(process.env.FUZZ_SEEDS) || 200 }, (_, i) => 1000 + i);

test(`simulation de pannes : ${seeds.length} graine(s), aucune règle du moteur enfreinte`, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_700_000_000_000 });
  const failures = [];
  for (const seed of seeds) {
    const v = await runSeed(t, seed);
    if (v.length) failures.push(`graine ${seed} : ${[...new Set(v)].slice(0, 3).join(' | ')}`);
  }
  assert.deepEqual(failures, []);
});
