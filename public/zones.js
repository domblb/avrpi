'use strict';
// Zones secondaires : définitions, échelle de volume, plafond et cible des touches de volume du téléphone.
// Logique pure (aucun DOM) : utilisée par l'interface et par les tests Node. Le plafond reste imposé par le moteur ;
// ici on évite seulement d'envoyer des requêtes que le moteur refuserait (et un message d'erreur à chaque répétition).
const Zones = (() => {
  const DEFS = [
    { id: 'z2', title: 'Zone 2', on: 'z2PowerOn', off: 'z2PowerOff', muteOn: 'z2MuteOn', muteOff: 'z2MuteOff', up: 'z2VolUp', down: 'z2VolDown', vol: 'z2VolSet', input: 'z2InputSet' },
    { id: 'z3', title: 'Zone 3', on: 'z3PowerOn', off: 'z3PowerOff', muteOn: 'z3MuteOn', muteOff: 'z3MuteOff', up: 'z3VolUp', down: 'z3VolDown', vol: 'z3VolSet', input: 'z3InputSet' },
    { id: 'hdz', title: 'HDZone', on: 'hdzPowerOn', off: 'hdzPowerOff', muteOn: 'hdzMuteOn', muteOff: 'hdzMuteOff', up: 'hdzVolUp', down: 'hdzVolDown', vol: 'hdzVolSet', input: 'hdzInputSet' },
  ];
  const def = (id) => DEFS.find((z) => z.id === id);
  // Sources possibles par zone (aiopioneer) : les zones 2/3 n'ont pas les entrées HDMI ; la HDZone n'a pas les analogiques.
  const SOURCES = {
    z2: ['04', '06', '15', '26', '38', '53', '41', '44', '45', '17', '13', '05', '01', '02', '33', '46', '47', '10'],
    hdz: ['25', '04', '06', '10', '15', '19', '20', '21', '22', '23', '24', '34', '35', '26', '38', '53', '41', '44', '45', '17', '13', '33', '31', '46', '47', '48'],
  };
  SOURCES.z3 = SOURCES.z2;

  // Échelle des zones : 0..81, 81 = 0 dB, 1 dB par pas, sauf réglage manuel (Réglages → Compatibilité)
  const scale = (meta = {}) => ({ max: 81, zero: 81, step: 1, ...(meta.zoneScale || {}) });
  const db = (v, meta) => { if (v == null) return null; const sc = scale(meta); return (v - sc.zero) * sc.step; };
  const text = (v, meta) => { const d = db(v, meta); if (d == null) return '—'; const t = d.toFixed(Number.isInteger(d) ? 0 : 1); return `${d > 0 ? '+' : ''}${t} dB`; };
  const ceiling = (meta = {}) => Math.min(meta.zoneMaxVolume ?? 81, scale(meta).max);

  // Pas « + » au plafond (zone principale ou secondaire) : true si le moteur le refuserait
  const UP = { volumeUp: (s, m) => [s.volume, m.maxVolume ?? 161, s.volumeStep || 1], z2VolUp: (s, m) => [s.z2?.volume, ceiling(m)], z3VolUp: (s, m) => [s.z3?.volume, ceiling(m)], hdzVolUp: (s, m) => [s.hdz?.volume, ceiling(m)] };
  function stepBlocked(name, s, meta = {}) {
    if (!UP[name] || !s) return false;
    const [v, max, step = 1] = UP[name](s, meta);
    return Number.isInteger(v) && v + step > max;
  }

  // Zones que les touches de volume peuvent piloter : la principale, plus les zones 2 et 3 que l'ampli a annoncées
  const keyZones = (s) => ['main', ...['z2', 'z3'].filter((z) => s?.[z] && s[z].power != null)];
  // Zone choisie si l'ampli l'a (sinon la principale : préférence venant d'un autre récepteur)
  const keyTarget = (s, pref) => (keyZones(s).includes(pref) ? pref : 'main');
  // Commande d'une touche de volume : { cmd } ou { off: zone } si la zone choisie est éteinte (rien n'est envoyé).
  // `reading` : l'appli lit encore l'ampli. Zone choisie pas encore annoncée : on ne sait pas si cet ampli l'a, rien n'est
  // envoyé ({ wait: zone }) ; la touche réglait le volume de la pièce principale pendant la première seconde.
  function keyCommand(s, pref, dir, reading = false) {
    if (reading && (pref === 'z2' || pref === 'z3') && s?.[pref]?.power == null) return { wait: pref };
    const t = keyTarget(s, pref), up = dir === 'up';
    if (t === 'main') return { cmd: up ? 'volumeUp' : 'volumeDown' };
    if (s[t].power !== true) return { off: t };
    const z = def(t);
    return { cmd: up ? z.up : z.down };
  }

  // Tonalité de la zone 2 refusée « pour l'instant » (E02 à ZGA, ZGB ou ZGC), relevé sur un SC-LX87 : dit sous le réglage
  // plutôt qu'au journal, tant que rien n'a changé sur l'ampli. Quand sa configuration d'enceintes est l'une de celles où
  // son manuel dit que cette tonalité n'est pas appliquée, la note le dit ; sinon elle ne prétend pas connaître la cause.
  const toneRefused = (r) => !!r && r.code === 'E02' && /^\d+ZG[ABC]$/.test(String(r.cmd || ''));
  const toneSnapshot = (s) => ({ power: s?.power ?? null, speakers: s?.params?.SSF ?? null, tone: s?.z2?.tone ?? null, bass: s?.z2?.bass ?? null, treble: s?.z2?.treble ?? null });
  // Nom de la configuration d'enceintes en cours si elle écarte la tonalité de la zone 2 sur ce modèle, sinon null
  function toneOffConfig(s, meta) {
    const model = s?.model || '', code = Number(s?.params?.SSF);
    const family = meta?.params?.SSF?.byModel?.find((b) => new RegExp(b.re).test(model)), rule = family?.noZone2Tone;
    return rule && new RegExp(rule.re).test(model) && rule.codes.includes(code) ? family.options[code] : null;
  }
  function toneNote(seen, s, meta) {
    if (!seen) return null;
    const now = toneSnapshot(s);
    if (Object.keys(now).some((k) => now[k] !== seen[k])) return null;
    const config = toneOffConfig(s, meta);
    return config ? `L'ampli refuse ce réglage. D'après son manuel, la tonalité de la zone 2 n'est pas appliquée avec la configuration d'enceintes « ${config} ».` : "L'ampli refuse ce réglage pour l'instant.";
  }

  // HDZone sans volume ni sourdine (VSX-1028 : « ?HZV » et « ?HZM » → E04) : ses touches n'auraient aucun effet. Les zones
  // 2 et 3 gardent « − » et « + », utiles même quand leur volume n'est pas lu.
  const noLevel = (id, s) => id === 'hdz' && s?.hdz?.volume == null && s?.hdz?.mute == null;
  // Zone dont le volume est réglé par cette commande
  const ofVolume = (cmd) => ({ ZV: 'Zone 2', YV: 'Zone 3', HZV: 'HDZone' })[/^\d{2}(ZV|YV|HZV)$/.exec(cmd)?.[1]] || null;

  return { DEFS, noLevel, ofVolume, SOURCES, def, scale, db, text, ceiling, stepBlocked, keyZones, keyTarget, keyCommand, toneRefused, toneSnapshot, toneNote };
})();
if (typeof module !== 'undefined') module.exports = Zones;
