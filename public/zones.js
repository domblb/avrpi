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
  // Commande d'une touche de volume : { cmd } ou { off: zone } si la zone choisie est éteinte (rien n'est envoyé)
  function keyCommand(s, pref, dir) {
    const t = keyTarget(s, pref), up = dir === 'up';
    if (t === 'main') return { cmd: up ? 'volumeUp' : 'volumeDown' };
    if (s[t].power !== true) return { off: t };
    const z = def(t);
    return { cmd: up ? z.up : z.down };
  }

  return { DEFS, SOURCES, def, scale, db, text, ceiling, stepBlocked, keyZones, keyTarget, keyCommand };
})();
if (typeof module !== 'undefined') module.exports = Zones;
