'use strict';
// Banc d'essai en mémoire : le vrai moteur et la vraie liaison, un faux ampli derrière une fausse prise. Aucun réseau.
// Le même « store » et le même « dev » passés à deux bancs successifs jouent une fermeture puis une relance de l'appli.
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createDevice } = require('../lib/fake-device');
const { createEiscpDevice } = require('../lib/fake-eiscp');
const { createDeframer } = require('../lib/eiscp');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 40000) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await wait(15); } throw new Error('délai dépassé'); }
// reply(cmd, lignes) peut changer la réponse du faux ampli. La commande lui arrive telle qu'elle est écrite (sans le
// retour chariot final).
function rig({ profile = 'fy11', store = { cfg: { commandDelay: 30 } }, reply = (c, l) => l, echoMs = 15, dev = null, eiscpDev = null, extra = {} } = {}) {
  dev ||= createDevice({ demo: true, profile });
  const written = [], frames = [], socks = [], raws = [];
  class Sock extends EventEmitter {
    constructor() { super(); socks.push(this); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.replace(/\r$/, ''); written.push(cmd);
      const lines = reply(cmd, cmd ? dev.handle(cmd) : []);
      setTimeout(() => { if (lines.length) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, echoMs);
    }
    destroy() { this.dead = true; setTimeout(() => this.emit('close'), 0); }
  }
  class Raw extends EventEmitter {   // eISCP receiver (port 60128)
    constructor() { super(); raws.push(this); this.io = eiscpDev.stream(); this.df = createDeframer(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {}
    write(d) { const s = typeof d === 'string' ? d : d.toString('latin1'); frames.push(...this.df(s)); const out = this.io(s); if (out) setTimeout(() => this.emit('data', out), 3); }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: (h, p) => (p === 60128 && eiscpDev ? new Raw() : new Sock()) });
  const engine = createEngine({ avr, store: { getConfig: () => store.cfg, saveConfig: (c) => { store.cfg = c; }, loadPresets: () => store.presets || [], savePresets: (l) => { store.presets = l; } }, discoverFn: async () => [], identifyFn: async () => null, ...extra });
  const post = (p, b) => engine.handle('POST', p, b);
  const synced = () => until(() => avr.status === 'connected' && avr.state.power != null && !avr.lowQueue.length && !avr.queue.length && !avr.timer && !avr.refreshing);
  return { avr, engine, dev, written, frames, store, post, synced, socks, raws, sock: () => socks.at(-1) };
}
// Fin d'un banc : plus rien de lui n'agit (appli fermée)
const stop = (r) => { r.avr.wanted = false; r.avr.disconnect(); r.avr.removeAllListeners(); for (const k of r.socks) k.removeAllListeners(); };
module.exports = { rig, stop, wait, until, createDevice, createEiscpDevice };
