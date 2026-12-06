'use strict';
// Aide « ? » des sections (public/sections.js) : tout ce qu'elle cite existe, et elle ne parle que de ce que l'ampli a.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Sections = require('../public/sections');
const { PARAMS } = require('../lib/protocol');
const { PARAM_HELP, VIDEO_HELP, GLOSSARY } = require('../lib/help');

const meta = {
  params: Object.fromEntries(Object.entries(PARAMS).map(([c, d]) => [c, { ...d, help: PARAM_HELP[c] }])),
  glossary: GLOSSARY, videoHelp: VIDEO_HELP,
};
const dir = path.join(__dirname, '..', 'public');
const sources = fs.readdirSync(dir).filter((f) => /\.js$/.test(f) && !/^lang-|^sections\.js$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

test('aide des sections : chaque référence (glossaire, réglage, groupe, vidéo) existe', () => {
  const groups = new Set(Object.values(PARAMS).map((d) => d.group));
  for (const [key, help] of Object.entries(Sections.HELP)) {
    for (const [g, names] of Object.entries(help.gloss || {})) {
      const group = GLOSSARY.find((x) => x.title === g);
      assert.ok(group, `${key} : groupe de glossaire « ${g} »`);
      for (const n of names || []) assert.ok(group.items.some(([t]) => t === n), `${key} : « ${n} » dans « ${g} »`);
    }
    for (const c of help.params || []) assert.ok(PARAM_HELP[c], `${key} : réglage ${c}`);
    for (const g of help.groups || []) assert.ok(groups.has(g), `${key} : groupe ${g}`);
    for (const k of help.video || []) assert.ok(VIDEO_HELP[k], `${key} : vidéo ${k}`);
    assert.ok(help.intro || Sections.entries(help, meta).length, `${key} : une explication au moins`);
  }
});

test('aide des sections : chaque clé correspond à un titre de carte de l\'interface', () => {
  for (const key of Object.keys(Sections.HELP)) {
    const title = key.slice(key.indexOf(':') + 1);
    const quoted = [`'${title.replace(/'/g, "\\'")}'`, `"${title}"`];
    assert.ok(quoted.some((q) => sources.includes(q)), `titre introuvable dans l'interface : ${title}`);
  }
});

test('aide d\'une section : seuls les réglages que l\'ampli a répondus sont expliqués', () => {
  const help = Sections.helpFor('sound', 'Réglages audio');
  const all = Sections.entries(help, meta).map(([t]) => t);
  assert.ok(all.includes('Dialog Enhancement') && all.includes('Virtual Height'));
  const some = Sections.entries(help, meta, { params: { ATH: 1, ATL: 0 }, video: {} }).map(([t]) => t);
  assert.deepEqual(some, ['Dialog Enhancement', 'Dynamic Range']);
  // Le libellé en tête de l'explication n'est pas répété
  assert.ok(!Sections.entries(help, meta, { params: { ATH: 1 } })[0][1].startsWith('Dialog Enhancement'));
  const video = Sections.entries(Sections.helpFor('video', 'Mode vidéo'), meta, { params: {}, video: { C: '0' } });
  assert.equal(video.length, 1);
});

test('aide : l\'accueil reprend l\'aide des modes d\'écoute, un titre inconnu n\'a pas d\'aide', () => {
  assert.equal(Sections.helpFor('home', "Mode d'écoute"), Sections.helpFor('sound', "Mode d'écoute"));
  assert.equal(Sections.helpFor('sound', 'Inconnu'), null);
});
