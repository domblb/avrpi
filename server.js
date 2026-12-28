'use strict';
// Serveur local : HTTP + SSE autour du moteur (lib/engine.js). La logique des routes est dans le moteur,
// partagée avec l'application Android.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const os = require('node:os');
const { Avr } = require('./lib/avr');
const { discover, wol, identify, diagnose, wake, askEiscp, askIdentity, upnpMac, netProbe, CONTROL_PORTS } = require('./lib/discovery');
const { eiscpPortsFor, EISCP_PORT } = require('./lib/discovery-core');
const presets = require('./lib/presets');
const { createEngine } = require('./lib/engine');
const { createJsonFile } = require('./lib/json-file');
const { startFake } = require('./fake-avr');

const CONFIG = process.env.PIONEER_CONFIG || path.join(__dirname, 'config.json');
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json',
};

const warn = (text) => console.error(text);
const configStore = (file) => createJsonFile(file, { valid: (v) => !!v && typeof v === 'object' && !Array.isArray(v), empty: () => ({}), warn });

// Nom par lequel la page est demandée. Un site malveillant peut faire pointer son propre nom de domaine vers cet ordinateur :
// sa page a alors la même « origine » que le serveur et pilotait l'ampli, limite de volume comprise. Seuls passent une
// adresse IP, ce PC, un nom simple ou un nom de réseau domestique, et ceux de AVRPI_HOSTS (séparés par des virgules).
const HOME_NAME = /\.(local|lan|home|internal|localdomain|home\.arpa)$/;
const ALLOWED = String(process.env.AVRPI_HOSTS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
function hostName(header) { try { return new URL(`http://${header}`).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return null; } }
function knownHost(header) {
  if (!header) return true;   // pas un navigateur
  const name = hostName(header);
  if (!name) return false;
  return net.isIP(name) !== 0 || !name.includes('.') || HOME_NAME.test(name) || name === os.hostname().toLowerCase() || ALLOWED.includes(name);
}

async function nodeDemo(profile) {
  const fake = startFake({ tcpPort: 0, httpPort: 0, ssdp: false, demo: true, profile });
  await fake.ready;
  return { host: '127.0.0.1', port: fake.tcpPort(), proto: fake.eiscp ? 'eiscp' : null, close: () => fake.close() };
}

function createServer({ avr = new Avr(), discoverFn = null, identifyFn = null, diagnoseFn = null, wakeFn = null, idFn = askIdentity, upnpMacFn = upnpMac, netProbeFn = netProbe, wolFn = wol, presetsFile = presets.FILE, configFile = CONFIG } = {}) {
  // Fichier impossible à écrire, ou abîmé : les réglages valent quand même jusqu'à l'arrêt (voir lib/json-file.js), et le
  // problème est écrit une fois dans la console
  const config = configStore(configFile), presetList = presets.open(presetsFile, warn);
  // Ports eISCP annoncés par ECN à la dernière recherche (60129…) ou mémorisés pour cette adresse : testés aussi par
  // l'identification, le diagnostic et le réveil, comme dans l'APK (mobile/native/entry.js)
  let announced = new Map();
  const eiscpPorts = (h) => eiscpPortsFor(h, { announced, saved: config.get() });
  discoverFn ||= async (opts) => {
    const r = await discover(opts);
    announced = new Map((r?.found || []).filter((d) => d.source === 'ecn').map((d) => [d.host, d.port]));
    return r;
  };
  identifyFn ||= (h) => identify(h, CONTROL_PORTS, undefined, { eiscpPorts: eiscpPorts(h) });
  diagnoseFn ||= (h) => diagnose(h, CONTROL_PORTS, undefined, { eiscpPorts: eiscpPorts(h) });
  wakeFn ||= (h, p) => (p === EISCP_PORT || eiscpPorts(h).includes(p) ? askEiscp(h, p, 5000, { patience: 25000, every: 1000 }).then((r) => r.ok) : wake(h, p));
  const engine = createEngine({
    avr, discoverFn, identifyFn, diagnoseFn, wakeFn, idFn, upnpMacFn, netProbeFn, wolFn, startDemo: nodeDemo,
    store: {
      getConfig: config.get, saveConfig: config.save, loadPresets: presetList.get, savePresets: presetList.save,
    },
  });
  const clients = new Set();
  engine.subscribe((event, data) => {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  });

  // Trop gros (null) : le reste est lu sans être gardé, pour pouvoir répondre. La connexion était coupée sans explication
  // dès 100 Ko, ce qu'une sauvegarde de nombreux presets peut dépasser.
  const BODY_MAX = 2e6;
  const body = (req) => new Promise((resolve) => {
    let b = '', size = 0;
    req.on('data', (d) => { size += d.length; if (size > 10 * BODY_MAX) req.destroy(); else if (size <= BODY_MAX) b += d; else b = ''; });
    req.on('end', () => { if (size > BODY_MAX) return resolve(null); try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
  });

  // Requête venue d'une page d'un autre site ouverte sur le même ordinateur : refusée. L'interface servie ici a la même
  // origine que le serveur ; curl et les tests n'en envoient pas.
  const foreign = (req) => { const o = req.headers.origin; if (!o) return false; try { return new URL(o).host !== req.headers.host; } catch { return true; } };

  const refused = new Set();
  const unknownHost = (req) => {
    if (knownHost(req.headers.host)) return false;
    const name = String(hostName(req.headers.host)).slice(0, 100);
    if (!refused.has(name) && refused.size < 20) { refused.add(name); console.error(`AVRpi: refused a request for host ${name}. If this name is yours, start the server with AVRPI_HOSTS=${name}`); }
    return true;
  };

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end('Bad request'); }
    try {
      if ((url.pathname.startsWith('/api/') || url.pathname === '/events') && (foreign(req) || unknownHost(req))) {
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
        const b = req.method === 'GET' ? {} : await body(req);
        const r = b === null ? { status: 413, body: { error: 'Request too large' } } : await engine.handle(req.method, url.pathname, b);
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
  return { server, avr, config };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const { server, avr, config } = createServer();
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`AVRpi : http://localhost:${port}`);
    const c = config.get();
    if (c.host) avr.connect(c.host, c.port, c.proto);
  });
}

module.exports = { createServer };
