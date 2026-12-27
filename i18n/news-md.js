'use strict';
// Tableau « fixes by receiver » de BETA.md et README.md, tiré de public/news.js et de sa traduction anglaise :
//   node i18n/news-md.js            récrit le tableau dans les deux fichiers, entre les deux repères
// test/news.test.js vérifie que les fichiers livrés sont à jour.
const fs = require('node:fs');
const path = require('node:path');
const News = require('../public/news.js');
const root = path.join(__dirname, '..');
const FILES = ['BETA.md', 'README.md'], START = '<!-- fixes-by-receiver:start -->', END = '<!-- fixes-by-receiver:end -->';

function table() {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, 'en.json'), 'utf8'));
  const when = (date) => (date ? new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : 'next update');
  const rows = News.models().map((m) => `| **${m}** | ${News.fixesFor(m).map((f) => `${en[f.text]} <sub>(${when(f.date)})</sub>`).join('<br>')} |`);
  return ['| Your receiver | What changed since 1.5.5 |', '|---|---|', ...rows].join('\n');
}
// Texte du fichier avec son tableau à jour ; null s'il n'a pas les repères
function render(text) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n', a = text.indexOf(START), b = text.indexOf(END);
  if (a < 0 || b < a) return null;
  return text.slice(0, a + START.length) + nl + nl + table().split('\n').join(nl) + nl + nl + text.slice(b);
}

if (require.main === module) for (const f of FILES) {
  const file = path.join(root, f), next = render(fs.readFileSync(file, 'utf8'));
  if (next === null) { console.log(`${f} : repères absents`); process.exitCode = 1; continue; }
  fs.writeFileSync(file, next); console.log(`${f} : à jour`);
}
module.exports = { FILES, render, table };
