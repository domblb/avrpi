'use strict';
// Version et liens de l'appli : source unique (lue aussi par mobile/android/app/build.gradle).
const APP_INFO = {
  version: '1.5.4',
  repo: 'domblb/avrpi',   // mises à jour, et tickets GitHub pré-remplis pour les rapports
  reports: 'https://avrpi.vercel.app/api/report',   // envoi direct des rapports, seulement quand l'utilisateur le demande
  links: 'https://avrpi.vercel.app/links.json',   // lien de soutien (Ko-fi…), modifiable sans nouvelle version
  privacy: 'https://avrpi.vercel.app/privacy.html',   // politique de confidentialité (bouton de la carte « À propos »)
  email: 'domblbblb@gmail.com',   // destinataire du rapport partagé par mail (« Partager autrement »), seule adresse de l'appli
};
if (typeof module !== 'undefined') module.exports = { APP_INFO };
