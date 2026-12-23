'use strict';
// Serveur local : HTTP + SSE autour du moteur (lib/engine.js). La logique des routes est dans le moteur,
// partagée avec l'application Android.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Avr } = require('./lib/avr');
const { discover, identify, diagnose, wake, askEiscp, askIdentity, upnpMac, netProbe, CONTROL_PORTS } = require('./lib/discovery');
const { eiscpPortsFor, EISCP_PORT } = require('./lib/discovery-core');
const presets = require('./lib/presets');
const { createEngine } = require('./lib/engine');
const { startFake } = require('./fake-avr');

const CONFIG = process.env.PIONEER_CONFIG || path.join(__dirname, 'config.json');
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json',
};

function loadConfig(file = CONFIG) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } }
// Retourne false si le fichier ne peut pas être écrit (dossier en lecture seule, disque plein)
function saveConfig(c, file = CONFIG) { try { fs.writeFileSync(file, JSON.stringify(c, null, 2)); return true; } catch { return false; } }

async function nodeDemo(profile) {
  const fake = startFake({ tcpPort: 0, httpPort: 0, ssdp: false, demo: true, profile });
  await fake.ready;
  return { host: '127.0.0.1', port: fake.tcpPort(), proto: fake.eiscp ? 'eiscp' : null, close: () => fake.close() };
}

function createServer({ avr = new Avr(), discoverFn = null, identifyFn = null, diagnoseFn = null, wakeFn = null, idFn = askIdentity, upnpMacFn = upnpMac, netProbeFn = netProbe, presetsFile = presets.FILE, configFile = CONFIG } = {}) {
  // Fichier impossible à écrire : le réglage était accepté puis oublié aussitôt, la configuration étant relue du fichier à
  // chaque usage (une limite de volume ne s'appliquait donc jamais). Il est alors gardé en mémoire jusqu'à l'arrêt du
  // serveur, et le problème est écrit une fois par fichier dans la console.
  const kept = {}, warned = new Set();
  const keep = (key, file, value, saved) => {
    if (saved) { delete kept[key]; return; }
    kept[key] = value;
    if (warned.has(file)) return;
    warned.add(file);
    console.error(`AVRpi: cannot write ${file}. Settings are kept until the server stops, then lost.`);
  };
  // Ports eISCP annoncés par ECN à la dernière recherche (60129…) ou mémorisés pour cette adresse : testés aussi par
  // l'identification, le diagnostic et le réveil, comme dans l'APK (mobile/native/entry.js)
  let announced = new Map();
  const eiscpPorts = (h) => eiscpPortsFor(h, { announced, saved: kept.config || loadConfig(configFile) });
  discoverFn ||= async (opts) => {
    const r = await discover(opts);
    announced = new Map((r?.found || []).filter((d) => d.source === 'ecn').map((d) => [d.host, d.port]));
    return r;
  };
  identifyFn ||= (h) => identify(h, CONTROL_PORTS, undefined, { eiscpPorts: eiscpPorts(h) });
  diagnoseFn ||= (h) => diagnose(h, CONTROL_PORTS, undefined, { eiscpPorts: eiscpPorts(h) });
  wakeFn ||= (h, p) => (p === EISCP_PORT || eiscpPorts(h).includes(p) ? askEiscp(h, p, 5000, { patience: 25000, every: 1000 }).then((r) => r.ok) : wake(h, p));
  const engine = createEngine({
    avr, discoverFn, identifyFn, diagnoseFn, wakeFn, idFn, upnpMacFn, netProbeFn, startDemo: nodeDemo,
    store: {
      getConfig: () => kept.config || loadConfig(configFile), saveConfig: (c) => keep('config', configFile, c, saveConfig(c, configFile)),
      loadPresets: () => kept.presets || presets.load(presetsFile), savePresets: (l) => keep('presets', presetsFile, l, presets.save(l, presetsFile)),
    },
  });
  const clients = new Set();
  engine.subscribe((event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  });

  const body = (req) => new Promise((resolve) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 100000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });

  // Requête venue d'une page d'un autre site ouverte sur le même ordinateur : refusée. L'interface servie ici a la même
  // origine que le serveur ; curl et les tests n'en envoient pas.
  const foreign = (req) => { const o = req.headers.origin; if (!o) return false; try { return new URL(o).host !== req.headers.host; } catch { return true; } };

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end('Bad request'); }
    try {
      if ((url.pathname.startsWith('/api/') || url.pathname === '/events') && foreign(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Origine refusée' }));
      }
      if (req.method === 'GET' && url.pathname === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`event: init\ndata: ${JSON.stringify(engine.snapshot())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const r = await engine.handle(req.method, url.pathname, req.method === 'GET' ? {} : await body(req));
        res.writeHead(r.status, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(r.body));
      }
      if (req.method === 'GET') {
        const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const file = path.join(PUBLIC, rel);
        // Un fichier, pas un dossier : « /.// » désignait le dossier des pages, dont la lecture échouait après coup et
        // arrêtait tout le serveur
        const isFile = file.startsWith(PUBLIC + path.sep) && fs.statSync(file, { throwIfNoEntry: false })?.isFile();
        if (!isFile) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        return fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
      }
      res.writeHead(404); res.end();
    } catch (e) {
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: e.message })); }
    }
  });
  server.on('close', () => { engine.stopDemo(); });
  return { server, avr };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server, avr } = createServer();
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`AVRpi : http://localhost:${port}`);
    const c = loadConfig();
    if (c.host) avr.connect(c.host, c.port, c.proto);
  });
}

module.exports = { createServer };
