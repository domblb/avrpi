'use strict';
// Préréglages prêts à l'emploi (public/scenes.js) : courbes d'égaliseur et ambiances.
const test = require('node:test');
const assert = require('node:assert/strict');
const Scenes = require('../public/scenes');
const { PARAMS, CMD } = require('../lib/protocol');

const curve = (id) => Scenes.CURVES.find((c) => c.id === id);
const scene = (id) => Scenes.SCENES.find((s) => s.id === id);
const flat = [0, ...Array(10).fill(50)];

test('courbes : 10 bandes chacune, dans la plage ±6 dB de l\'ampli, noms et identifiants uniques', () => {
  for (const c of Scenes.CURVES) {
    assert.equal(c.db.length, 10, c.id);
    assert.ok(c.db.every((d) => Number.isInteger(d) && d >= -6 && d <= 6), c.id);
    assert.ok(c.name && c.hint, c.id);
  }
  assert.equal(new Set(Scenes.CURVES.map((c) => c.id)).size, Scenes.CURVES.length);
  assert.equal(new Set(Scenes.CURVES.map((c) => c.name)).size, Scenes.CURVES.length);
});

test('courbe → valeurs de l\'ampli : 50 = 0 dB, 2 unités par dB, la première valeur (mode) est gardée', () => {
  assert.deepEqual(Scenes.eqValues(curve('flat'), [3, 55, 40, 50, 50, 50, 50, 50, 50, 50, 62]), [3, ...Array(10).fill(50)]);
  assert.deepEqual(Scenes.eqValues(curve('voice'), flat), [0, 46, 46, 48, 50, 52, 56, 56, 54, 50, 50]);
  // La commande envoyée est bien celle de l'égaliseur, avec ces valeurs
  assert.equal(CMD.eqSet(Scenes.eqValues(curve('bass'), flat)), '0060585652505050505050ATB');
});

test('courbe : plage de l\'ampli respectée, et interpolation quand il n\'a pas 10 bandes', () => {
  const v = Scenes.eqValues(curve('bass'), flat, { min: 44, max: 56 });
  assert.ok(v.slice(1).every((x) => x >= 44 && x <= 56));
  assert.equal(v[1], 56);
  const five = Scenes.eqValues(curve('loud'), [0, 50, 50, 50, 50, 50]);
  assert.equal(five.length, 6);
  assert.equal(five[1], 60, 'première bande = premier point de la courbe');
  assert.equal(five[5], 58, 'dernière bande = dernier point de la courbe');
});

test('courbe en place : reconnue d\'après les valeurs de l\'ampli', () => {
  assert.equal(Scenes.currentCurve(flat).id, 'flat');
  assert.equal(Scenes.currentCurve(Scenes.eqValues(curve('rock'), flat)).id, 'rock');
  assert.equal(Scenes.currentCurve([0, 51, ...Array(9).fill(50)]), null);
  assert.equal(Scenes.currentCurve(null), null);
});

test('ambiances : seulement des réglages connus, non protégés, avec des valeurs qui existent', () => {
  for (const s of Scenes.SCENES) {
    assert.ok(s.name && s.hint && Object.keys(s.set).length, s.id);
    for (const [code, wanted] of Object.entries(s.set)) {
      const def = PARAMS[code];
      assert.ok(def && !def.risky && !def.readOnly && !def.writeOnly, `${s.id} ${code}`);
      for (const v of wanted) assert.ok(def.type === 'bool' ? v === 0 || v === 1 : def.options[v] !== undefined, `${s.id} ${code}=${v}`);
    }
  }
});

test('ambiance sur un ampli donné : réglages absents écartés, première valeur acceptée retenue', () => {
  const meta = { params: PARAMS };
  // VSX-921 : pas de Loudness Management (aucune réponse), Dialog Enhancement sans Up 1 à Up 4
  const state = { params: { ATL: 0, ATM: 0, ATH: 0, ATG: 0, ATA: 1 } };
  const unsup = (code) => (code === 'ATH' ? [2, 3, 4, 5] : []);
  const night = Scenes.plan(scene('night'), state, meta, unsup);
  assert.deepEqual(night.map((x) => [x.code, x.value, x.text]), [['ATL', 3, 'Max'], ['ATM', 2, '-10 dB'], ['ATH', 1, 'Flat']]);
  assert.equal(Scenes.isActive(night), false);
  const movie = Scenes.plan(scene('movie'), state, meta, unsup);
  assert.equal(Scenes.isActive(movie), true, 'tout est déjà à la bonne valeur');
  assert.deepEqual(Scenes.plan(scene('night'), { params: {} }, meta), [], 'ampli qui ne connaît aucun de ces réglages');
  assert.equal(Scenes.isActive([]), false);
});
