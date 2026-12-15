'use strict';
// Version web (server.js) : défauts relevés à la relecture du dépôt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createServer } = require('../server');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await wait(30); } throw new Error('délai dépassé'); }
async function withServer(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'avrpi-server-'));
  const { server, avr } = createServer({ presetsFile: path.join(dir, files.presets), configFile: path.join(dir, files.config) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const call = (p, b, method = 'POST') => fetch(`http://127.0.0.1:${port}${p}`, { method, body: method === 'GET' ? undefined : JSON.stringify(b || {}) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  // Chemin envoyé tel quel (fetch le normaliserait avant l'envoi)
  const raw = (p) => new Promise((resolve, reject) => {
    const rq = http.get({ host: '127.0.0.1', port, path: p }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
    rq.setTimeout(3000, () => { rq.destroy(); reject(new Error('pas de réponse en 3 s')); });
  });
  try { await fn({ call, raw, avr, dir }); }
  finally { avr.disconnect(); server.close(); server.closeAllConnections?.(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('serveur web : une adresse qui désigne un dossier répond 404, le serveur reste debout', () => withServer({ presets: 'p.json', config: 'c.json' }, async ({ raw }) => {
  // « /.// » désignait le dossier des pages lui-même : sa lecture échouait après coup, sans rien pour rattraper l'erreur,
  // et tout le serveur s'arrêtait. N'importe quelle page ouverte sur le même ordinateur pouvait le provoquer.
  const errors = [];
  const onError = (e) => errors.push(e.code || e.message);
  process.on('uncaughtException', onError);
  try {
    assert.equal(await raw('/.//'), 404);
    await wait(100);
    assert.deepEqual(errors, [], 'aucune erreur non rattrapée');
    assert.equal(await raw('/version.js'), 200, 'le serveur répond toujours');
  } finally { process.off('uncaughtException', onError); }
}));

test('serveur web : configuration et presets impossibles à écrire, ils valent quand même jusqu\'à l\'arrêt, et c\'est dit', () => withServer({ presets: 'absent/p.json', config: 'absent/c.json' }, async ({ call, avr }) => {
  // Le dossier n'existe pas : rien ne peut être écrit. La configuration étant relue du fichier à chaque usage, une limite
  // de volume était acceptée (« 200 ») puis ne s'appliquait jamais.
  const said = [], error = console.error;
  console.error = (...a) => said.push(a.join(' '));
  try {
    await call('/api/config', { commandDelay: 30 });
    await call('/api/demo', { on: true, profile: 'fy11' });
    await until(() => avr.status === 'connected' && avr.state.volume != null);
    assert.equal((await call('/api/config', { maxVolume: 121 })).status, 200);
    assert.equal((await call('/api/cmd', { name: 'volumeSet', arg: 131 })).status, 400, 'la limite s\'applique');
    assert.equal((await call('/api/presets', { name: 'Soir', data: { volume: 101 } })).status, 200);
    assert.deepEqual((await call('/api/presets', null, 'GET')).body.map((p) => p.name), ['Soir']);
    assert.equal(said.length, 2, 'une ligne par fichier, pas une par écriture');
    assert.ok(said.every((l) => /c\.json|p\.json/.test(l)));
  } finally { console.error = error; }
}));
