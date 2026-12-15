'use strict';
// Version Google Play : même code, mais rien n'y mène à un APK ni n'interroge GitHub pour une mise à jour (une appli
// distribuée par Google Play ne se met à jour que par Google Play). Le module public/update-apk.js porte tout cela ;
// mobile/build-web.js --play ne l'embarque pas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Diag = require('../public/journal');
const Apk = require('../public/update-apk');
const { prepare, playLeaks, APK_ONLY } = require('../mobile/build-web.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'avrpi-www-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('version Google Play : le module des mises à jour hors boutique n\'est pas livré, et rien ne mène à un APK', (t) => {
  const out = prepare({ out: path.join(tmp(t), 'www'), play: true });
  const files = fs.readdirSync(out);
  for (const f of APK_ONLY) assert.ok(!files.includes(f), f);
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /update-apk/);
  assert.match(html, /<script src="journal\.js"><\/script>\s*<script src="zones\.js">/, 'la page reste bien formée');
  assert.deepEqual(playLeaks(out), []);
  assert.ok(files.includes('diag.js') && files.includes('journal.js') && files.length > 20);
});

test('version APK (GitHub) : le module est livré et chargé avant la carte « À propos »', (t) => {
  const out = prepare({ out: path.join(tmp(t), 'www'), play: false });
  assert.ok(fs.readdirSync(out).includes('update-apk.js'));
  const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.ok(html.indexOf('update-apk.js') > 0 && html.indexOf('update-apk.js') < html.indexOf('diag.js'));
  assert.deepEqual(playLeaks(out), ['update-apk.js'], 'tout ce qui touche à l\'APK tient dans ce seul fichier');
});

test('version Google Play : une mise à jour n\'est proposée que vers la fiche de la boutique', () => {
  const at = { current: '1.5.4', repo: 'domblb/avrpi', native: true };   // pas de module « apk »
  const store = 'https://play.google.com/store/apps/details?id=fr.pioneerremote.app';
  assert.deepEqual(Diag.updateOffer({ version: '1.5.5', url: store }, at), { version: '1.5.5', label: 'Mettre à jour', url: store });
  assert.equal(Diag.updateOffer({ version: '1.5.5' }, at), null, 'sans lien de boutique : rien, surtout pas l\'APK');
  assert.equal(Diag.updateOffer({ version: '1.5.5', url: 'https://github.com/domblb/avrpi/releases/tag/v1.5.5' }, at), null, 'le dépôt du projet ne vaut pas pour cette version');
  assert.equal(Diag.updateOffer({ version: '1.5.5', url: 'https://evil.example/app' }, at), null);
  // Version APK : comportement inchangé
  assert.equal(Diag.updateOffer({ version: '1.5.5' }, { ...at, apk: Apk }).url, 'https://github.com/domblb/avrpi/releases/download/v1.5.5/AVRpi-1.5.5.apk');
  assert.equal(Diag.trustedLink(store, 'store'), store);
  assert.equal(Diag.trustedLink('https://github.com/domblb/avrpi', 'store', 'domblb/avrpi'), null);
});

test('écran : sans le module, ni recherche de mise à jour, ni appel à GitHub, ni bandeau « devenir testeur » ; plateforme « play »', () => {
  const diag = read('diag.js'), boot = read('boot.js');
  assert.match(diag, /const APK = typeof ApkUpdate !== 'undefined' \? ApkUpdate : null;/);
  assert.match(diag, /const PLATFORM = \(\) => \(!NATIVE\(\) \? 'web' : APK \? 'android' : 'play'\);/);
  assert.match(diag, /APK \? h\('button', \{ class: 'btn', type: 'button', text: 'Rechercher une mise à jour'/);
  assert.match(diag, /const latestFromGithub = \(\) => \{ if \(APK\) APK\.fetchLatest\(/);
  assert.match(diag, /playTest: !!playTestUrl && !!NATIVE\(\) && !!APK && /);
  assert.match(diag, /openExternal\(APK \? `\$\{repoUrl\}\/releases` : repoUrl\)/);
  for (const [f, s] of [['diag.js', diag], ['boot.js', boot]]) {
    assert.doesNotMatch(s, /'android' : 'web'/, `${f} : la plateforme passe par PLATFORM()`);
    assert.doesNotMatch(s, /api\.github\.com|\.apk\b|releases\/download/, f);
  }
  assert.match(boot, /&p=\$\{PLATFORM\(\)\}/);
});

test('module des mises à jour hors boutique : APK joint sur Android, page de la version sinon', () => {
  const rel = { tag_name: 'v1.6.0', html_url: 'https://github.com/domblb/avrpi/releases/tag/v1.6.0', assets: [{ name: 'AVRpi-1.6.0.apk', browser_download_url: 'https://github.com/domblb/avrpi/releases/download/v1.6.0/AVRpi-1.6.0.apk' }] };
  assert.deepEqual(Apk.fromRelease(rel, { native: true }), { label: "Télécharger l'APK", url: rel.assets[0].browser_download_url });
  assert.deepEqual(Apk.fromRelease(rel, { native: false }), { label: 'Voir la version', url: rel.html_url });
  assert.deepEqual(Apk.fromRelease({ ...rel, assets: [] }, { native: true }), { label: 'Voir la version', url: rel.html_url });
  assert.deepEqual(Apk.offer('1.6.0', { native: false, repo: 'domblb/avrpi' }), { label: 'Voir la version', url: 'https://github.com/domblb/avrpi/releases/tag/v1.6.0' });
});

test('fiche Google Play : titre, description courte et description dans les limites de la boutique', () => {
  const text = (f) => fs.readFileSync(path.join(__dirname, '..', 'mobile', 'play', f), 'utf8').trim();
  for (const [f, max] of [['title.txt', 30], ['short-description.txt', 80], ['full-description.txt', 4000]]) {
    const n = [...text(f)].length;
    assert.ok(n > 0 && n <= max, `${f} : ${n} caractères pour ${max}`);
  }
  assert.match(text('full-description.txt'), /unofficial app\. It is not affiliated with, endorsed by or sponsored by Pioneer or Onkyo/);
  for (const f of ['title.txt', 'short-description.txt', 'full-description.txt']) assert.doesNotMatch(text(f), /\bAPK\b|releases\/download/, `${f} : la fiche de la boutique ne parle pas de l'APK`);
});
