'use strict';
// Arrière-plan : l'ampli n'accepte qu'un client à la fois. Après une minute en arrière-plan la liaison est libérée
// (télécommande d'origine, PC…) ; au retour on se reconnecte, ce qui relit aussi tout l'état.
// La liaison est libérée dès qu'elle est « voulue », même coupée à cet instant : sinon ses nouvelles tentatives
// continueraient appli cachée, et celle qui aboutit garderait l'ampli pour elle sans que personne ne s'en serve.
function createBackground({ avr, isDemo, delay = 60000 }) {
  let timer = null, released = null, away = false;
  const free = () => {
    if (!away || isDemo() || !avr.host || !avr.wanted) return;
    released = { host: avr.host, port: avr.port, proto: avr.proto };
    if (avr.release) avr.release(); else avr.disconnect();   // ce qui a été lu est gardé
  };
  // Android coupe le réseau d'une appli cachée : retenter n'aboutit pas, et l'appli finissait par chercher l'ampli puis
  // par signaler une panne (SC-91, RMM4-PKAH : une alerte à chaque passage en arrière-plan). On s'arrête à la coupure.
  // Exception : l'ampli redémarre son réseau après l'allumage, cette attente a ses propres délais (voir Avr).
  avr.on?.('status', (d) => { if (away && d?.status === 'disconnected' && d.error && !d.rebooting) setTimeout(free, 0); });
  return {
    hidden() {
      away = true;
      clearTimeout(timer);
      timer = setTimeout(() => { timer = null; free(); }, delay);
    },
    visible() {
      away = false;
      clearTimeout(timer); timer = null;
      if (released) { const r = released; released = null; if (avr.reopen && avr.host === r.host) avr.reopen(); else avr.connect(r.host, r.port, r.proto); }
      if (!isDemo()) avr.wake?.();   // tentative figée ou espacée pendant l'absence : une neuve part tout de suite
    },
  };
}

module.exports = { createBackground };
