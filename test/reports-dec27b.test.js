'use strict';
// Rapports du 27 décembre 2026 (deuxième série).
// VSX-830 (Z6TD-A9TC, 4FPW-4BN6, 4K6C-SMWP) : « Extended Stereo manque alors que l'ampli l'a ». L'ampli annonce SR0041 et
// affiche EXT.STEREO ; l'appli l'appelait « NEURAL SURROUND+Neo:X MUSIC » et proposait 0112, refusé E06.
// VSX-529 (2T2Z-DCCK) : la touche « Auto / Direct » passe au mode suivant ; sans réponse, elle partait trois fois.
// VSX-921 (2YKZ-JJTT) : « 1TO » suivi de « NOT AVAILABLE » sur l'afficheur, sans code d'erreur, renvoyé trois fois.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Avr } = require('../lib/avr');
const { MODE_RULES } = require('../lib/protocol');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rule = (m) => MODE_RULES.models.find((r) => new RegExp(r.re).test(m)) || {};

test('modèles 2015 : 0041 est Extended Stereo, 0112 n\'est plus proposé', () => {
  for (const m of ['VSX-830', 'VSX-830-K', 'VSX-1130', 'SC-LX59', 'SC-LX79', 'SC-LX89']) {
    assert.equal(rule(m).names?.['0041'], 'EXTENDED STEREO', m);
    assert.equal(rule(m).names?.['0040'], 'Dolby Surround', m);
    assert.ok(rule(m).off.includes('0112'), m);
    assert.ok(!rule(m).off.includes('0041'), m);
  }
  assert.equal(rule('VSX-4500').names, undefined, 'un autre modèle au nom proche garde la table commune');
});

test('modèles 2014 : 0040 est Dolby Surround, 0112 reste Extended Stereo', () => {
  for (const m of ['SC-LX58', 'SC-LX78', 'SC-LX88']) {
    assert.deepEqual(rule(m).names, { '0040': 'Dolby Surround' }, m);
    assert.ok(!(rule(m).off || []).includes('0112'), m);
  }
});

// Ampli qui ne répond aux commandes `mute` que par ce que rend `answer`
function fake(answer) {
  const written = [];
  class Sock extends EventEmitter {
    constructor() { super(); setTimeout(() => this.emit('connect'), 1); }
    setEncoding() {} setTimeout() {}
    write(d) { const cmd = d.trim(); written.push(cmd); const l = answer(cmd); if (l) setTimeout(() => this.emit('data', l + '\r\n'), 2); }
    destroy() { setTimeout(() => this.emit('close'), 0); }
  }
  const avr = new Avr({ createSocket: () => new Sock() });
  avr.gapMs = 5; avr.lostMs = 60;
  // Connecté, lecture de fond écartée : seules les commandes du test sont écrites
  const ready = async () => {
    avr.connect('x', 8102);
    for (let i = 0; i < 200 && avr.state.power !== true; i++) await wait(5);
    avr.lowQueue = []; await wait(200); written.length = 0;
  };
  return { avr, written, ready };
}
const times = (list, cmd) => list.filter((c) => c === cmd).length;

test('commandes réduites : un appui sur une touche de mode ne part qu\'une fois, même sans réponse', async () => {
  const { avr, written, ready } = fake((c) => (c === '?P' ? 'PWR0' : null));
  await ready();
  try {
    avr.state.limited = true;
    avr.send('0005SR'); await wait(600);
    assert.equal(times(written, '0005SR'), 1);
    avr.send('0005SR'); await wait(300);
    assert.equal(times(written, '0005SR'), 2, 'un deuxième appui part bien');
  } finally { avr.disconnect(); }
});

test('ampli complet : un mode sans réponse est toujours renvoyé', async () => {
  const { avr, written, ready } = fake((c) => (c === '?P' ? 'PWR0' : null));
  await ready();
  try { avr.send('0005SR'); await wait(600); assert.equal(times(written, '0005SR'), 3); } finally { avr.disconnect(); }
});

test('tonalité : « NOT AVAILABLE » affiché après l\'envoi vaut refus, rien n\'est renvoyé', async () => {
  const na = `FL02${Buffer.from('NOT AVAILABLE ').toString('hex').toUpperCase()}`;
  const { avr, written, ready } = fake((c) => (c === '?P' ? 'PWR0' : c === '1TO' ? na : null));
  await ready();
  try { avr.send('1TO'); await wait(600); assert.equal(times(written, '1TO'), 1); } finally { avr.disconnect(); }
  const lost = fake((c) => (c === '?P' ? 'PWR0' : null));
  await lost.ready();
  try { lost.avr.send('1TO'); await wait(600); assert.equal(times(lost.written, '1TO'), 3, 'sans ce message, la consigne perdue est renvoyée'); } finally { lost.avr.disconnect(); }
});
