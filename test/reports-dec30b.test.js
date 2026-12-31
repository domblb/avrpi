'use strict';
// Rapports du 30 décembre 2026 (VSX-923 NB9K-7CD4, VSX-924 2RHF-X8KE et QRBZ-N94F) : ampli choisi après une recherche,
// première connexion refusée en 15 ms, réussie trois secondes plus tard. L'appli venait de fermer sa propre connexion
// d'identification (« ?P ») et l'ampli, qui n'accepte qu'un client, n'avait pas encore libéré la place.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createEngine } = require('../lib/engine');
const { createDevice } = require('../lib/fake-device');
const { createProbes } = require('../lib/discovery-core');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(5); } };

// Ampli à une seule place, rendue releaseMs après la fermeture du client ; port 23 seulement
function make(t, { releaseMs = 120, dead = () => false } = {}) {
  const dev = createDevice({ demo: true, profile: 'fy11' }), log = [], statuses = [];
  let busyUntil = 0, holder = null;
  class Sock extends EventEmitter {
    constructor(host, port) {
      super();
      setTimeout(() => {
        if (this.dead) return;
        const free = port === 23 && !dead() && !holder && Date.now() >= busyUntil;
        log.push(free ? 'ok' : 'refused');
        if (!free) return this.fail('ECONNREFUSED (Connection refused)');
        holder = this; this.emit('connect');
      }, 2);
    }
    setEncoding() {} setTimeout() {}
    write(d) { const lines = dev.handle(d.trim()); if (lines.length) setTimeout(() => { if (!this.dead) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, 2); }
    fail(m) { if (this.dead) return; this.emit('error', new Error(m)); this.destroy(); }
    destroy() { if (this.dead) return; this.dead = true; if (holder === this) { holder = null; busyUntil = Date.now() + releaseMs; } setTimeout(() => this.emit('close'), 0); }
  }
  const createSocket = (h, p) => new Sock(h, p), probes = createProbes(createSocket);
  const avr = new Avr({ createSocket });
  avr.gapMs = 5; avr.helloMs = 15; avr.retryMs = 100000; avr.settleRetryMs = 40;
  avr.on('status', (d) => statuses.push(d.status + (d.error ? '!' : '')));
  const store = { cfg: {} };
  const engine = createEngine({ avr, store: { getConfig: () => store.cfg, saveConfig: (c) => { store.cfg = c; }, loadPresets: () => [], savePresets() {} },
    discoverFn: async () => [], identifyFn: (h) => probes.identify(h, [23], 300), diagnoseFn: null });
  t.after(() => avr.disconnect());
  return { avr, engine, log, statuses };
}

test('ampli choisi juste après son identification : la place encore prise est redemandée sans annoncer d\'échec', async (t) => {
  const { avr, engine, log, statuses } = make(t);
  await engine.handle('POST', '/api/connect', { host: '192.0.2.10' });
  await until(() => avr.status === 'connected', 1500);
  assert.equal(log[0], 'ok');            // l'identification
  assert.ok(log.includes('refused'));    // la place n'était pas rendue : c'est bien le cas des rapports
  assert.ok(!statuses.includes('disconnected!'), statuses.join(' '));
});

test('ampli qui refuse toujours : l\'échec est dit après quelques secondes, puis les tentatives reprennent leur espacement', async (t) => {
  let off = false;
  const { avr, engine, log, statuses } = make(t, { dead: () => off });
  avr.settleMs = 200;
  await engine.handle('POST', '/api/connect', { host: '192.0.2.10' });
  off = true;
  await until(() => statuses.includes('disconnected!'), 1500);
  const n = log.length;
  await wait(150);
  assert.equal(log.length, n);
  assert.match(avr.lastError || '', /REFUSED/);
});

test('ampli choisi pendant l\'attente de la place : la tentative du précédent ne repart pas', async (t) => {
  const { avr, engine, log } = make(t, { releaseMs: 5000 });
  await engine.handle('POST', '/api/connect', { host: '192.0.2.10' });
  await until(() => log.includes('refused'));
  await wait(10);
  avr.disconnect();
  const n = log.length;
  await wait(150);
  assert.equal(log.length, n);
  assert.equal(avr.status, 'disconnected');
});

test('port refusé sans identification préalable : l\'échec reste dit tout de suite', async (t) => {
  const { avr, engine, statuses } = make(t, { dead: () => true });
  await engine.handle('POST', '/api/connect', { host: '192.0.2.10', port: 23 });
  await until(() => statuses.includes('disconnected!'), 300);
  assert.equal(avr.status, 'disconnected');
});

// VSX-922 (5RJR-YXEE) : « 09VTC » (4K/24p) refusé E06 et touche « Sortie HDMI » (HPA) refusée E04 dix fois en trois jours
function refusals(files) {
  const { load } = require('./_dom'), on = {};
  const { ctx, L } = ((x) => ({ ctx: x.ctx || {}, L: x }))(load(files, { extra: { EventSource: function () { this.addEventListener = (e, f) => { on[e] = f; }; } } }));
  const App = L.App || L.run('App');
  L.run('connectSSE()'); App.render = () => {};
  const state = (power = true) => ({ model: 'VSX-922', power, params: {}, names: {}, video: { C: '00' }, levelsMode: 'CLV' });
  const refuse = (r, power) => { App.state = state(power); on.rejected({ data: JSON.stringify(r) }); };
  return { App, L, refuse, state, ctx };
}
test('résolution refusée par le modèle : retirée des choix ; refus douteux, passager ou en veille, rien', () => {
  const { App, refuse } = refusals(['core.js']), no = () => [...App.unsupported('VTC')];
  refuse({ cmd: '09VTC', code: 'E06' }); assert.deepEqual(no(), []);
  refuse({ cmd: '09VTC', code: 'E02', sure: true }); assert.deepEqual(no(), []);
  refuse({ cmd: '09VTC', code: 'E06', sure: true }, false); assert.deepEqual(no(), []);
  refuse({ cmd: '09VTC', code: 'E06', sure: true }); assert.deepEqual(no(), [9]);
});
test('touche « Sortie HDMI » inconnue du modèle : retirée après un refus sûr', () => {
  const { App, refuse } = refusals(['core.js']), no = () => [...App.unsupported('key')];
  refuse({ cmd: 'HPA', code: 'E04' }); assert.deepEqual(no(), []);
  refuse({ cmd: 'HPA', code: 'E02', sure: true }); assert.deepEqual(no(), []);
  refuse({ cmd: 'HPA', code: 'E04', sure: true }); assert.deepEqual(no(), ['HPA']);
});
test('écrans Vidéo et Télécommande : ce qui a été refusé n\'est plus affiché', () => {
  const { App, L, refuse, state } = refusals(['core.js', 'curves.js', 'view-sound.js', 'view-remote.js']);
  App.meta.videoHelp = {};
  const labels = (name) => { const v = App.views[name]; v.update(state()); return L.all(v.el).filter((e) => e._.tag === 'button' && e._.p.hidden !== true).map((e) => e._.p.textContent); };
  assert.ok(labels('video').includes('4K/24p')); assert.ok(labels('remote').includes('Sortie HDMI'));
  refuse({ cmd: '09VTC', code: 'E06', sure: true }); refuse({ cmd: 'HPA', code: 'E04', sure: true });
  assert.ok(!labels('video').includes('4K/24p')); assert.ok(labels('video').includes('4K'));
  assert.ok(!labels('remote').includes('Sortie HDMI')); assert.ok(labels('remote').includes('Paramètres vidéo'));
});
