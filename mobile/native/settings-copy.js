'use strict';
// Copie native des réglages (limite de volume, sauvegarde Solo, adresse de l'ampli, presets). La WebView écrit son stockage
// sur le disque avec retard : appli fermée juste après par Android, une limite de volume abaissée revenait à l'ancienne,
// plus haute. La lecture gardée de l'ampli (cache), volumineuse, a sa propre copie (voir entry.js).
// Chaque écriture porte un repère (savedAt), noté après les réglages dans la WebView : si celui de la copie native est plus
// récent, la WebView a perdu des écritures et la copie est reprise. Une copie plus ancienne ne l'est jamais.
const STAMP = 'pioneer.savedAt';
function createSettingsCopy({ storage, save, now = Date.now }) {
  let ready = false, last = null;
  const local = () => { try { return Number(storage.getItem(STAMP)) || 0; } catch { return 0; } };
  const textOf = (config, presets) => { const { cache, ...c } = config || {}; return JSON.stringify({ config: c, presets: presets || [] }); };
  function changed(config, presets) {
    if (!ready) return;   // reprise pas encore jugée : ces réglages sont peut-être les anciens
    const text = textOf(config, presets);
    if (text === last) return;
    last = text;
    const at = Math.max(now(), local() + 1);
    try { storage.setItem(STAMP, String(at)); } catch { /* stockage indisponible */ }
    save(JSON.stringify({ at, ...JSON.parse(text) }));
  }
  // text : copie native ; config, presets : ceux de la WebView. Rend les réglages à reprendre, ou null.
  function restore(text, config, presets) {
    let k = null;
    try { k = JSON.parse(text); } catch { /* abîmée : comme absente */ }
    const good = k && Number.isFinite(k.at) && k.config && typeof k.config === 'object' && !Array.isArray(k.config) && Array.isArray(k.presets);
    ready = true;
    if (!good || k.at <= local()) { changed(config, presets); return null; }
    last = textOf(k.config, k.presets);
    try { storage.setItem(STAMP, String(k.at)); } catch { /* stockage indisponible */ }
    return { config: { ...k.config, ...(config?.cache ? { cache: config.cache } : {}) }, presets: k.presets };
  }
  return { changed, restore };
}
module.exports = { createSettingsCopy };
