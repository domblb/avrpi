'use strict';
// Quels appels fetch l'APK sert lui-même (moteur local) : seulement ceux de l'appli à sa propre adresse, sous /api/.
// Une adresse extérieure comme https://avrpi.vercel.app/api/report (envoi des rapports) doit partir sur le réseau.
function isLocalApi(url, base) {
  const u = new URL(url, base);
  return u.origin === new URL(base).origin && u.pathname.startsWith('/api/');
}
module.exports = { isLocalApi };
