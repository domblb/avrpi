'use strict';
// Écran de connexion (1.5.5, téléphone, 19 décembre) : au retour dans l'appli, « ampli introuvable » s'affichait
// deux secondes avant la reconnexion automatique ; pendant les tentatives, les boutons sautaient selon la longueur
// des messages.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Diag = require('../public/journal');

const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const lost = { status: 'disconnected', host: '192.168.1.20', error: 'socket closed' };

test("écran de connexion : une coupure brève après une connexion réussie ne l'affiche pas", () => {
  let t = 0;
  const gate = Diag.createOverlayGate({ now: () => t, graceMs: 5000 });
  assert.deepStrictEqual(gate.update(lost, { wasConnected: true, shown: false }), { show: false, wait: 5000 });
  t = 2000;
  // Les états suivants de la même coupure ne repoussent pas l'échéance
  assert.deepStrictEqual(gate.update({ status: 'connecting', host: '192.168.1.20' }, { wasConnected: true, shown: false }), { show: false, wait: 3000 });
  t = 2500;
  assert.deepStrictEqual(gate.update({ status: 'connected' }, { wasConnected: true, shown: false }), { show: false, wait: 0 });
  // Nouvelle coupure plus tard : nouveau délai complet
  t = 60000;
  assert.deepStrictEqual(gate.update(lost, { wasConnected: true, shown: false }), { show: false, wait: 5000 });
});

test("écran de connexion : affiché quand la coupure dure, tout de suite au lancement ou sur demande", () => {
  let t = 0;
  const gate = Diag.createOverlayGate({ now: () => t, graceMs: 5000 });
  gate.update(lost, { wasConnected: true, shown: false });
  t = 5000;
  assert.deepStrictEqual(gate.update(lost, { wasConnected: true, shown: false }), { show: true, wait: 0 });
  const fresh = Diag.createOverlayGate({ now: () => 0 });
  assert.strictEqual(fresh.update(lost, { wasConnected: false, shown: false }).show, true, 'jamais connecté : écran tout de suite');
  assert.strictEqual(fresh.update({ status: 'disconnected', retry: false }, { wasConnected: true, shown: false }).show, true, '« Changer de récepteur »');
  assert.strictEqual(fresh.update({ ...lost, demo: true }, { wasConnected: true, shown: false }).show, true, 'démo');
  assert.strictEqual(fresh.update(lost, { wasConnected: true, shown: true }).show, true, 'déjà affiché : reste affiché');
});

test("écran de connexion : la carte ne se recentre pas et les textes d'état ont une place fixe", () => {
  const css = src('public/style.css');
  assert.match(css, /\.overlay \{[^}]*place-items:start center/, 'carte ancrée en haut : un texte plus long ne déplace pas les boutons');
  assert.match(css, /#connTitle \{[^}]*min-height/, 'titre : place réservée');
  assert.match(css, /#connSub \{[^}]*text-overflow:ellipsis/, 'adresse et « Connexion à… » sur une ligne');
  const boot = src('public/boot.js');
  assert.match(boot, /Diag\.createOverlayGate\(/);
});
