'use strict';
// Fichier de réglages JSON (serveur Node), gardé en mémoire et écrit d'un seul coup.
// - Écriture dans un fichier provisoire puis renommage : une coupure de courant ne laisse plus un fichier à moitié écrit.
//   Avant, un tel fichier se lisait « vide » : la limite de volume revenait sans bruit à sa valeur par défaut, plus haute.
// - Relu seulement s'il a changé sur le disque (modifié à la main) : il l'était plus de 1 500 fois par connexion.
// - Devenu illisible : la dernière version lue reste valable, et une copie « .bad » est gardée avant toute réécriture.
const fs = require('node:fs');

function writeJson(file, value) {
  const text = JSON.stringify(value, null, 2);
  let target = file;
  try { target = fs.realpathSync(file); } catch { /* pas encore créé */ }
  const tmp = `${target}.${process.pid}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, target);
    return true;
  } catch { try { fs.unlinkSync(tmp); } catch { /* jamais créé */ } }
  // Renommage impossible (fichier tenu ouvert par un antivirus sous Windows, dossier protégé) : écriture directe
  try { fs.writeFileSync(target, text); return true; } catch { return false; }   // lecture seule, disque plein
}

// valid(v) : ce que doit contenir le fichier ; empty() : valeur sans fichier ; warn(message) : une fois par cause
function createJsonFile(file, { valid, empty, warn = () => {} }) {
  let value, seen = null, unsaved = false, bad = false;
  const said = new Set();
  const say = (key, text) => { if (!said.has(key)) { said.add(key); warn(text); } };
  const stamp = () => { const s = fs.statSync(file, { throwIfNoEntry: false }); return s ? `${s.mtimeMs}.${s.size}.${s.ino}` : null; };
  function get() {
    // Fichier impossible à écrire : la valeur ne vit qu'en mémoire, jusqu'à l'arrêt du serveur
    if (unsaved) return value;
    let now = null;
    try { now = stamp(); } catch { /* illisible : traité comme absent */ }
    if (value !== undefined && now === seen) return value;
    seen = now;
    if (now === null) { value = empty(); return value; }
    try {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!valid(v)) throw new Error('unexpected content');
      value = v; bad = false;
    } catch {
      bad = true;
      say('bad', `AVRpi: cannot read ${file} (damaged). ${value === undefined ? 'Default settings are used: check your volume limit.' : 'The last good settings stay in use.'} A copy is kept as ${file}.bad before it is written again.`);
      if (value === undefined) value = empty();
    }
    return value;
  }
  function save(v) {
    get();   // état du fichier à jour : un fichier abîmé est copié avant d'être remplacé
    if (bad) { try { fs.copyFileSync(file, `${file}.bad`); } catch { /* copie impossible */ } bad = false; }
    value = v;
    unsaved = !writeJson(file, v);
    if (unsaved) say('write', `AVRpi: cannot write ${file}. Settings are kept until the server stops, then lost.`);
    else { try { seen = stamp(); } catch { seen = null; } }
    return !unsaved;
  }
  return { get, save };
}

module.exports = { createJsonFile, writeJson };
