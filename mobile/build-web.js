'use strict';
// Prépare www/ : copie l'interface (../public) et empaquette le moteur local (native/entry.js) dans native.js.
// « --play » (ou AVRPI_CHANNEL=play) : version Google Play, sans le module des mises à jour hors boutique
// (public/update-apk.js). Une appli distribuée par Google Play ne se met à jour que par Google Play.
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const APK_ONLY = ['update-apk.js'];
// Ce qui ne doit pas rester dans la version Google Play : lien vers un APK, interrogation de GitHub pour une mise à jour
const PLAY_FORBIDDEN = /\.apk\b|releases\/download|api\.github\.com/i;

// Copie de l'interface et page d'accueil adaptée à l'APK. Sans dépendance : testé tel quel (test/play-build.test.js).
function prepare({ pub = path.join(root, '..', 'public'), out = path.join(root, 'www'), play = false } = {}) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(pub)) if (!play || !APK_ONLY.includes(f)) fs.copyFileSync(path.join(pub, f), path.join(out, f));
  // native.js doit s'exécuter avant core.js (il remplace fetch et EventSource)
  // Pas de viewport-fit=cover dans l'APK : Android (15+) dessine sinon l'appli derrière la barre d'état et la barre de navigation ;
  // sans lui, la WebView est placée entre les deux barres.
  let html = fs.readFileSync(path.join(out, 'index.html'), 'utf8')
    .replace(', viewport-fit=cover', '')
    .replace('<script src="core.js"></script>', '<script src="native.js"></script>\n<script src="core.js"></script>');
  if (!html.includes('native.js')) throw new Error('index.html : balise core.js introuvable');
  if (html.includes('viewport-fit')) throw new Error('index.html : viewport-fit est resté (la balise viewport a changé ?)');
  for (const f of APK_ONLY) {
    const tag = `<script src="${f}"></script>`;
    if (!html.includes(tag)) throw new Error(`index.html : balise ${f} introuvable`);
    if (play) html = html.split(tag + '\r\n').join('').split(tag + '\n').join('').split(tag).join('');
  }
  fs.writeFileSync(path.join(out, 'index.html'), html);
  return out;
}

// Version Google Play : rien de ce qui est livré ne doit mener à un APK. Retourne les fichiers fautifs.
function playLeaks(out) {
  return fs.readdirSync(out).filter((f) => /\.(js|html|json|css)$/.test(f) && PLAY_FORBIDDEN.test(fs.readFileSync(path.join(out, f), 'utf8')));
}

if (require.main === module) {
  const play = process.argv.includes('--play') || process.env.AVRPI_CHANNEL === 'play';
  const out = prepare({ play });
  require('esbuild').buildSync({
    entryPoints: [path.join(root, 'native', 'entry.js')], outfile: path.join(out, 'native.js'),
    bundle: true, platform: 'browser', format: 'iife', target: 'es2020', minify: true,
    alias: { 'node:events': path.join(root, 'native', 'stubs', 'events.js'), 'node:net': path.join(root, 'native', 'stubs', 'net.js') },
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'warning',
  });
  if (play) {
    const leaks = playLeaks(out);
    if (leaks.length) throw new Error(`version Google Play : lien vers un APK ou vers GitHub resté dans ${leaks.join(', ')}`);
  }
  console.log(`www/ prêt (${play ? 'Google Play' : 'APK'}) :`, fs.readdirSync(out).join(', '));
}

module.exports = { prepare, playLeaks, APK_ONLY, PLAY_FORBIDDEN };
