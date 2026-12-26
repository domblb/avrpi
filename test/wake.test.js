'use strict';
// Rapports du 26 décembre 2026 : retour dans l'appli après un passage en arrière-plan. Android coupe les liaisons d'une
// appli cachée (« Software caused connection abort ») et la fige.
// VSX-923 (VBTW-56S7, 1.5.6) : la tentative partie appli cachée échouait au retour, la suivante était prévue 30 s plus
// tard ; l'ampli a été choisi de nouveau à la main.
// VSX-921, VSX-LX303 (7CCP-E4PW, XGHF-MT9C) : coupure apprise au retour, trois secondes d'attente avant de se reconnecter.
// VSX-923 (2K7C-JGVM, 1.5.6), VSX-924 (NPQB-4WXY) : premières tentatives refusées, espacées de 3 s puis 6 s.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { createDevice } = require('../lib/fake-device');
const { createBackground } = require('../mobile/native/background');
const Diag = require('../public/journal');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(5); } };

// plan : sort de chaque prise ouverte, dans l'ordre (« ok », « refused », « hang » : ni oui ni non) ; la dernière vaut pour la suite
function make(t, plan) {
  const socks = [], dev = createDevice({ demo: true, profile: 'fy11' });
  class Sock extends EventEmitter {
    constructor() {
      super(); this.at = Date.now(); socks.push(this);
      const how = plan[Math.min(socks.length, plan.length) - 1];
      if (how === 'ok') setTimeout(() => { if (!this.dead) this.emit('connect'); }, 2);
      if (how === 'refused') setTimeout(() => this.fail('ECONNREFUSED (Connection refused)'), 2);
    }
    setEncoding() {} setTimeout() {}
    write(d) { const lines = dev.handle(d.trim()); if (lines.length) setTimeout(() => { if (!this.dead) this.emit('data', lines.map((l) => l + '\r\n').join('')); }, 2); }
    fail(m) { if (this.dead) return; this.emit('error', new Error(m)); this.destroy(); }
    destroy() { if (this.dead) return; this.dead = true; setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.helloMs = 15; avr.retryMs = 100000; avr.stableMs = 30; avr.wakeRetryMs = 40;
  t.after(() => avr.disconnect());
  return { avr, socks };
}

test('retour dans l\'appli : tentative commencée appli cachée abandonnée, une neuve part aussitôt', async (t) => {
  const { avr, socks } = make(t, ['hang', 'ok']);
  avr.wakeStaleMs = 20;
  avr.connect('x', 23);
  await wait(40);
  avr.wake();
  await until(() => avr.status === 'connected', 500);
  assert.equal(socks.length, 2);
  assert.equal(socks[0].dead, true);   // l'ampli n'accepte qu'un client : l'ancienne prise ne reste pas ouverte
});

test('retour dans l\'appli : une tentative qui vient de partir est laissée finir', async (t) => {
  const { avr, socks } = make(t, ['hang']);
  avr.connect('x', 23);
  avr.wake();
  await wait(60);
  assert.equal(socks.length, 1);
  assert.equal(socks[0].dead, undefined);
});

test('retour dans l\'appli : des tentatives refusées se suivent de près, puis reprennent leur espacement', async (t) => {
  const { avr, socks } = make(t, ['refused', 'refused', 'refused', 'ok']);
  avr.connect('x', 23);
  avr.wake();
  await until(() => avr.status === 'connected', 1000);
  assert.equal(socks.length, 4);

  const late = make(t, ['refused']);
  late.avr.wakeWindowMs = 100;
  late.avr.connect('x', 23);
  late.avr.wake();
  await wait(400);
  const n = late.socks.length;
  assert.ok(n >= 2 && n <= 5, `${n} tentatives`);
  await wait(150);
  assert.equal(late.socks.length, n);   // fenêtre passée : retryMs vaut de nouveau
});

test('retour dans l\'appli : liaison coupée pendant l\'absence, apprise juste après, reprise sans attendre', async (t) => {
  const { avr, socks } = make(t, ['ok']);
  avr.connect('x', 23);
  await until(() => avr.heard);
  await wait(50);
  avr.wake();
  socks[0].fail('Software caused connection abort');
  await until(() => socks.length === 2 && avr.status === 'connected', 500);
});

test('retour dans l\'appli : un pair qui ferme aussitôt la connexion n\'est pas rappelé en rafale', async (t) => {
  const { avr, socks } = make(t, ['ok']);
  avr.stableMs = 10000;
  avr.connect('x', 23);
  await until(() => avr.status === 'connected');
  avr.wake();
  socks[0].destroy();
  await wait(200);
  assert.equal(socks.length, 1);
});

test('retour dans l\'appli : rien n\'est rouvert si l\'utilisateur s\'est déconnecté', async (t) => {
  const { avr, socks } = make(t, ['ok']);
  avr.connect('x', 23);
  await until(() => avr.status === 'connected');
  avr.disconnect(); avr.wake();
  await wait(60);
  assert.equal(socks.length, 1);
});

test('arrière-plan : le retour réveille la liaison, libérée ou non ; rien en démo', async () => {
  const link = () => { const calls = []; return { calls, avr: { host: 'x', port: 23, wanted: true, status: 'connected', release() { calls.push('release'); }, reopen() { calls.push('reopen'); }, wake() { calls.push('wake'); } } }; };
  const a = link(), ba = createBackground({ avr: a.avr, isDemo: () => false, delay: 1000 });
  ba.hidden(); ba.visible();
  assert.deepEqual(a.calls, ['wake']);
  const b = link(), bb = createBackground({ avr: b.avr, isDemo: () => false, delay: 5 });
  bb.hidden(); await wait(20); bb.visible();
  assert.deepEqual(b.calls, ['release', 'reopen', 'wake']);
  const c = link(), bc = createBackground({ avr: c.avr, isDemo: () => true, delay: 1000 });
  bc.hidden(); bc.visible();
  assert.deepEqual(c.calls, []);
});

test('écran de connexion affiché pendant l\'absence : au retour, un nouveau délai avant de le montrer', () => {
  let now = 0;
  const gate = Diag.createOverlayGate({ now: () => now, graceMs: 5000 }), lost = { status: 'disconnected', host: 'x', error: 'abort' };
  gate.update(lost, { wasConnected: true, shown: false });
  now = 1200000;   // vingt minutes appli cachée
  assert.equal(gate.update(lost, { wasConnected: true, shown: false }).show, true);
  gate.restart();
  assert.deepEqual(gate.update(lost, { wasConnected: true, shown: false }), { show: false, wait: 5000 });
});

// VSX-922 (APN6-3R58) : « Détecter les disponibles » lancé ampli en veille. Cinquante modes essayés pour rien, et un mode
// refusé (« 0200SR » → E06) masqué pour de bon alors que l'ampli était éteint.
const { load } = require('./_dom');

test('détection des modes : ampli en veille, rien n\'est envoyé et l\'appli dit pourquoi', async () => {
  const sent = [], toasts = [];
  const L = load(['core.js', 'curves.js', 'emphasis.js', 'view-more.js', 'view-sound.js'], { extra: { AboutCard() {}, Scenes: require('../public/scenes'), __toast: (m) => toasts.push(m),
    fetch: async (p, o) => { sent.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({}) }; } } });
  const App = L.run('App');
  L.run('App.toast = __toast;');
  App.meta.modes = { '0001': 'STEREO', '0005': 'A', '0010': 'STANDARD' };
  App.status = 'connected'; App.state = { model: 'VSX-922', power: false, mode: null, input: '04', params: {}, audio: null, names: {}, z2: {}, z3: {}, tuner: {}, video: {} };
  L.find(App.views.sound.el, (d) => d.p.textContent === 'Détecter les disponibles').fire('click'); await wait(30);
  assert.equal(L.dlgFind('Confirmer') || null, null);
  assert.deepEqual(sent, []);
  assert.deepEqual(toasts, ['L\'ampli est en veille. Allume-le pour commencer.']);
});

test('ampli en veille : un mode ou une entrée refusés ne sont pas tenus pour absents du modèle', () => {
  const handlers = {};
  const L = load(['core.js'], { extra: { EventSource: function () { this.addEventListener = (e, f) => { handlers[e] = f; }; } } });
  L.run("App.state = { model: 'VSX-922', power: false, params: {}, names: {} }; App.meta.modes = { '0200': 'ECO' }; App.toast = () => {}; App.render = () => {}; connectSSE();");
  const App = L.run('App'), fire = (r) => handlers.rejected({ data: JSON.stringify(r) });
  fire({ cmd: '0200SR', code: 'E06', sure: true });
  fire({ cmd: '03FN', code: 'E06', sure: true });
  assert.deepEqual([[...App.unsupported('SR')], [...App.unsupported('FN')]], [[], []]);
  App.state.power = true;
  fire({ cmd: '0200SR', code: 'E06', sure: true });
  assert.deepEqual([...App.unsupported('SR')], [200]);
});
