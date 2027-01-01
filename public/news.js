'use strict';
// Nouveautés de chaque mise à jour : source unique de la fenêtre « Nouveautés » de l'appli et des tableaux par modèle de
// BETA.md et README.md (node i18n/news-md.js). Textes en français, traduits par i18n/ ; une phrase entière par élément.
//   id     : code de version Google Play de la mise à jour, toujours croissant ; sert à savoir ce qui a déjà été montré
//   date   : jour de la mise en ligne (null tant qu'elle n'est pas publiée)
//   features, general : pour tout le monde ; fixes : [modèles concernés, texte]
// Seuls les modèles où le défaut a été relevé sont nommés, et le texte dit ce qui change, pas que « tout marche ».
const News = (() => {
  const SINCE = '1.5.5';   // dernière version avant la première mise à jour listée ici
  const UPDATES = [
    { id: 105061, date: '2026-12-21',
      features: [
        "Boutons de zone sur l'accueil : allume ou éteins chaque zone juste sous le volume.",
        'Carte « Voix et basses » : deux curseurs simples pour les dialogues et le caisson.',
        "Le mode Expert ou Basic de l'ampli se change dans les réglages.",
        'Les amplis récents (2016 et après) sont trouvés automatiquement sur Android.',
        'Sur les amplis récents, chaque zone propose ses propres entrées.',
        "Un message clair quand le menu de réglage de l'ampli bloque les commandes.",
      ],
      general: [
        "La limite de volume est revérifiée juste avant chaque envoi à l'ampli.",
        "Plus d'écran d'erreur quand le Wi-Fi se coupe un instant.",
      ],
      fixes: [
        [['VSX-922', 'VSX-923', 'VSX-2021', 'SC-1227'], "« Center Width » est envoyé dans le format que l'ampli attend."],
        [['VSX-923'], "Mode Basic : l'appli ne renvoie plus les réglages que l'ampli y refuse."],
        [['VSX-923'], "Les presets n'envoient plus de niveaux d'enceintes hors limites."],
        [['VSX-1122'], "Une coupure juste après l'extinction n'est plus prise pour une panne du réseau."],
        [['SC-LX57', 'VSX-2021'], "Ampli en veille : l'appli ne lui renvoie plus de commandes inutiles."],
        [['VSX-1123', 'VSX-80'], "Les entrées que l'ampli n'a pas sont masquées."],
        [['VSX-1123'], "HDZone : seules les sources qu'elle accepte sont proposées."],
        [['VSX-830', 'SC-LX59'], "Qobuz est masqué quand l'ampli le refuse."],
        [['VSX-930'], "Découverte guidée : l'appli prévient avant un essai qui coupe le Bluetooth du téléphone."],
        [['VSX-2021'], "La découverte guidée choisit mieux les modes d'écoute à comparer."],
        [['SC-LX87'], "L'appli prévient quand le menu de l'ampli est resté ouvert, au lieu de laisser les réglages revenir en arrière."],
        [['SC-LX59'], "Les zones 2 et 3 s'allument et s'éteignent depuis l'accueil."],
        [['XC-HM72'], 'Cette micro-chaîne est reconnue avec ses commandes de base.'],
      ] },
    { id: 105062, date: '2026-12-22', features: [], general: [],
      fixes: [
        [['VSX-1028'], "HDZone : les réglages de volume que l'ampli n'a pas sont masqués."],
        [['VSX-1028', 'SC-LX87'], "Graves, aigus et égaliseur refusés : l'appli le dit et arrête de les renvoyer."],
        [['VSX-935', 'VSX-S520'], "Un mode d'écoute refusé n'est plus renvoyé en boucle."],
      ] },
    { id: 105063, date: '2026-12-23',
      features: ["Un rapport peut être envoyé depuis l'écran de connexion."],
      general: ["Les amplis récents lents à se réveiller sont attendus jusqu'à 25 secondes."],
      fixes: [
        [['VSX-824', 'VSX-529'], "Le volume ne s'arrête plus en route quand tu changes d'avis pendant qu'il bouge."],
        [['SC-LX88'], "Les modes d'écoute que l'ampli n'a pas sont masqués."],
      ] },
    { id: 105065, date: '2026-12-26',
      features: [
        "Le signal audio et vidéo reçu s'affiche sur l'accueil (amplis récents).",
        "Un bouton Radio apparaît sur l'accueil quand le tuner joue.",
        "Sur Android, tes réglages ont une deuxième copie, au cas où la première se perdrait.",
      ],
      general: ["Quand tu reviens dans l'appli, elle essaie tout de suite de se reconnecter."],
      fixes: [
        [['VSX-1122', 'VSX-80'], "Un refus pendant la lecture de l'ampli n'est plus pris pour une fonction absente."],
        [['VSX-922'], "« Détecter les disponibles » demande d'abord d'allumer l'ampli."],
        [['VSX-LX105'], "« X-Curve » n'apparaît que si l'ampli l'a."],
      ] },
    { id: 105066, date: '2026-12-28',
      features: ["Cette fenêtre : les nouveautés après chaque mise à jour, avec les corrections pour ton ampli."],
      general: ["Adresse IP incomplète ou nom inconnu : l'appli l'explique."],
      fixes: [
        [['VSX-830', 'SC-LX59', 'SC-LX79'], "« Extended Stereo » apparaît sous son vrai nom et utilise le code de ton ampli."],
        [['SC-LX78', 'SC-LX88'], '« Dolby Surround » apparaît sous son vrai nom.'],
        [['VSX-527', 'VSX-529', 'VSX-828'], "Un appui sur une touche de mode n'est envoyé qu'une fois, pour ne plus sauter de mode."],
        [['VSX-921'], "Graves et aigus : un réglage que l'ampli dit indisponible n'est plus renvoyé."],
        [['VSX-922', 'VSX-923'], "Enceintes B : l'appli explique pourquoi rien ne change quand les bornes servent à la zone 2."],
        [['VSX-824'], 'Le volume réglé dès la connexion ne devrait plus se perdre.'],
      ] },
    { id: 105067, date: '2026-12-30',
      features: [
        "Barre « En ce moment » au-dessus des onglets : source, mode d'écoute, volume, et la pièce avec le niveau envoyé à chaque enceinte.",
        "Test des enceintes une par une, caisson compris, avec un conseil selon ce que tu entends.",
        "Chaque réglage s'explique : sa valeur actuelle, les choix de ton ampli et des exemples.",
        "Une recherche de récepteur peut être arrêtée à tout moment.",
      ],
      general: [
        "Les réglages sans effet dans le mode d'écoute actuel sont grisés, avec la raison.",
        "Quand l'appli est réduite, elle ne signale plus de fausse panne, et elle se reconnecte à ton retour.",
        "Écran de connexion plus calme : un seul message pendant que l'ampli démarre.",
        "Quand tu changes vite d'ambiance, un réglage de l'ambiance précédente ne revient plus.",
        "Configuration des enceintes : un choix que l'ampli refuse n'est plus proposé.",
      ],
      fixes: [
        [['SC-91'], "Télécommande : la touche « Paramètres audio » envoie le code de la liste officielle de Pioneer."],
        [['SC-91', 'VSX-921'], "« Dialog Enhancement » : les niveaux Up 1 à 4 ne sont proposés que si plus de cinq enceintes jouent."],
        [['SC-91'], "« Dynamic Range » est grisé en mode Direct, où l'ampli le refuse."],
        [['VSX-921'], "Voix et basses : le curseur Voix se bloque, et dit pourquoi, quand le mode d'écoute ne peut pas faire ressortir les voix."],
      ] },
    { id: 105068, date: '2026-12-31', features: [],
      general: [
        "Première connexion refusée juste après une recherche : l'appli réessaie d'elle-même pendant quelques secondes.",
        "« Détecter les disponibles » essaie aussi les modes THX, et masque ceux que l'ampli refuse avec cette source.",
        "Envoi d'un rapport : un écran confirme qu'il est bien reçu, avec son code.",
        "Trois aides qui restaient en français sont traduites.",
        "Écran tactile : le bouton « i » ne reste plus jaune une fois l'aide refermée.",
      ],
      fixes: [
        [['VSX-922'], "Vidéo : une résolution que l'ampli refuse n'est plus proposée."],
        [['VSX-921', 'VSX-922', 'VSX-2021'], "Télécommande : la touche « Sortie HDMI » est masquée quand l'ampli la refuse."],
        [['SC-LX87'], "Vidéo : les réglages sont grisés quand l'ampli est en veille, où il les refuse."],
      ] },
  ];
  const latest = () => UPDATES[UPDATES.length - 1].id;
  // Mises à jour plus récentes que `seen` (dernière déjà montrée), la plus récente d'abord
  const since = (seen = 0) => UPDATES.filter((u) => u.id > (Number.isInteger(seen) ? seen : 0)).reverse();
  const norm = (m) => String(m || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // « VSX-921-K » est un VSX-921 ; « VSX-9210 » n'en est pas un
  const same = (model, name) => { const m = norm(model), n = norm(name); return !!m && m.startsWith(n) && !/\d/.test(m[n.length] || ''); };
  // Modèles qui ont au moins une correction, triés (numéros comparés comme des nombres)
  const models = (list = since()) => [...new Set(list.flatMap((u) => u.fixes.flatMap(([m]) => m)))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  const fixesFor = (model, list = since()) => list.flatMap((u) => u.fixes.filter(([m]) => m.some((x) => same(model, x))).map(([, text]) => ({ text, id: u.id, date: u.date })));
  return { SINCE, UPDATES, latest, since, models, fixesFor, same };
})();
if (typeof module !== 'undefined') module.exports = News;
