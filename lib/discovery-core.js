'use strict';
// Découverte réseau portable : balayage TCP et vérification "?P". Les sockets, les sous-réseaux locaux et le SSDP sont injectés
// (Node : net / dgram / os ; APK Android : plugin natif).
// Les VSX de cette génération répondent sur telnet (23) ; d'autres modèles sur 8102.
const CONTROL_PORTS = [23, 8102];
const EISCP_PORT = 60128;

const tag = (xml, name) => (new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml) || [])[1] || '';
const isPioneer = (xml) => /pioneer|onkyo/i.test(tag(xml, 'manufacturer')) || /^VSX-/i.test(tag(xml, 'modelName'));
// Fiche trouvée par SSDP à partir du XML de description UPnP (null si ce n'est pas un Pioneer).
const deviceFromXml = (host, xml) => (xml && isPioneer(xml)
  ? { host, port: null, source: 'ssdp', name: tag(xml, 'friendlyName') || tag(xml, 'modelName'), model: tag(xml, 'modelName') }
  : null);

// createSocket(host, port) -> socket de même interface que net.Socket
function createProbes(createSocket) {
  function probePort(host, port, timeout = 600) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      const done = (ok) => { s.destroy(); resolve(ok); };
      s.setTimeout(timeout);
      s.on('connect', () => done(true));
      s.on('timeout', () => done(false));
      s.on('error', () => done(false));
    });
  }

  // Vérifie qu'un récepteur Pioneer répond bien : "?P" doit renvoyer "PWR0" (allumé), "PWR1" ou "PWR2" (en veille :
  // les VSX-527/827 et 529 répondent "PWR2", relevé sur du matériel par leurs propriétaires).
  function askPower(host, port, timeout = 1500) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      let buf = '';
      const done = (ok) => { clearTimeout(t); s.destroy(); resolve(ok); };
      const t = setTimeout(() => done(false), timeout);
      s.setEncoding('latin1');
      s.on('connect', () => setTimeout(() => s.write('?P\r'), 150));
      s.on('data', (d) => { buf += d; if (/PWR[012]/.test(buf)) done(true); });
      s.on('error', () => done(false));
    });
  }

  // Trouve le port de contrôle d'un hôte (null si aucun ne répond comme un Pioneer).
  // Les Pioneer d'après 2016 environ (conception Onkyo) parlent eISCP sur le port 60128 : signalés comme tels.
  async function identify(host, ports = CONTROL_PORTS, timeout = 1500) {
    for (const port of ports) {
      if (await askPower(host, port, timeout)) return { host, port, source: 'verified', name: host };
    }
    if (await probePort(host, EISCP_PORT, 800)) return { host, port: EISCP_PORT, eiscp: true, name: host };
    return null;
  }

  // État d'un port : 'open', 'refused' (un appareil répond mais le port est fermé) ou 'none' (aucune réponse).
  function portState(host, port, timeout = 1200) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      const done = (r) => { s.destroy(); resolve(r); };
      s.setTimeout(timeout);
      s.on('connect', () => done('open'));
      s.on('timeout', () => done('none'));
      s.on('error', (e) => done(/refused/i.test(`${e?.code || ''} ${e?.message || ''}`) ? 'refused' : 'none'));
    });
  }

  // Pourquoi un récepteur ne se connecte pas : teste chaque port de contrôle (ouvert ? répond à "?P" ?) et conclut.
  //   ok          : un port répond comme un Pioneer            eiscp : port 60128 ouvert (Pioneer récent)
  //   mute        : port ouvert mais aucune réponse (autre client connecté, carte réseau figée)
  //   refused     : un appareil répond à cette adresse, ports de contrôle fermés
  //   unreachable : rien ne répond à cette adresse
  async function diagnose(host, ports = CONTROL_PORTS, timeout = 1500) {
    const out = [];
    for (const port of ports) {
      const state = await portState(host, port);
      out.push({ port, state, answers: state === 'open' ? await askPower(host, port, timeout) : false });
    }
    out.push({ port: EISCP_PORT, state: await portState(host, EISCP_PORT), answers: false });
    const ok = out.find((p) => p.answers), eiscp = out[out.length - 1].state === 'open';
    const verdict = ok ? 'ok' : eiscp ? 'eiscp' : out.some((p) => p.state === 'open') ? 'mute' : out.some((p) => p.state === 'refused') ? 'refused' : 'unreachable';
    return { host, verdict, port: ok ? ok.port : eiscp ? EISCP_PORT : null, ports: out };
  }

  // Lecture d'une page HTTP par socket brut (l'APK n'a pas d'autre accès au réseau local) : { code, server, body } ou null.
  function httpGet(host, path, { port = 80, timeout = 2500, max = 1500 } = {}) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      let buf = '', over = false;
      const done = () => {
        if (over) return;
        over = true; clearTimeout(t); s.destroy();
        const m = /^HTTP\/\d\.\d (\d{3})/.exec(buf);
        if (!m) return resolve(null);
        const cut = buf.indexOf('\r\n\r\n');
        const server = (/^server:\s*(.+)$/im.exec(cut < 0 ? buf : buf.slice(0, cut)) || [])[1] || null;
        resolve({ code: +m[1], server: server && server.trim().slice(0, 80), body: cut < 0 ? '' : buf.slice(cut + 4, cut + 4 + max) });
      };
      const t = setTimeout(done, timeout);
      s.setEncoding('latin1');
      s.on('connect', () => s.write(`GET ${path} HTTP/1.0\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
      s.on('data', (d) => { buf += d; if (buf.length > max + 4096) done(); });
      s.on('close', done);
      s.on('error', done);
    });
  }

  // Ce que l'ampli expose en dehors de son port de contrôle, pour le rapport de diagnostic (lecture seule) : ports annexes
  // et page d'état que les Pioneer de 2011 à 2015 servent souvent en HTTP (/StatusHandler.asp : zones, mode d'écoute,
  // noms d'entrées), utile quand le port de contrôle ne dit presque rien. Les ports de contrôle ne sont pas touchés :
  // une seconde connexion peut faire tomber la session en cours.
  async function netProbe(host) {
    const ports = {};
    for (const p of [80, 8080, EISCP_PORT]) ports[p] = await portState(host, p);
    if (ports[80] !== 'open') return { ports, http: null };
    const home = await httpGet(host, '/', { max: 4000 });
    return {
      ports,
      http: {
        status: await httpGet(host, '/StatusHandler.asp'),
        home: home && { code: home.code, server: home.server, title: ((/<title[^>]*>([^<]*)/i.exec(home.body) || [])[1] || '').trim().slice(0, 80) || null },
      },
    };
  }

  // Balayage des /24 locaux : TCP ouvert sur un port de contrôle, puis vérification par "?P".
  async function scan({ ports = CONTROL_PORTS, prefixes, timeout = 600, concurrency = 128, onProgress = () => {} } = {}) {
    const hosts = prefixes.flatMap((p) => Array.from({ length: 254 }, (_, i) => `${p}.${i + 1}`));
    const found = [];
    let idx = 0, done = 0;
    const worker = async () => {
      while (idx < hosts.length) {
        const h = hosts[idx++];
        const open = (await Promise.all([...ports, EISCP_PORT].map((p) => probePort(h, p, timeout)))).some(Boolean);
        if (open) {
          const dev = await identify(h, ports);
          if (dev) { found.push(dev); onProgress({ phase: 'found', device: dev, message: `Trouvé : ${dev.host}:${dev.port}` }); }
        }
        done++;
        if (done % 16 === 0 || done === hosts.length) {
          onProgress({ phase: 'scan', done, total: hosts.length, subnet: h.split('.').slice(0, 3).join('.') + '.x',
            message: `Balayage ${h.split('.').slice(0, 3).join('.')}.x — ${done}/${hosts.length} adresses` });
        }
      }
    };
    onProgress({ phase: 'scan', done: 0, total: hosts.length, message: `Balayage de ${prefixes.length} réseau(x) : ${prefixes.map((p) => p + '.x').join(', ')}` });
    await Promise.all(Array.from({ length: concurrency }, worker));
    return found;
  }

  return { probePort, askPower, identify, scan, portState, diagnose, httpGet, netProbe };
}

// Les réseaux privés usuels d'abord, le lien-local (169.254) en dernier.
function rankPrefixes(list) {
  const rank = (p) => (p.startsWith('169.254.') ? 2 : p.startsWith('192.168.') ? 0 : 1);
  return [...new Set(list)].sort((a, b) => rank(a) - rank(b));
}

module.exports = { CONTROL_PORTS, tag, isPioneer, deviceFromXml, createProbes, rankPrefixes };
