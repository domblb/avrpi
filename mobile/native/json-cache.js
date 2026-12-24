'use strict';
// Valeur JSON du stockage de la WebView, analysée une seule fois tant qu'elle n'a pas changé. La configuration (jusqu'à
// 200 Ko avec la lecture gardée) l'était à chaque ligne reçue de l'ampli, plusieurs fois.
function createJsonCache(storage, key, fallback) {
  let raw, value;
  return {
    get() {
      let now = null;
      try { now = storage.getItem(key); } catch { /* stockage indisponible */ }
      if (now === raw && value !== undefined) return value;
      raw = now;
      try { value = JSON.parse(now) ?? fallback(); } catch { value = fallback(); }
      return value;
    },
    set(v) { try { const text = JSON.stringify(v); storage.setItem(key, text); raw = text; value = v; } catch { /* stockage indisponible : relu au prochain appel */ } },
  };
}
module.exports = { createJsonCache };
