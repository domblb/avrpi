'use strict';
// Rapports du 13 décembre 2026 (appli 1.5.4) : VSX-LX303 de 2018, protocole eISCP sur le port 60128. Sa fiche NRI est
// arrivée en moins de 0,2 s à chacune des six connexions ; elle annonce (comme la fiche publique du modèle) volstep="0"
// volmax="82" pour les zones 1, 2 et 3. Ce qui gênait l'utilisateur : des touches de la télécommande sans équivalent
// eISCP (« E04 », pressées jusqu'à huit fois), et l'essai guidé des modes qui envoyait le code Pioneer « 0001 » (STEREO) :
// refusé par le pont, il notait au journal « le mode STEREO n'existe pas sur ce modèle ».
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { EiscpBridge, createDeframer, parseNri } = require('../lib/eiscp');
const { createEiscpDevice } = require('../lib/fake-eiscp');
const Guided = require('../public/guided');
const { load } = require('./_dom');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('délai dépassé'); await wait(10); } };

// Fiche du VSX-LX303 telle que l'ampli l'envoie (structure de la fiche publique du modèle) : identifiants d'entrée en
// minuscules, espace avant « /> », zone 4 éteinte, sélecteur « 80 » (Source) sans équivalent dans l'appli
const SELECTORS = [['10', 'BD/DVD', '07'], ['01', 'CBL/SAT', '07'], ['02', 'GAME', '01'], ['11', 'STRM BOX', '07'], ['55', 'HDMI5', '01'],
  ['56', 'HDMI6', '01'], ['03', 'AUX', '07'], ['25', 'AM', '07'], ['24', 'FM', '07'], ['23', 'CD', '07'], ['12', 'TV', '03'], ['22', 'PHONO', '07'],
  ['2b', 'NET', '07'], ['29', 'USB Front', '07'], ['2a', 'USB Rear', '07'], ['2e', 'BLUETOOTH', '07'], ['80', 'Source', '06']];
const LX303_NRI = `<?xml version="1.0" encoding="utf-8"?>
<response status="ok">
    <device id="VSX-LX303">
        <brand>Pioneer</brand>
        <category>AV Receiver</category>
        <year>2018</year>
        <model>VSX-LX303</model>
        <firmwareversion>1060-8000-1050-0010-0000</firmwareversion>
        <zonelist count="4">
            <zone id="1" value="1" name="Main" volmax="82" volstep="0" src="1" dst="1" lrselect="0" />
            <zone id="2" value="1" name="Zone2" volmax="82" volstep="0" src="0" dst="0" lrselect="0" />
            <zone id="3" value="1" name="Zone3" volmax="82" volstep="0" src="0" dst="0" lrselect="0" />
            <zone id="4" value="0" name="Zone4" volmax="0" volstep="0" src="0" dst="0" lrselect="0" />
        </zonelist>
        <selectorlist count="17">
${SELECTORS.map(([id, name, zone]) => `            <selector id="${id}" value="1" name="${name}" zone="${zone}" iconid="${id}" />`).join('\n')}
        </selectorlist>
        <presetlist count="40">
            <preset id="01" band="0" freq="0" name="" />
            <preset id="0a" band="0" freq="0" name="" />
        </presetlist>
    </device>
</response>
`;

test('fiche du VSX-LX303 : 0,5 dB par pas dans les trois zones, et les entrées des rapports', () => {
  const info = parseNri(LX303_NRI);
  for (const z of ['1', '2', '3']) assert.deepEqual(info.scales[z], { db: 0.5, max: 200 }, `zone ${z}`);
  const b = Object.create(EiscpBridge.prototype);
  b.info = info;
  // Liste « inputs » des cinq rapports
  assert.deepEqual(Object.keys(b._inputs(1)).sort(), ['00', '01', '02', '05', '06', '10', '16', '17', '23', '24', '25', '26', '29', '33', '49']);
});

// Pont branché sur l'ampli simulé, réglé comme le VSX-LX303 des rapports (volumes captés dans la trace : VOL056, ZV39, YV39)
function bridge(devOpts = {}, state = {}, tune = () => {}) {
  const dev = createEiscpDevice(devOpts), sent = [], lines = [], infos = [];
  Object.assign(dev.state, state);
  const df = createDeframer();
  class Raw extends EventEmitter {
    constructor() { super(); this.io = dev.stream(); setTimeout(() => this.emit('connect'), 5); }
    setEncoding() {} setTimeout() {} setKeepAlive() {}
    write(d) { const s = typeof d === 'string' ? d : d.toString('latin1'); sent.push(...df(s)); const out = this.io(s); if (out) setTimeout(() => this.emit('data', out), 3); }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const b = new EiscpBridge(() => new Raw(), '192.0.2.1');
  tune(b);
  b.on('data', (d) => lines.push(...d.split('\r\n').filter(Boolean)));
  b.on('info', (t) => infos.push(t));
  const ready = new Promise((res) => b.once('connect', res));
  return { b, dev, sent, lines, infos, ready, end: () => b.destroy() };
}

test('VSX-LX303 : mêmes volumes qu\'en 1.5.4 (VOL056, ZV39, YV39), échelle notée au journal', async () => {
  const k = bridge({ zones: { 3: { value: 1, volmax: 82, volstep: 0 } } }, { MVL: 0x3B, ZPW: '01', ZVL: 0x50, PW3: '01', VL3: 0x50 });
  await k.ready;
  k.b.write('?V\r?ZV\r?YV\r');
  await until(() => k.lines.includes('YV39'));
  assert.ok(k.lines.includes('VOL056'), k.lines.join(' '));
  assert.ok(k.lines.includes('ZV39'), k.lines.join(' '));
  assert.ok(k.infos.includes('eiscpNri=yes volstep1=0 volmax1=82 volstep2=0 volmax2=82 volstep3=0 volmax3=82'), k.infos.join(' | '));
  k.end();
});

// Sans fiche, le volume reste caché à l'appli (échelle inconnue). Une seule question NRIQSTN par connexion : si sa
// réponse se perdait (ampli occupé à la mise sous tension, trame perdue), l'utilisateur n'avait plus de niveau de volume
// jusqu'à la connexion suivante, et « + » s'arrêtait au compte 82 (−41 dB sur ce modèle à 0,5 dB par pas).
test('fiche sans réponse à la première question : redemandée, le volume revient sans reconnexion', async () => {
  const k = bridge({ nriSkip: 1 }, { MVL: 0x3B }, (b) => { b.nriRetryMs = 50; });
  await k.ready;
  k.b.write('?V\r');
  await until(() => k.lines.includes('VOL056'), 4000);
  assert.equal(k.sent.filter((f) => f === 'NRIQSTN').length, 2, 'deuxième question, qui a eu sa réponse');
  assert.ok(k.infos.some((t) => t.startsWith('eiscpNri=late')), k.infos.join(' | '));
  k.end();
});

test('fiche jamais reçue : quelques questions de plus seulement, puis plus rien', async () => {
  const k = bridge({ nri: false }, {}, (b) => { b.nriRetryMs = 20; });
  await k.ready;
  await wait(400);
  const n = k.sent.filter((f) => f === 'NRIQSTN').length;
  assert.ok(n >= 2 && n <= 4, `${n} questions NRIQSTN`);
  k.end();
});

// Essai guidé des modes : « 0001 » (STEREO) est un code Pioneer classique, sans équivalent eISCP (codes 5000 et plus).
function modeIo(start) {
  const s = { protocol: 'eiscp', mode: start }, sent = [];
  return { sent, io: { speed: 0.01, state: () => s, inputs: () => [], inputName: (id) => id, connected: () => true,
    cmd: async (name, arg) => { sent.push([name, arg]); if (name === 'modeSet' && +arg >= 5000) s.mode = arg; return +arg >= 5000; } } };
}

test('essai guidé des modes sur un ampli eISCP : un mode eISCP, et retour au mode de départ', async () => {
  for (const [start, target] of [['5012', '5000'], ['5000', '5001']]) {
    const { io, sent } = modeIo(start);
    const r = await Guided.run('modes', io);
    assert.deepEqual(sent, [['modeSet', target], ['modeSet', start]]);
    assert.equal(r.echo, true);
    assert.equal(r.restored, true);
  }
});

// Télécommande : Statut, paramètres audio / vidéo, sortie HDMI, choix du canal et « Quitter les menus » n'ont pas
// d'équivalent eISCP (le pont répond « E04 ») ; l'utilisateur les a pressés en vain jusqu'à huit fois.
test('télécommande d\'un ampli eISCP : les touches sans équivalent sont masquées', () => {
  const L = load(['core.js', 'view-remote.js']);
  const App = L.run('App'), view = App.views.remote;
  const btn = (label) => L.find(view.el, (d) => d.tag === 'button' && (d.p.textContent === label || d.p.text === label));
  // Masquée elle-même ou dans un bloc masqué
  const shown = (target) => { const walk = (e, hid) => { const h = hid || e._.p.hidden === true; if (e === target) return !h; for (const k of e._.kids) { const r = k && k._ ? walk(k, h) : null; if (r != null) return r; } return null; }; return walk(view.el, false); };
  const LABELS = ['ⓘ Statut', 'Paramètres audio', 'Paramètres vidéo', 'Sortie HDMI', 'Sélection du canal', 'Quitter les menus'];
  for (const l of LABELS) assert.ok(btn(l), `touche « ${l} » trouvée`);
  view.update({ protocol: 'eiscp' });
  for (const l of LABELS) assert.equal(shown(btn(l)), false, `« ${l} » masquée`);
  for (const l of ['↩ Retour', '⌂ Menu principal']) assert.equal(shown(btn(l)), true, `« ${l} » gardée (OSDEXIT, OSDHOME)`);
  view.update({ protocol: null });
  for (const l of LABELS) assert.equal(shown(btn(l)), true, `« ${l} » visible sur un Pioneer classique`);
});
