'use strict';
// Préréglages : capture et conversion en commandes (pur, utilisable dans Node comme dans la WebView Android).
const { CMD, PARAMS, CHANNELS, CLV_CODES, pad, paramCommand, paramFromCode, levelVector, eqVector, presetParam } = require('./protocol');

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Champs capturables depuis l'état courant d'un récepteur.
const FIELDS = ['input', 'mode', 'spk', 'params', 'levels', 'eq', 'tone', 'bass', 'treble', 'volume', 'mute', 'z2', 'tunerPreset'];

function captureFromState(state, fields = FIELDS) {
  const data = {};
  for (const f of fields) {
    switch (f) {
      case 'input': if (state.input) data.input = state.input; break;
      case 'mode': if (state.mode) data.mode = state.mode; break;
      case 'spk': if (state.spk !== null) data.spk = state.spk; break;
      case 'params': {
        const p = {};
        for (const [k, def] of Object.entries(PARAMS)) {
          if (presetParam(k) && state.params[k] !== undefined) p[k] = state.params[k];
        }
        if (Object.keys(p).length) data.params = p;
        break;
      }
      case 'levels': if (state.levels) data.levels = [...state.levels]; break;
      case 'eq': if (state.eq) data.eq = [...state.eq]; break;
      case 'tone': if (state.tone !== null) data.tone = state.tone; break;
      case 'bass': if (state.bass !== null) data.bass = state.bass; break;
      case 'treble': if (state.treble !== null) data.treble = state.treble; break;
      case 'volume': if (state.volume !== null) data.volume = state.volume; break;
      case 'mute': if (state.mute !== null) data.mute = state.mute; break;
      case 'z2': if (state.z2.power !== null) data.z2 = { power: state.z2.power, input: state.z2.input, volume: state.z2.volume }; break;
      case 'tunerPreset': if (state.tuner.preset) data.tunerPreset = state.tuner.preset; break;
      default: break;
    }
  }
  return data;
}

// Recapture d'un preset : ce que l'ampli ne dit pas à cet instant à l'intérieur d'un réglage (volume d'une zone pas
// encore relu, niveau d'une enceinte resté sans réponse, réglage audio non relu) garde la valeur que le preset contenait.
// Ce que l'ampli dit remplace toujours l'ancienne valeur.
function keepSaved(now, saved) {
  if (Array.isArray(now) && Array.isArray(saved)) return now.map((v, i) => v ?? saved[i] ?? null);
  if (now && saved && typeof now === 'object' && typeof saved === 'object' && !Array.isArray(now) && !Array.isArray(saved)) {
    const out = { ...saved };
    for (const [k, v] of Object.entries(now)) if (v != null || !(k in out)) out[k] = v;
    return out;
  }
  return now;
}

// Transforme un preset en commandes brutes, dans un ordre sûr : le volume est appliqué en dernier, plafonné.
// zoneMaxVolume : plafond des zones calculé par le moteur (échelle propre au modèle) ; à défaut, échelle 0..81 standard.
// Bloc ILV complet : chaque niveau du preset, ou à défaut celui que l'ampli a dit ; null s'il en manque un
function ilvBlock(lv, currentLevels) {
  const full = lv.map((u, i) => (u != null ? u : Number.isInteger(currentLevels?.[i]) && currentLevels[i] >= 0 && currentLevels[i] <= 99 ? currentLevels[i] : null));
  return full.every((u) => u != null) ? full : null;
}
// Niveaux d'enceintes d'un preset que buildCommands laisse de côté (bloc ILV incomplet) : l'écran le dit à l'utilisateur
function levelsSkipped(data, { levelsMode = 'ILV', currentLevels = null } = {}) {
  if (!data?.levels || data.levels.length < 7 || levelsMode === 'CLV') return false;
  return !ilvBlock(levelVector(data.levels, currentLevels), currentLevels);
}

// Code qu'un réglage peut recevoir : 0 ou 1, une option de la liste, ou une valeur dans la plage (codes « auto » compris).
// L'ampli donne parfois une valeur hors plage quand le réglage ne s'applique pas à la source ou au mode d'écoute (« Effect »
// à 00 sur un VSX-923, plage 10 à 90) : capturée par un préréglage, elle repartait (« 00ATT ») et le refus « E06 » qui
// suivait accusait le modèle au journal.
function paramCodeOk(code, v) {
  const d = PARAMS[code];
  if (!d || !Number.isInteger(v) || v < 0) return false;
  if (d.type === 'bool') return v === 0 || v === 1;
  if (d.type === 'enum') return Object.prototype.hasOwnProperty.call(d.options, v);
  if (d.autoCodes?.includes(v)) return true;
  const x = paramFromCode(d, v), lo = Math.min(d.min, d.max), hi = Math.max(d.min, d.max);
  return x >= lo - 1e-9 && x <= hi + 1e-9;
}

function buildCommands(data, { maxVolume = 161, zoneMaxVolume = null, levelsMode = 'ILV', currentLevels = null, currentEq = null, wide = null } = {}) {
  const cmds = [];
  if (data.input) cmds.push(CMD.inputSet(data.input));
  if (data.tunerPreset) cmds.push(CMD.tunerPreset(data.tunerPreset));
  if (data.spk !== undefined) cmds.push(CMD.speakerSet(data.spk));
  if (data.mode) cmds.push(CMD.modeSet(data.mode));
  if (data.params) for (const [k, v] of Object.entries(data.params)) if (presetParam(k) && paramCodeOk(k, v)) cmds.push(paramCommand(k, v, wide));
  if (data.levels && data.levels.length >= 7) {
    const lv = levelVector(data.levels, currentLevels);
    if (levelsMode === 'CLV') {
      // modèles récents : une commande par canal qui diffère du niveau actuel. Jamais pour un canal que ces modèles
      // n'ont pas (arrière centre d'un preset fait sur un autre ampli : il partait en « undefinedNNCLV »), ni pour un
      // niveau inconnu, dans le preset ou sur l'ampli.
      lv.forEach((u, i) => { if (u != null && CLV_CODES[CHANNELS[i]] && (!currentLevels || (currentLevels[i] != null && currentLevels[i] !== u))) cmds.push(CMD.clvSet(CHANNELS[i], clamp(u, 26, 74))); });
    } else {
      // Bloc entier (ILV) : un niveau inconnu du preset reprend celui que l'ampli a dit ; inconnu là aussi, le bloc ne
      // part pas (il partait en « 00 », -25 dB sur cette enceinte, hors de la plage d'un niveau).
      const full = ilvBlock(lv, currentLevels);
      if (full) cmds.push(CMD.levelsSet(full));
    }
  }
  if (data.eq && data.eq.length >= 4) cmds.push(CMD.eqSet(eqVector(data.eq, currentEq)));
  if (data.tone !== undefined) cmds.push(data.tone ? CMD.toneOn : CMD.toneOff);
  if (data.bass !== undefined) cmds.push(CMD.bassSet(clamp(data.bass, -6, 6)));
  if (data.treble !== undefined) cmds.push(CMD.trebleSet(clamp(data.treble, -6, 6)));
  // Zone 2 éteinte par le preset : rien d'autre que l'extinction. Son volume partait avant, sur une zone encore allumée
  // (jusqu'à 30 dB de plus le temps de l'éteindre, et pour de bon si la liaison tombait entre les deux commandes).
  if (data.z2?.power === false) cmds.push(CMD.z2PowerOff);
  else if (data.z2) {
    // Zone allumée d'abord : sa source et son volume partaient avant, et un ampli qui ne les écoute pas tant que la zone
    // est éteinte l'allumait à son ancien volume, celui du preset étant perdu.
    if (data.z2.power) cmds.push(CMD.z2PowerOn);
    if (data.z2.input) cmds.push(CMD.z2InputSet(data.z2.input));
    if (data.z2.volume !== null && data.z2.volume !== undefined) cmds.push(CMD.z2VolSet(clamp(data.z2.volume, 0, zoneMaxVolume ?? Math.min(81, 81 - Math.ceil((161 - maxVolume) / 2)))));
  }
  if (data.volume !== undefined) cmds.push(CMD.volumeSet(clamp(data.volume, 0, maxVolume)));
  if (data.mute !== undefined) cmds.push(data.mute ? CMD.muteOn : CMD.muteOff);
  return cmds;
}

// Données d'un preset venant d'une sauvegarde : ne garde que les champs connus, au bon format (aucune commande arbitraire).
// Retourne null si quelque chose est mal formé.
function sanitizeData(d) {
  const isInt = (v) => Number.isInteger(v);
  const out = {};
  for (const [k, v] of Object.entries(d || {})) {
    if (k === 'input' && /^\d{2}$/.test(v)) out.input = v;
    else if (k === 'mode' && /^\d{4}$/.test(v)) out.mode = v;
    else if (k === 'tunerPreset' && /^[A-G]\d{2}$/.test(v)) out.tunerPreset = v;
    else if (k === 'spk' && isInt(v) && v >= 0 && v <= 99) out.spk = v;
    else if ((k === 'bass' || k === 'treble') && isInt(v)) out[k] = v;
    else if ((k === 'volume') && isInt(v) && v >= 0) out.volume = v;
    else if ((k === 'tone' || k === 'mute') && typeof v === 'boolean') out[k] = v;
    else if (k === 'eq' && Array.isArray(v) && v.length <= 32 && v.every(isInt)) out[k] = v;
    else if (k === 'levels' && Array.isArray(v) && v.length <= 32 && v.every((x) => x === null || isInt(x)) && v.some(isInt)) out[k] = v;
    else if (k === 'params' && v && typeof v === 'object' && Object.entries(v).every(([c, x]) => PARAMS[c] && isInt(x) && x >= 0 && x < 10 ** PARAMS[c].width)) {
      // Réglage connu mais hors son (installation, verrou, lecture seule) : écarté, le reste du preset est gardé
      const p = Object.fromEntries(Object.entries(v).filter(([c]) => presetParam(c)));
      if (Object.keys(p).length) out.params = p;
    }
    else if (k === 'z2' && v && typeof v === 'object' && (v.input == null || /^\d{2}$/.test(v.input)) && (v.volume == null || isInt(v.volume)) && (v.power == null || typeof v.power === 'boolean')) out.z2 = v;
    else return null;
  }
  return out;
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

module.exports = { FIELDS, captureFromState, keepSaved, buildCommands, levelsSkipped, sanitizeData, newId, pad };
