'use strict';
const { mock } = require('node:test');

// Horloge simulée : les délais de l'ampli et du moteur passent sans attendre
async function simulated(fn) {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_700_000_000_000 });
  const tick = async (ms) => { for (let i = 0; i < ms; i += 5) { mock.timers.tick(5); await 0; await 0; } };
  try { await fn(tick); } finally { mock.timers.reset(); }
}

module.exports = { simulated };
