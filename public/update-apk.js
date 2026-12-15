'use strict';
// Mises à jour hors boutique : l'APK publié sur GitHub, et la recherche de la dernière version auprès de GitHub.
// Ce fichier n'est PAS livré dans la version Google Play (mobile/build-web.js --play l'écarte, puis vérifie qu'il n'en
// reste rien) : une appli distribuée par Google Play ne se met à jour que par Google Play. Sans lui, l'appli ne propose
// une mise à jour que vers la fiche de la boutique annoncée par le site, et n'interroge jamais GitHub.
const ApkUpdate = (() => {
  // Dernière version publiée, lue sur GitHub quand le site ne répond pas : même forme que « latest » du site.
  function latestFromRelease(rel) {
    const m = /^v?(\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(rel?.tag_name || '');
    return m ? { version: m[1] } : null;
  }
  // Où mettre à jour quand le site ne donne pas de lien de boutique : l'APK de la version sur Android, sinon sa page.
  function offer(version, { native, repo }) {
    const base = `https://github.com/${repo}`;
    return native ? { label: "Télécharger l'APK", url: `${base}/releases/download/v${version}/AVRpi-${version}.apk` }
      : { label: 'Voir la version', url: `${base}/releases/tag/v${version}` };
  }
  // Dernière version d'après GitHub (bouton « Rechercher une mise à jour », ou site injoignable)
  const fetchLatest = (repo) => fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); });
  // Ce que propose une version lue sur GitHub : son APK sur Android s'il y est joint, sinon sa page.
  function fromRelease(rel, { native }) {
    const apk = (rel?.assets || []).find((a) => /\.apk$/i.test(a.name));
    return native && apk ? { label: "Télécharger l'APK", url: apk.browser_download_url } : { label: 'Voir la version', url: rel.html_url };
  }
  return { latestFromRelease, offer, fetchLatest, fromRelease };
})();
if (typeof module !== 'undefined') module.exports = ApkUpdate;
