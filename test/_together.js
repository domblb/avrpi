'use strict';
// Remplace « node:test » dans un fichier dont les tests passent leur temps à attendre de vraies minuteries : ils tournent
// ensemble au lieu d'un par un (la suite entière prenait six minutes). À n'employer que si les tests du fichier sont
// indépendants : ni mock.timers, ni console, fetch ou process modifiés.
const { describe, it } = require('node:test');
let queue = null;
module.exports = function test(...args) {
  if (!queue) {
    queue = [];
    setImmediate(() => { const all = queue; queue = null; describe('ensemble', { concurrency: 50 }, () => { for (const a of all) it(...a); }); });
  }
  queue.push(args);
};
