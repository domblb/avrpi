'use strict';
// Arrière-plan : l'ampli n'accepte qu'un client à la fois. Après une minute en arrière-plan la liaison est libérée
// (télécommande d'origine, PC…) ; au retour on se reconnecte, ce qui relit aussi tout l'état.
// La liaison est libérée dès qu'elle est « voulue », même coupée à cet instant : sinon ses nouvelles tentatives
// continueraient appli cachée, et celle qui aboutit garderait l'ampli pour elle sans que personne ne s'en serve.
function createBackground({ avr, isDemo, delay = 60000 }) {
  let timer = null, released = null;
  return {
    hidden() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (isDemo() || !avr.host || !avr.wanted) return;
        released = { host: avr.host, port: avr.port, proto: avr.proto };
        if (avr.release) avr.release(); else avr.disconnect();   // ce qui a été lu est gardé
      }, delay);
    },
    visible() {
      clearTimeout(timer); timer = null;
      if (released) { const r = released; released = null; if (avr.reopen && avr.host === r.host) avr.reopen(); else avr.connect(r.host, r.port, r.proto); }
      if (!isDemo()) avr.wake?.();   // tentative figée ou espacée pendant l'absence : une neuve part tout de suite
    },
  };
}

module.exports = { createBackground };
