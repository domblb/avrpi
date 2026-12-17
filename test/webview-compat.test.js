'use strict';
// Code de l'interface, copié tel quel dans l'APK (mobile/build-web.js, sans transpilation) : il doit tourner sur une
// WebView Android ancienne. Plancher retenu : Chrome 80 (« ?. » et « ?? » y sont employés partout). Rien de plus récent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', 'public');
const RECENT = [
  [/\|\|=|&&=|\?\?=/, 'affectation logique (Chrome 85)'],
  [/\.replaceChildren\(/, 'replaceChildren (Chrome 86)'],
  [/\.replaceAll\(/, 'replaceAll (Chrome 85)'],
  [/Object\.hasOwn\(/, 'Object.hasOwn (Chrome 93)'],
  [/\.at\(-?\d/, 'Array.prototype.at (Chrome 92)'],
  [/\.findLast(Index)?\(/, 'findLast (Chrome 97)'],
  [/structuredClone\(/, 'structuredClone (Chrome 98)'],
];

test('interface : aucune syntaxe ni méthode plus récente que Chrome 80', () => {
  const found = [];
  for (const f of fs.readdirSync(PUB).filter((n) => n.endsWith('.js'))) {
    fs.readFileSync(path.join(PUB, f), 'utf8').split('\n').forEach((line, i) => {
      for (const [re, what] of RECENT) if (re.test(line)) found.push(`${f}:${i + 1} ${what}`);
    });
  }
  assert.deepEqual(found, []);
});
