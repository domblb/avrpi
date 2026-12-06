'use strict';
// Préréglages prêts à l'emploi (logique pure, sans DOM : utilisée par l'interface et par les tests Node).
//   CURVES : courbes d'égaliseur, gain en dB aux 10 bandes 31 Hz … 16 kHz ;
//   SCENES : ambiances, un lot de réglages audio « divers » (dynamique, LFE, dialogues, traitements).
const Scenes = (() => {
  const CURVES = [
    { id: 'flat', name: 'Plat', hint: 'Aucune correction.', db: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
    { id: 'voice', name: 'Voix claires', hint: 'Dialogues plus nets : moins de graves, plus de présence.', db: [-2, -2, -1, 0, 1, 3, 3, 2, 0, 0] },
    { id: 'bass', name: 'Graves renforcés', hint: "Plus d'assise pour de petites enceintes.", db: [5, 4, 3, 1, 0, 0, 0, 0, 0, 0] },
    { id: 'loud', name: 'Loudness', hint: 'Écoute à bas volume : graves et aigus remontés.', db: [5, 4, 2, 0, -1, -1, 0, 2, 3, 4] },
    { id: 'cinema', name: 'Cinéma', hint: 'Impact dans le grave et dialogues en avant.', db: [4, 3, 1, 0, 0, 1, 2, 2, 1, 0] },
    { id: 'rock', name: 'Rock', hint: 'Courbe en V : basse et cymbales en avant.', db: [4, 3, 1, -1, -2, -1, 1, 3, 4, 4] },
    { id: 'jazz', name: 'Jazz / acoustique', hint: 'Léger relief, médium naturel.', db: [2, 2, 1, 1, -1, -1, 0, 1, 2, 2] },
    { id: 'night', name: 'Nuit', hint: 'Moins de graves pour ne pas déranger, voix nettes.', db: [-5, -4, -2, 0, 1, 2, 2, 1, 0, -1] },
    { id: 'soft', name: 'Aigus adoucis', hint: 'Pour une pièce ou des enceintes trop brillantes.', db: [0, 0, 0, 0, 0, 0, -1, -2, -3, -4] },
  ];
  // Valeurs à envoyer à l'ampli (50 = 0 dB, 0,5 dB par unité) : la première valeur de `current` (mode) est gardée telle
  // quelle ; si l'ampli n'a pas 10 bandes, la courbe est interpolée sur le nombre de bandes qu'il a.
  function eqValues(curve, current, range = { min: 38, max: 62 }) {
    const n = current.length - 1, last = curve.db.length - 1, out = [current[0]];
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? 0 : (i / (n - 1)) * last, a = Math.floor(x), b = Math.min(last, a + 1);
      const db = curve.db[a] + (curve.db[b] - curve.db[a]) * (x - a);
      out.push(Math.max(range.min, Math.min(range.max, Math.round(50 + db * 2))));
    }
    return out;
  }
  // Courbe prête à l'emploi actuellement en place sur l'ampli (ou null)
  const currentCurve = (current, range) => (current && current.length > 1
    ? CURVES.find((c) => eqValues(c, current, range).every((v, i) => v === current[i])) || null : null);

  // Pour chaque réglage : les valeurs souhaitées, par ordre de préférence (la première que l'ampli accepte est prise)
  const SCENES = [
    { id: 'movie', name: 'Film', hint: 'Toute la dynamique et tout le grave de la bande-son.', set: { ATL: [0], ATM: [0], ATG: [0] } },
    { id: 'night', name: 'Film de nuit', hint: 'Écarts de volume réduits, graves contenus, voix en avant.', set: { ATL: [3, 2], ATM: [2, 1], ATH: [3, 2, 1], ATW: [1] } },
    { id: 'music', name: 'Musique', hint: 'Le signal le plus direct, sans traitement pensé pour les films.', set: { ATL: [0], ATM: [0], ATH: [0], ATG: [0], ATA: [0] } },
    { id: 'stream', name: 'Musique compressée', hint: 'MP3, radio internet, Bluetooth : redonne du relief.', set: { ATA: [1], ATL: [0], ATH: [0] } },
    { id: 'voice', name: 'Dialogues clairs', hint: "Journal, séries, débats : la voix d'abord.", set: { ATH: [4, 3, 2, 1], ATL: [2, 1] } },
  ];
  // Ce qu'une ambiance règle sur CET ampli : [{ code, label, value, text, from }]. Un réglage que l'ampli n'a pas
  // (aucune réponse à sa lecture) ou dont il refuse toutes les valeurs souhaitées est laissé de côté.
  function plan(scene, state, meta, unsupported = () => []) {
    const out = [];
    for (const [code, wanted] of Object.entries(scene.set)) {
      const def = meta?.params?.[code], from = state?.params?.[code];
      if (!def || from === undefined) continue;
      const no = unsupported(code) || [];
      const value = wanted.find((v) => !no.includes(v) && (def.type !== 'enum' || def.options?.[v] !== undefined));
      if (value === undefined) continue;
      out.push({ code, label: def.label, value, from, text: def.type === 'bool' ? (value ? 'On' : 'Off') : def.options?.[value] ?? String(value) });
    }
    return out;
  }
  // Ambiance déjà en place : tous ses réglages applicables ont la bonne valeur
  const isActive = (p) => p.length > 0 && p.every((x) => x.from === x.value);

  return { CURVES, SCENES, eqValues, currentCurve, plan, isActive };
})();
if (typeof module !== 'undefined') module.exports = Scenes;
