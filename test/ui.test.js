'use strict';
// Scripts de l'interface : contrôles statiques (aucun navigateur), pour les erreurs qu'aucun autre test ne voit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');

test('chaque script de la page existe et se compile', () => {
  assert.ok(scripts.length > 10);
  for (const f of scripts) assert.doesNotThrow(() => new vm.Script(read(f), { filename: f }), `${f}`);
});

test('« $ » ne rend qu\'un élément : une liste se demande avec « $$ »', () => {
  // « $(…).forEach » plante au clic (c'est arrivé à la fenêtre d'envoi du rapport, dont tous les boutons étaient morts)
  for (const f of scripts.filter((s) => !/^lang-/.test(s))) {
    const bad = read(f).split('\n').filter((l) => /(^|[^$\w])\$\([^)]*\)\.(forEach|map|filter|some|every|find|length)\b/.test(l));
    assert.deepEqual(bad, [], `${f}`);
  }
});

test('envoi espacé (throttle) : la valeur à envoyer est passée en argument, pas relue plus tard', () => {
  // L'égaliseur relisait son tableau au moment de l'envoi différé : entre-temps la réponse de l'ampli l'avait remplacé,
  // et la dernière position d'un glissement n'était jamais envoyée (le point revenait en arrière).
  for (const f of scripts.filter((s) => !/^lang-/.test(s))) {
    const bad = read(f).split('\n').filter((l) => /throttle\(\s*\(\s*\)\s*=>/.test(l));
    assert.deepEqual(bad, [], `${f}`);
  }
});

test('aucune adresse mail dans l\'appli : un rapport part par le site ou par un ticket GitHub', () => {
  for (const f of scripts.filter((s) => !/^lang-/.test(s))) {
    const bad = read(f).split('\n').filter((l) => /mailto:|[\w.-]+@[\w-]+\.[a-z]{2,}|reportEmail/i.test(l));
    assert.deepEqual(bad, [], `${f}`);
  }
});

test('ordre de chargement : la logique avant les écrans qui s\'en servent', () => {
  const at = (f) => { const i = scripts.indexOf(f); assert.ok(i >= 0, `${f} absent de index.html`); return i; };
  assert.ok(at('journal.js') < at('core.js'));
  assert.ok(at('guided.js') < at('guided-ui.js'));
  assert.ok(at('diag.js') < at('guided-ui.js'), 'la découverte guidée reprend la lecture complète et l\'envoi du rapport');
  assert.ok(at('guided-ui.js') < at('boot.js'), 'le bandeau de boot.js ouvre la découverte guidée');
});
