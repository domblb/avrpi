'use strict';
// Aucun texte français de l'interface sans entrée au catalogue : il resterait en français au milieu d'une interface
// anglaise, allemande… (c'est arrivé : « Récepteurs déjà utilisés », « Traitement SB (THX) », « 0.5 images »).
// Un texte est suspect quand il contient un mot que le catalogue emploie en français et que la traduction anglaise
// n'emploie jamais (« valeur », « entrée » ; pas « mode » ni « volume », identiques dans les deux langues).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const catalog = new Set(Object.keys(JSON.parse(read('i18n/catalog.json'))));
const en = JSON.parse(read('i18n/en.json'));
const words = (s) => s.toLowerCase().match(/[a-zà-ÿœ]{4,}/g) || [];
const enWords = new Set(Object.values(en).flatMap(words));
const frWords = new Set([...catalog].flatMap(words).filter((w) => !enWords.has(w)));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patterns = [...catalog].filter((k) => k.includes('{}') && /[A-Za-zÀ-ÿ]/.test(k.replace(/\{\}/g, '')))
  .map((k) => new RegExp('^' + k.split('{}').map(esc).join('(.+?)') + '$', 's'));
const known = (s) => {
  const core = s.trim();
  if (!core || catalog.has(core) || patterns.some((p) => p.test(core))) return true;
  const c = /^(.*?)(\s*\(\d+\))$/.exec(core);
  return !!(c && c[1] && catalog.has(c[1]));
};

// Ce qui n'est pas un texte affiché tel quel, avec la raison.
const IGNORE = new Set([
  'journal', 'gestion', 'ticket', 'neutre', 'graves', 'enceintes', 'espace', 'synchro',   // identifiants (classes, groupes, scènes)
  'images',                                             // unité : affichée avec sa valeur, clé « {} images »
  'ouvert mais muet', 'fermé', 'sans réponse',          // état d'un port : affiché avec le port, clés « {} fermé »…
  'Langue / Language',                                  // volontairement dans deux langues
  'Compression Boundary Gain',                          // nom de réglage Pioneer
  // Contenu du rapport de diagnostic et du message qui l'accompagne (lus par l'auteur, pas affichés)
  'connexion : {}{}', 'connexion : connected', '{} (démo)', 'masquée', "nom d'hôte masqué",
  "Voici un rapport de diagnostic d'AVRpi (fichier joint).", 'Ampli : {} · firmware {}', 'Appli : v{} ({})',
  'Problème constaté : {}', 'Problème constaté : (décris-le ici)',
  "C'est normal sur certains modèles. {}",              // suivi d'une phrase : les deux textes complets sont au catalogue
]);
const skip = (s) => IGNORE.has(s) || /^[a-z0-9]+:\S/.test(s)      // « vue:Titre de carte » (aide des sections)
  || !/[a-zà-ÿ]/.test(s)                                           // tout en capitales : nom affiché par l'ampli
  || /^application\//.test(s) || /=>|^[a-z-]+:[^;]*;|^\s*[.#\[]|^\^|\\d|^https?:|^\/|function\s*\(/.test(s);

// Chaînes littérales d'un source JavaScript ou Java, commentaires exclus ; ${…} devient {}
function literals(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i], two = src.slice(i, i + 2);
    if (two === '//') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (two === '/*') { i = src.indexOf('*/', i + 2); i = i < 0 ? src.length : i + 2; continue; }
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1, s = '';
      for (; j < src.length; j++) {
        const c = src[j];
        if (c === '\\') { const n = src[j + 1]; s += n === 'n' ? '\n' : n; j++; continue; }
        if (ch === '`' && c === '$' && src[j + 1] === '{') {
          let depth = 1; j += 2;
          while (j < src.length && depth) { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; j++; }
          j--; s += '{}'; continue;
        }
        if (c === ch || (ch !== '`' && c === '\n')) break;
        s += c;
      }
      out.push(s);
      i = j + 1; continue;
    }
    i++;
  }
  return out;
}

const dir = (d, re) => fs.readdirSync(path.join(root, d)).filter((f) => re.test(f)).map((f) => `${d}/${f}`);
const JAVA = 'mobile/android/app/src/main/java/fr/pioneerremote/app';
const files = [...dir('public', /^(?!lang-).*\.js$/), ...dir('lib', /^(?!fake-).*\.js$/), ...dir(JAVA, /\.java$/)];

test('tout texte français de l\'interface a une entrée au catalogue des traductions', () => {
  const missing = [];
  const check = (text, where) => {
    // Un texte avec des balises (« icône<span>Plus</span> ») est affiché morceau par morceau
    for (const part of text.split(/<[^>]*>/)) {
      const s = part.trim();
      if (s.length < 3 || s === '{}' || skip(s) || known(s)) continue;
      if (words(s).some((w) => frWords.has(w))) missing.push(`${where} : ${s.slice(0, 90)}`);
    }
  };
  for (const f of files) for (const s of literals(read(f))) check(s, f);
  const html = read('public/index.html').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<svg[\s\S]*?<\/svg>/g, '');
  for (const m of html.matchAll(/>([^<>]+)</g)) check(m[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&'), 'public/index.html');
  for (const m of html.matchAll(/(?:placeholder|title|aria-label|alt)="([^"]+)"/g)) check(m[1], 'public/index.html');
  assert.deepEqual([...new Set(missing)], [], 'ajoute ces textes à i18n/catalog.json et aux langues (ou à IGNORE si ce ne sont pas des textes affichés)');
});

test('une unité écrite en toutes lettres se traduit avec sa valeur', () => {
  const { PARAMS } = require('../lib/protocol');
  for (const [code, def] of Object.entries(PARAMS)) {
    if (!def.unit || !words(def.unit).some((w) => frWords.has(w))) continue;
    assert.ok(catalog.has(`{} ${def.unit}`), `${code} : clé « {} ${def.unit} » absente du catalogue`);
  }
});
