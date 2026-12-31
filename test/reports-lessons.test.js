'use strict';
// Leçons des rapports reçus le 10 décembre 2026 (SC-LX87, SC-LX58, VSX-828, VSX-924, appli 1.5.2).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const Diag = require('../public/journal');
const Guided = require('../public/guided');
const { createProbes } = require('../lib/discovery-core');
const { createEngine } = require('../lib/engine');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(20); } };

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');

/* --- VSX-828 : la découverte guidée s'est déroulée pendant que l'ampli était injoignable (son réseau redémarre à
   l'allumage) et a enregistré sept « non ». --- */
const guidedIo = (over = {}) => ({ speed: 0.001, cmd: async () => true, state: () => ({ mute: false, volume: 100, power: true, input: '04' }),
  inputs: () => ['04', '05'], inputName: (x) => x, connected: () => true, ...over });

test('découverte guidée : sans connexion, un essai ne part pas et ne se juge pas', async () => {
  const sent = [];
  const r = await Guided.run('mute', guidedIo({ connected: () => false, cmd: async (n) => { sent.push(n); return false; } }));
  assert.equal(r.offline, true);
  assert.deepEqual(sent, [], 'aucune commande envoyée dans le vide');
});

test('découverte guidée : connexion perdue pendant l\'essai, il est à refaire', async () => {
  let up = true;
  const r = await Guided.run('mute', guidedIo({ connected: () => up, cmd: async () => { up = false; return false; } }));
  assert.equal(r.offline, true);
});

test('découverte guidée : essai normal, et extinction sur un ampli sans veille réseau (perte attendue, pas « hors connexion »)', async () => {
  assert.ok(!(await Guided.run('mute', guidedIo())).offline);
  let up = true;
  const r = await Guided.run('power', guidedIo({ connected: () => up, cmd: async (n) => { if (n === 'powerOff') { up = false; return true; } return false; } }));
  assert.ok(!r.offline, 'c\'est le résultat de l\'essai');
  assert.equal(r.lost, true);
});

test('découverte guidée : commande refusée par l\'appli alors que la connexion tient, l\'essai se juge normalement', async () => {
  assert.ok(!(await Guided.run('mute', guidedIo({ cmd: async () => false }))).offline);
});

test('découverte guidée : un essai resté sans aucune réponse de l\'ampli ne se juge pas (sauf l\'extinction, qui mesure justement cela)', () => {
  assert.equal(Guided.silent('mute', { sent: ['MO', 'MF'], answers: [] }), true);
  assert.equal(Guided.silent('mute', { sent: ['MO'], answers: ['R'] }), false);
  assert.equal(Guided.silent('mute', { sent: [], answers: [] }), false, 'rien envoyé : autre cas');
  assert.equal(Guided.silent('power', { sent: ['PF', 'PO'], answers: [] }), false);
  assert.match(read('guided-ui.js'), /if \(r\.offline \|\| Guided\.silent\(st\.id, r\)\) return offline\(/);
});

test('découverte guidée : un résultat sans aucun « oui » ne masque ni la radio ni les modes (sept « non » pendant une coupure)', () => {
  assert.equal(Guided.usable({ volume: 'no', mute: 'no', radio: 'no', modes: 'no' }), false);
  assert.equal(Guided.usable({ volume: 'yes', radio: 'no' }), true);
  assert.equal(Guided.usable({}), false);
  assert.equal(Guided.usable(undefined), false);
  const ui = read('guided-ui.js');
  assert.match(ui, /App\.guidedVerdict = \(id\) => \{ const v = App\.guidedFor\(\)\?\.verdicts; return Guided\.usable\(v\) \? v\[id\] \|\| null : null; \};/);
  assert.match(ui, /const removed = .*Guided\.usable\(Guided\.verdicts\(results\)\)/);
});

/* --- SC-LX87 : « The receiver is not responding » dans les alertes au démarrage, alors que tout fonctionne ensuite. --- */
test('coupure qui se résout seule : l\'alerte ne reste pas allumée, elle devient un fait passé', () => {
  let t = 0;
  const journal = Diag.createJournal({ now: () => t }), outage = Diag.createOutage({ journal, now: () => t });
  const err = 'failed to connect to /10.0.0.87 (port 23) from /10.0.0.186 (port 36468) after 5000ms';
  outage.fail(err, '10.0.0.87'); t = 31000; outage.fail(err, '10.0.0.87');
  assert.deepEqual([journal.list()[0].sev, journal.unread], ['major', 1]);
  t = 47000; outage.ok();
  const e = journal.list()[0];
  assert.deepEqual([e.sev, journal.unread, e.title], ['minor', 0, 'La connexion a été interrompue un moment']);
  assert.match(e.advice, /revenue d'elle-même/);
  assert.match(e.raw, /after 5000ms · 47 s$/, 'le détail reste pour le diagnostic, avec la durée');
  // Coupure courte : toujours aucune ligne
  outage.fail(err, '10.0.0.87'); t = 52000; outage.ok();
  assert.equal(journal.list().length, 1);
  // Nouvelle coupure longue : signalée tant qu'elle dure ; finie, elle rejoint la précédente (une ligne, un compteur)
  t = 100000; outage.fail(err, '10.0.0.87'); t = 140000; outage.fail(err, '10.0.0.87');
  assert.deepEqual([journal.list().length, journal.list()[0].sev, journal.unread], [2, 'major', 1]);
  t = 150000; outage.ok();
  assert.deepEqual([journal.list().length, journal.list()[0].n, journal.unread], [1, 2, 0]);
});

test('téléphone endormi entre deux tentatives : le temps passé en veille ne compte pas comme une coupure', () => {
  let t = 0;
  const journal = Diag.createJournal({ now: () => t }), outage = Diag.createOutage({ journal, now: () => t });
  outage.fail('Software caused connection abort', '10.0.0.87');   // l'écran s'éteint, l'appli est figée
  t = 3 * 3600000; outage.fail('failed to connect to /10.0.0.87 (port 23) after 5000ms', '10.0.0.87');   // réveil : le Wi-Fi n'est pas encore là
  t += 8000; outage.ok();
  assert.equal(journal.list().length, 0);
  // Une vraie coupure après le réveil reste signalée
  t += 60000; outage.fail('timeout', '10.0.0.87'); t += 20000; outage.fail('timeout', '10.0.0.87'); t += 20000; outage.fail('timeout', '10.0.0.87');
  assert.deepEqual([journal.list().length, journal.list()[0].sev], [1, 'major']);
});

/* --- VSX-828 : dix alertes « Non connecté » en une minute, une par appui pendant la coupure. --- */
test('commande pendant une coupure : un message bref, pas une alerte de plus (l\'écran de connexion le dit déjà)', async () => {
  const dummy = new Proxy(function () {}, { get: (t, k) => (k === 'childNodes' ? [] : dummy), set: () => true, apply: () => dummy });
  let reply = { ok: false, status: 409, statusText: 'Conflict', json: async () => ({ error: 'Non connecté', offline: true }) };
  const ctx = { console, setTimeout, clearTimeout, setInterval, clearInterval, Date, JSON, Math, Object, Promise, String, Number, Array, RegExp, WeakMap, Set, Error,
    document: { addEventListener() {}, body: dummy, querySelector: () => dummy, querySelectorAll: () => [], createElement: () => dummy, createElementNS: () => dummy, createTextNode: () => dummy },
    localStorage: { getItem: () => null, setItem() {} }, window: { addEventListener() {}, scrollTo() {} }, requestAnimationFrame: (f) => setTimeout(f, 16), Sections: { adopt() {} },
    Diag, Zones: require('../public/zones.js'), I18N: { LANGS: {}, lang: 'fr' }, fetch: async () => reply };
  vm.createContext(ctx);
  vm.runInContext(read('core.js') + '\nthis.App = App;', ctx);
  const toasts = []; ctx.App.toast = (m) => toasts.push(m);
  await assert.rejects(ctx.App.api('/api/cmd', { name: 'muteOn' }));
  assert.equal(ctx.App.journal.list().length, 0);
  assert.deepEqual(toasts, ['Non connecté']);
  reply = { ok: false, status: 400, statusText: 'Bad Request', json: async () => ({ error: 'Commande invalide' }) };
  await assert.rejects(ctx.App.api('/api/cmd', { name: 'x' }));
  assert.equal(ctx.App.journal.list().length, 1, 'les autres erreurs restent au journal');
  reply = { ok: false, status: 409, statusText: 'Conflict', json: async () => ({ error: 'Phase : confirmation requise (réglage d\'installation)' }) };
  await assert.rejects(ctx.App.api('/api/set', { code: 'SSF', value: '1' }));
  assert.equal(ctx.App.journal.list().length, 2, 'un autre refus 409 n\'est pas une coupure');
  // La radio ne se pilote que sur l'entrée TUNER (« TFI → E02 » trois fois de suite sur un VSX-924 resté sur une autre entrée)
  const on = (s) => ctx.App.onTuner(s);
  assert.deepEqual([on({ input: '02' }), on({ input: '22' }), on({ input: null }), on({ input: '22', limited: true }), on(null)], [true, false, true, true, true]);
  const view = read('view-home.js');
  assert.match(view, /for \(const c of tunerOnly\) c\.disabled = away;/);
  assert.match(view, /toTuner\.classList\.toggle\('primary', away\);/);
});

test('moteur : une commande sans connexion est refusée avec le marqueur « hors connexion »', async () => {
  const { engine } = engineWith({});
  for (const [p, body] of [['/api/cmd', { name: 'muteOn' }], ['/api/set', { code: 'PQ', value: '1' }], ['/api/send', { cmd: 'MO' }]]) {
    const r = await engine.handle('POST', p, body);
    assert.deepEqual([p, r.status, r.body.offline], [p, 409, true]);
  }
});

/* --- SC-LX58 et VSX-924 : alertes illisibles (« 02TR », « C__60CLV », « TPI ») et alertes pour de simples questions. --- */
test('refus de l\'ampli : nommé par le réglage, pas par son code ; les questions de fond n\'alertent pas', () => {
  const meta = { params: { ATS: { label: 'Center Image' } }, channelNames: { C: 'Centre', SW: 'Caisson' } };
  const what = (cmd, code = 'E02') => Diag.rejectedWhat({ cmd, code }, meta);
  assert.deepEqual(what('?ATS'), { skip: true });
  assert.deepEqual(what('PO'), { skip: true }, 'renvoi de « allumer » pendant que l\'ampli démarre : rien à signaler');
  assert.deepEqual(what('PO', 'E04'), { label: 'Alimentation' });
  assert.deepEqual(what('02TR'), { label: 'Aigus' });
  assert.deepEqual(what('00BA'), { label: 'Graves' });
  assert.deepEqual(what('10ATS'), { label: 'Center Image' });
  assert.deepEqual(what('C__60CLV'), { label: 'Centre' });
  assert.deepEqual(what('SW_26CLV', 'E03'), { label: 'Caisson' });
  assert.deepEqual(what('TPI'), { label: 'Radio' });
  assert.deepEqual(what('TFI'), { label: 'Radio' });
  assert.deepEqual(what('04FN'), { label: 'Entrée' });
  assert.deepEqual(what('120VL'), { label: 'Volume' });
  assert.deepEqual(what('ZZZ'), { label: null });
  assert.match(read('core.js'), /Diag\.rejectedWhat\(r, App\.meta\)/);
});

/* --- SC-LX58 en veille : il accepte la connexion puis reste muet 18 s avant de répondre ; l'appli concluait
   « ne répond pas comme un récepteur Pioneer » et refusait de se connecter. --- */
function fakeNet(ports) {
  return (host, port) => {
    const s = new EventEmitter(), kind = ports[port];
    s.setEncoding = () => {}; s.destroy = () => {}; s.setTimeout = (ms) => { if (!kind) setTimeout(() => s.emit('timeout'), Math.min(ms, 20)); };
    const slow = kind?.slow || 0, t0 = Date.now();   // { slow: ms } : Pioneer muet ce temps-là
    s.write = (d) => { (fakeNet.written ||= []).push(d); if ((kind === 'pioneer' || (slow && Date.now() - t0 >= slow)) && /\?P/.test(d)) setImmediate(() => s.emit('data', slow ? 'PWR1\r\n' : 'PWR0\r\n')); };
    setImmediate(() => {
      if (kind === 'refused') s.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
      else if (kind) { s.emit('connect'); if (kind === 'foreign') s.emit('data', 'login: '); }
    });
    return s;
  };
}
test('diagnostic : un port de contrôle ouvert et totalement muet est distingué d\'un appareil qui parle autre chose', async () => {
  const silent = await createProbes(fakeNet({ 23: 'mute', 8102: 'refused' })).diagnose('10.0.0.9', [23, 8102], 60);
  assert.deepEqual(silent.ports.map((p) => [p.port, p.state, !!p.silent]), [[23, 'open', true], [8102, 'refused', false], [60128, 'none', false]]);
  const foreign = await createProbes(fakeNet({ 23: 'foreign' })).diagnose('10.0.0.9', [23, 8102], 60);
  assert.equal(foreign.ports[0].silent, false);
  const ok = await createProbes(fakeNet({ 23: 'pioneer' })).diagnose('10.0.0.9', [23, 8102], 60);
  assert.deepEqual([ok.verdict, !!ok.ports[0].silent], ['ok', false]);
});

test('récepteur endormi : une seule connexion tenue ouverte, la question reposée jusqu\'à ce qu\'il réponde', async () => {
  fakeNet.written = [];
  assert.equal(await createProbes(fakeNet({ 23: { slow: 900 } })).wake('10.0.0.9', 23, { patience: 6000, every: 30 }), true);
  assert.ok(fakeNet.written.length > 3, 'question reposée');
  const t0 = Date.now();
  assert.equal(await createProbes(fakeNet({ 23: 'mute' })).wake('10.0.0.9', 23, { patience: 200, every: 30 }), false);
  assert.ok(Date.now() - t0 < 600, 'abandon borné');
  assert.equal(await createProbes(fakeNet({ 23: 'refused' })).wake('10.0.0.9', 23, { patience: 200, every: 30 }), false);
});

function engineWith({ diagnoseFn, wakeFn }) {
  let config = {};
  const avr = new Avr({ createSocket: fakeNet({}) });
  const calls = [], waited = [], progress = []; avr.connect = (...a) => calls.push(a.slice(0, 3));
  const engine = createEngine({ avr, identifyFn: async () => null, diagnoseFn, wakeFn: wakeFn && ((h, p) => { waited.push([h, p]); return wakeFn(h, p); }), discoverFn: async () => [],
    store: { getConfig: () => config, saveConfig: (c) => { config = c; }, loadPresets: () => [], savePresets: () => {} } });
  engine.subscribe?.((ev, data) => { if (ev === 'progress') progress.push(data.message); });
  return { engine, calls, waited, progress, config: () => config };
}
const diagOf = (ports, verdict = 'mute', port = null) => async (host) => ({ host, verdict, port, ports });
const SLEEPY = [{ port: 23, state: 'open', answers: false, silent: true }, { port: 8102, state: 'refused', answers: false }, { port: 60128, state: 'none', answers: false }];

test('connexion par adresse à un récepteur endormi : port ouvert et muet, l\'appli l\'attend puis se connecte', async () => {
  const e = engineWith({ diagnoseFn: diagOf(SLEEPY), wakeFn: async () => true });
  const r = await e.engine.handle('POST', '/api/connect', { host: '10.0.0.9' });
  assert.deepEqual([r.status, e.waited, e.calls, e.config().port], [200, [['10.0.0.9', 23]], [['10.0.0.9', 23, null]], 23]);
});

test('connexion par adresse : port muet jusqu\'au bout (carte réseau figée), l\'échec garde son diagnostic et rien n\'est mémorisé', async () => {
  const e = engineWith({ diagnoseFn: diagOf(SLEEPY), wakeFn: async () => false });
  const r = await e.engine.handle('POST', '/api/connect', { host: '10.0.0.9' });
  assert.deepEqual([r.status, r.body.diag.verdict, e.calls, e.config().host], [502, 'mute', [], undefined]);
});

test('connexion par adresse : il a répondu pendant le diagnostic, ou un autre appareil répond autre chose', async () => {
  let e = engineWith({ diagnoseFn: diagOf([{ port: 23, state: 'refused', answers: false }, { port: 8102, state: 'open', answers: true }], 'ok', 8102), wakeFn: async () => true });
  let r = await e.engine.handle('POST', '/api/connect', { host: '10.0.0.9' });
  assert.deepEqual([r.status, e.calls, e.waited], [200, [['10.0.0.9', 8102, null]], []]);
  e = engineWith({ diagnoseFn: diagOf([{ port: 23, state: 'open', answers: false, silent: false }]), wakeFn: async () => true });
  r = await e.engine.handle('POST', '/api/connect', { host: '10.0.0.9' });
  assert.deepEqual([r.status, e.calls, e.waited], [502, [], []], 'pas d\'attente : ce n\'est pas un récepteur endormi');
});

/* --- VSX-828 : son réseau redémarre à l'allumage ; l'appli a mis 80 s à s'apercevoir que plus rien ne revenait. --- */
function link(t, { ignore = () => false } = {}) {
  const dev = createDevice({ demo: true, profile: 'fy11' });
  const written = []; let dead = false, opened = 0;
  class Sock extends EventEmitter {
    constructor() { super(); if (!opened++) setTimeout(() => this.emit('connect'), 5); }   // après la coupure, plus personne
    setEncoding() {} setTimeout() {}
    write(d) {
      const cmd = d.trim(); written.push(cmd);
      if (dead || ignore(cmd)) return;
      const lines = dev.handle(cmd);
      setTimeout(() => this.emit('data', lines.map((l) => l + '\r\n').join('')), 3);
    }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.helloMs = 30; avr.followMs = 60; avr.lostMs = 40; avr.probeMs = 200;
  t.after(() => avr.disconnect());
  return { avr, written, kill: () => { dead = true; } };
}
const idle = (avr) => until(() => avr.status === 'connected' && avr.state.power != null && !avr.lowQueue.length && !avr.timer && !avr.refreshing);

test('liaison morte après des échanges normaux : une consigne sans écho fait poser « ?P » aussitôt, et sans réponse la connexion est tenue pour perdue', async (t) => {
  const { avr, written, kill } = link(t);
  avr.connect('x', 23); await idle(avr);
  kill(); written.length = 0;
  const t0 = Date.now();
  avr.send('MO');
  await until(() => avr.status !== 'connected', 3000);
  assert.ok(written.includes('?P'), written.join(' '));
  assert.equal(avr.lastError, "l'ampli ne répond plus");
  assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
});

test('ampli vivant qui n\'accuse pas une consigne : « ?P » obtient sa réponse, la connexion reste', async (t) => {
  const { avr, written } = link(t, { ignore: (c) => c === 'MO' });
  avr.connect('x', 23); await idle(avr);
  written.length = 0;
  avr.send('MO');
  await wait(700);
  assert.equal(avr.status, 'connected');
  assert.equal(avr.lastError, null);
});

test('ampli qui n\'a encore rien dit depuis la connexion (il sort de veille) : on l\'attend, pas de coupure anticipée', async (t) => {
  const { avr, kill } = link(t);
  kill();
  avr.connect('x', 23); await until(() => avr.status === 'connected');
  avr.send('PO');
  await wait(700);
  assert.equal(avr.status, 'connected');
});
