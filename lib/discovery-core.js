'use strict';
// Découverte réseau portable : balayage TCP et vérification "?P". Les sockets, les sous-réseaux locaux et le SSDP sont injectés
// (Node : net / dgram / os ; APK Android : plugin natif).
// Les VSX de cette génération répondent sur telnet (23) ; d'autres modèles sur 8102.
const CONTROL_PORTS = [23, 8102];
const { EISCP_PORT, frame, createDeframer, unescapeXml } = require('./eiscp');

const tag = (xml, name) => unescapeXml((new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml) || [])[1] || '');
// Integra : même conception et même protocole qu'Onkyo
const isPioneer = (xml) => /pioneer|onkyo|integra/i.test(tag(xml, 'manufacturer')) || /^VSX-/i.test(tag(xml, 'modelName'));
// Fiche trouvée par SSDP à partir du XML de description UPnP (null si ce n'est pas un Pioneer).
const deviceFromXml = (host, xml) => (xml && isPioneer(xml)
  ? withId({ host, port: null, source: 'ssdp', name: tag(xml, 'friendlyName') || tag(xml, 'modelName'), brand: tag(xml, 'manufacturer'), model: tag(xml, 'modelName') }, macFromXml(xml))
  : null);
// MAC dite par la page de description UPnP : Pioneer et Onkyo y mettent un identifiant fait d'un préfixe fixe suivi de la
// MAC ; ou une balise macAddress.
function macFromXml(xml) {
  const udn = /<UDN>\s*uuid:5F9EC1B3-ED59-79BB-4530-([0-9A-F]{12})\s*<\/UDN>/i.exec(xml);
  if (udn && !/^(?:0{12}|F{12})$/i.test(udn[1])) return udn[1].toUpperCase();   // VSX-921 : des zéros à la place de la MAC
  const t = /<macAddress>\s*([0-9A-F]{2}(?:[:-]?[0-9A-F]{2}){5})\s*<\/macAddress>/i.exec(xml);
  return t ? t[1].replace(/[^0-9a-f]/gi, '').toUpperCase() : null;
}
// MAC d'une fiche trouvée : propriété non énumérable (ecnId), que JSON.stringify (API, flux d'événements, journal) ne voit pas
function withId(dev, id) {
  const mac = String(id || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  if (mac.length === 12 && !/^(?:0{12}|F{12})$/.test(mac)) Object.defineProperty(dev, 'ecnId', { value: mac, enumerable: false });
  return dev;
}
// « Wake-on-LAN » : six octets FF puis seize fois la MAC, en diffusion UDP. null si la MAC n'est pas valable.
function magicPacket(mac) {
  const hex = String(mac || '').replace(/[^0-9a-f]/gi, '').toUpperCase();
  if (hex.length !== 12 || /^(?:0{12}|F{12})$/.test(hex)) return null;
  const id = hex.match(/../g).map((x) => parseInt(x, 16));
  return Uint8Array.from([...Array(6).fill(0xff), ...Array.from({ length: 16 }, () => id).flat()]);
}

// Découverte eISCP (Onkyo, Integra, Pioneer récents) : diffusion UDP sur le port 60128 des questions « ECNQSTN » (trame
// eISCP, destinataires « x » et « p »), comme l'appli de référence onpc. Réponse « !1ECN<modèle>/<port>/<région>/<id> ».
// La diffusion revient aussi à l'émetteur : un écho qui finit encore par QSTN est ignoré. L'identifiant (souvent la MAC)
// n'est pas sérialisé : une MAC de 12 chiffres hexadécimaux reste seulement en propriété non énumérable (ecnId), pour
// reconnaître l'ampli après un changement d'adresse ; JSON.stringify (API, flux d'événements, journal) ne la voit pas.
const ECN_QUERIES = ['x', 'p'].map((d) => frame(`!${d}ECNQSTN\r`));
const EISCP_PWR = frame('!1PWRQSTN\r');
function parseEcn(host, text) {
  const m = /!.ECN([^\x1a\r\n]*)/.exec(String(text || ''));
  if (!m || /QSTN$/.test(m[1])) return null;
  const [model, port, region, id] = m[1].split('/');
  const name = String(model || '').replace(/[^\w .+-]/g, '').trim().slice(0, 30);
  if (!name) return null;
  const dev = { host, port: /^\d{1,5}$/.test(port || '') && +port > 0 && +port < 65536 ? +port : EISCP_PORT, eiscp: true, source: 'ecn', name, model: name, region: String(region || '').replace(/[^\w]/g, '').slice(0, 4) || null };
  return withId(dev, id);
}
// Récepteur eISCP (annonce ECN, port vérifié, ou port 60128) : protocole à utiliser
const isEiscp = (d) => !!d && (d.eiscp === true || d.proto === 'eiscp' || d.port === EISCP_PORT);
const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65536;
// Ports eISCP non standard (60129…) à tester pour un hôte, en plus du 60128 : celui de sa dernière annonce ECN
// (announced : Map hôte → port) et celui mémorisé en eISCP pour ce même hôte (saved : configuration). Ce sont les deux
// sources dont le moteur déduit le protocole eISCP d'un port trouvé par l'identification ou le diagnostic.
function eiscpPortsFor(host, { announced = null, saved = null } = {}) {
  const out = [];
  if (announced?.has?.(host)) out.push(announced.get(host));
  if (saved && saved.host === host && saved.proto === 'eiscp') out.push(Number(saved.port));
  return [...new Set(out)].filter((p) => validPort(p) && p !== EISCP_PORT);
}
const extraEiscp = (list, ports) => [...new Set(Array.isArray(list) ? list : [])].filter((p) => validPort(p) && p !== EISCP_PORT && !ports.includes(p));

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
  // Un récepteur qui sort de veille peut rester muet plusieurs secondes après avoir accepté la connexion (relevé sur un
  // VSX-921) : une fois le port ouvert, la question est reposée et l'attente va jusqu'à trois fois le délai.
  // askPowerInfo : { ok, heard } ; heard dit si l'appareil a envoyé quoi que ce soit (un récepteur endormi se tait, un
  // autre appareil sur ce port répond en général autre chose).
  const askPower = (host, port, timeout) => askPowerInfo(host, port, timeout).then((r) => r.ok);
  function askPowerInfo(host, port, timeout = 1500, { patience = timeout * 3, every = Math.max(30, Math.round(timeout / 3)) } = {}) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      let buf = '', over = false, t = null, again = null;
      let opened = false;
      const done = (ok) => { if (over) return; over = true; clearTimeout(t); clearInterval(again); s.destroy(); resolve({ ok, heard: buf.length > 0, opened }); };
      t = setTimeout(() => done(false), timeout);
      s.setEncoding('latin1');
      s.on('connect', () => {
        if (over) return;
        opened = true;
        clearTimeout(t); t = setTimeout(() => done(false), patience);
        const ask = () => { if (!over) s.write('?P\r'); };
        setTimeout(() => { ask(); if (!over) again = setInterval(ask, every); }, Math.min(150, timeout / 3));
      });
      s.on('data', (d) => { buf += d; if (/PWR[012]/.test(buf)) done(true); });
      s.on('error', () => done(false));
      s.on('close', () => done(false));
    });
  }

  // Récepteur en veille qui accepte la connexion puis se tait de longues secondes (18 s relevées sur un SC-LX58, à
  // chaque nouvelle connexion) : une seule connexion, tenue ouverte, la question reposée jusqu'à sa réponse.
  const wake = (host, port, { connectMs = 5000, patience = 25000, every = 700 } = {}) => askPowerInfo(host, port, connectMs, { patience, every }).then((r) => r.ok);

  // Port eISCP : « PWRQSTN » en trame eISCP ; ok seulement si une trame eISCP réelle revient (un port 60128 ouvert ne
  // prouve rien). Même forme de réponse que askPowerInfo : { ok, heard, opened }. patience : attente une fois le port
  // ouvert ; allongée, c'est le réveil d'un récepteur en veille (une seule connexion, la question reposée).
  function askEiscp(host, port = EISCP_PORT, timeout = 1500, { patience = timeout, every = Math.max(100, Math.round(timeout / 3)) } = {}) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      const deframe = createDeframer();
      let heard = false, over = false, opened = false, again = null, t = null;
      const done = (ok) => { if (over) return; over = true; clearTimeout(t); clearInterval(again); s.destroy(); resolve({ ok, heard, opened }); };
      t = setTimeout(() => done(false), timeout);
      s.setEncoding('latin1');
      s.on('connect', () => {
        if (over) return;
        opened = true;
        clearTimeout(t); t = setTimeout(() => done(false), patience);
        const ask = () => { if (!over) s.write(EISCP_PWR); };
        again = setInterval(ask, every); ask();
      });
      s.on('data', (d) => {
        if (d.length) heard = true;
        if (deframe(d).some((body) => /^PWR(00|01|N\/A)$/.test(body) || /^NRI.*<device\b/s.test(body))) done(true);
      });
      s.on('error', () => done(false));
      s.on('close', () => done(false));
    });
  }

  // Trouve le port de contrôle d'un hôte (null si aucun ne répond comme un Pioneer).
  // Les Pioneer d'après 2016 environ (conception Onkyo) parlent eISCP sur le port 60128 : signalés comme tels, mais
  // seulement après une trame eISCP réelle (source 'verified') ; ouvert et muet, ce n'est qu'un candidat ('silent').
  // inspect : comme identify, mais garde aussi un port de contrôle ouvert et totalement muet (source 'silent') : un
  // récepteur en veille peut rester muet de longues secondes (18 s relevées sur un SC-LX58). Le balayage le propose ;
  // la connexion par adresse, elle, a son propre chemin (diagnostic puis attente du réveil).
  // eiscp : true (port 60128 déjà vu ouvert), false (déjà vu fermé : pas de nouvelle connexion), null (à tester).
  // eiscpPorts : ports eISCP annoncés ailleurs qu'au 60128 (ECN, voir eiscpPortsFor), vérifiés de la même façon.
  async function inspect(host, ports = CONTROL_PORTS, timeout = 1500, { eiscp = null, eiscpPorts = [] } = {}) {
    let quiet = null;
    for (const port of ports) {
      const a = await askPowerInfo(host, port, timeout);
      if (a.ok) return { host, port, source: 'verified', name: host };
      if (a.opened && !a.heard && !quiet) quiet = { host, port, source: 'silent', name: host };
    }
    const list = [...(eiscp === false || (eiscp == null && !(await probePort(host, EISCP_PORT, 800))) ? [] : [EISCP_PORT]), ...extraEiscp(eiscpPorts, ports)];
    for (const port of list) {
      const e = await askEiscp(host, port, timeout);
      if (e.ok) return { host, port, eiscp: true, source: 'verified', name: host };
      if (!quiet && e.opened && !e.heard) quiet = { host, port, eiscp: true, source: 'silent', name: host };
    }
    return quiet;
  }
  const identify = (host, ports = CONTROL_PORTS, timeout = 1500, opts = {}) => inspect(host, ports, timeout, opts).then((d) => (d?.source === 'silent' ? null : d));

  // Adresse MAC annoncée par le récepteur (« SVB… »), en hexadécimal majuscule ; null sans réponse. Sert à reconnaître
  // le même ampli quand sa box lui a donné une autre adresse IP.
  function askMac(host, port, timeout = 4000) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      let buf = '', over = false, again = null;
      const done = (v) => { if (over) return; over = true; clearTimeout(t); clearInterval(again); s.destroy(); resolve(v); };
      const t = setTimeout(() => done(null), timeout);
      s.setEncoding('latin1');
      s.on('connect', () => {
        const ask = () => { if (!over) s.write('?SVB\r'); };
        setTimeout(ask, Math.min(150, timeout / 4));
        again = setInterval(ask, 700);
      });
      s.on('data', (d) => { buf += d; const m = /SVB([0-9A-Fa-f][0-9A-Fa-f:.-]{10,16})/.exec(buf); if (m) done(m[1].replace(/[^0-9a-f]/gi, '').toUpperCase()); if (buf.length > 4096) buf = buf.slice(-200); });
      s.on('error', () => done(null));
    });
  }

  // Identité d'un récepteur trouvé : MAC (« ?SVB ») et modèle (« ?RGD ») en une connexion. Sert à reconnaître l'ampli
  // enregistré quand sa box lui a donné une autre adresse. Ce qu'il ne dit pas reste null.
  // Sans MAC par « ?SVB » (VSX-921), celle de la page de description réseau, si c'est bien un récepteur Pioneer.
  async function askIdentity(host, port, timeout = 4000) {
    const id = await askIdentityRaw(host, port, timeout);
    if (!id.mac && id.model) id.mac = await upnpMac(host).catch(() => null);
    return id;
  }
  function askIdentityRaw(host, port, timeout) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      let buf = '', over = false, again = null, mac = null, model = null;
      const done = () => { if (over) return; over = true; clearTimeout(t); clearInterval(again); s.destroy(); resolve({ mac, model }); };
      const t = setTimeout(done, timeout);
      s.setEncoding('latin1');
      s.on('connect', () => {
        const ask = () => { if (over) return; if (!mac) s.write('?SVB\r'); if (!model) s.write('?RGD\r'); };
        setTimeout(ask, Math.min(150, timeout / 4));
        again = setInterval(ask, 700);
      });
      s.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.search(/[\r\n]/)) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          const m = /^SVB([0-9A-Fa-f][0-9A-Fa-f:.-]{10,16})$/.exec(line);
          if (m) mac = m[1].replace(/[^0-9a-f]/gi, '').toUpperCase();
          const r = /^RGD(.*)$/.exec(line);
          if (r) { const blocks = [...r[1].matchAll(/<([^>]*)>/g)].map((x) => x[1]), raw = blocks.length ? blocks.find((x) => /[a-z]/i.test(x)) || '' : r[1]; model = raw.split('/')[0].replace(/[^\w .+-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30) || null; }
          if (mac && model) return done();
        }
        if (buf.length > 4096) buf = buf.slice(-200);
      });
      s.on('error', done);
    });
  }

  // MAC lue sur la page de description UPnP de l'ampli (port 8080), pour les modèles qui ne la donnent pas par « ?SVB ».
  async function upnpMac(host) {
    for (const p of ['/description.xml', '/']) {
      const r = await httpGet(host, p, { port: 8080, timeout: 2500, max: 8000 });
      if (!r || r.code !== 200) continue;
      const mac = macFromXml(r.body);
      if (mac) return mac;
    }
    return null;
  }

  // État d'un port : 'open', 'refused' (un appareil répond mais le port est fermé), 'none' (aucune réponse) ou 'unknown'
  // (nom tapé à la place de l'adresse, introuvable sur le réseau : il n'y a aucun port à tester).
  function portState(host, port, timeout = 1200) {
    return new Promise((resolve) => {
      const s = createSocket(host, port);
      const done = (r) => { s.destroy(); resolve(r); };
      s.setTimeout(timeout);
      s.on('connect', () => done('open'));
      s.on('timeout', () => done('none'));
      s.on('error', (e) => { const t = `${e?.code || ''} ${e?.message || ''}`; done(/refused/i.test(t) ? 'refused' : /ENOTFOUND|EAI_AGAIN/.test(t) ? 'unknown' : 'none'); });
    });
  }

  // Pourquoi un récepteur ne se connecte pas : teste chaque port de contrôle (ouvert ? répond à "?P" ?) et conclut.
  //   ok          : un port répond comme un Pioneer
  //   eiscp       : port eISCP ouvert, trame eISCP reçue (eiscpVerified) ou totalement muet (candidat, Pioneer récent ?)
  //   mute        : port ouvert mais aucune réponse (autre client connecté, carte réseau figée)
  //   refused     : un appareil répond à cette adresse, ports de contrôle fermés
  //   unreachable : rien ne répond à cette adresse
  //   name        : nom introuvable sur le réseau (rapport du 26 décembre : sept essais du même nom)
  // eiscpPorts : ports eISCP annoncés ailleurs qu'au 60128 (ECN : 60129…), testés après lui et marqués eiscp: true.
  async function diagnose(host, ports = CONTROL_PORTS, timeout = 1500, { eiscpPorts = [] } = {}) {
    const out = [];
    for (const port of ports) {
      const state = await portState(host, port);
      if (state === 'unknown') return { host, verdict: 'name', port: null, ports: [] };
      if (state !== 'open') { out.push({ port, state, answers: false }); continue; }
      const a = await askPowerInfo(host, port, timeout);
      // silent : port ouvert et pas un octet reçu (récepteur en veille qui tarde à se réveiller, relevé : 18 s sur un SC-LX58)
      out.push({ port, state, answers: a.ok, silent: !a.ok && !a.heard });
    }
    // Port eISCP ouvert : vérifié seulement par une trame eISCP réelle ; ouvert et muet, il reste un candidat
    // (eiscpVerified false). Ouvert mais bavard sans trame eISCP : un autre service, compté comme port muet.
    let verified = null, candidate = null;
    for (const port of [EISCP_PORT, ...extraEiscp(eiscpPorts, ports)]) {
      const es = await portState(host, port);
      const ea = es === 'open' ? await askEiscp(host, port, timeout) : null;
      out.push({ port, state: es, answers: !!ea?.ok, ...(ea ? { silent: !ea.ok && !ea.heard } : {}), ...(port !== EISCP_PORT ? { eiscp: true } : {}) });
      if (ea?.ok && !verified) verified = port;
      if (ea && !ea.ok && !ea.heard && !candidate) candidate = port;
    }
    const ok = out.find((p) => p.answers && p.port !== EISCP_PORT && !p.eiscp), eiscp = verified || candidate;
    const verdict = ok ? 'ok' : eiscp ? 'eiscp' : out.some((p) => p.state === 'open') ? 'mute' : out.some((p) => p.state === 'refused') ? 'refused' : 'unreachable';
    return { host, verdict, port: ok ? ok.port : eiscp || null, ports: out, ...(verdict === 'eiscp' ? { eiscpVerified: !!verified } : {}) };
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
  // skip : adresses déjà trouvées (par UPnP). avoid(h) : adresse à ne pas sonder, demandé au moment de le faire. askTimeout : délai de « ?P ». retryTimeout : si rien n'est trouvé, second
  // passage sur les ports de contrôle avec ce délai de connexion (premier contact lent : Wi-Fi chargé, ampli qui démarre).
  async function scan({ ports = CONTROL_PORTS, prefixes, timeout = 600, concurrency = 128, onProgress = () => {}, skip = [], avoid = () => false, askTimeout = 1500, retryTimeout = 0, stop = NEVER } = {}) {
    const all = prefixes.flatMap((p) => Array.from({ length: 254 }, (_, i) => `${p}.${i + 1}`)).filter((h) => !skip.includes(h));
    const found = [];
    const pass = async (hosts, wait, probeList) => {
    let idx = 0, done = 0;
    const worker = async () => {
      while (idx < hosts.length && !stop.stopped) {
        const h = hosts[idx++];
        const states = avoid(h) ? [] : await Promise.all(probeList.map((p) => probePort(h, p, wait)));
        if (states.some(Boolean)) {
          // Port 60128 déjà testé par ce passage : pas de seconde connexion, question eISCP seulement s'il est ouvert
          const dev = await inspect(h, ports, askTimeout, { eiscp: states[probeList.indexOf(EISCP_PORT)] === true });
          if (stop.stopped) return;
          if (dev) { found.push(dev); onProgress({ phase: 'found', device: dev, message: `Trouvé : ${dev.host}:${dev.port}` }); }
        }
        done++;
        if (done % 16 === 0 || done === hosts.length) {
          onProgress({ phase: 'scan', done, total: hosts.length, subnet: h.split('.').slice(0, 3).join('.') + '.x',
            message: `Balayage ${h.split('.').slice(0, 3).join('.')}.x — ${done}/${hosts.length} adresses` });
        }
      }
    };
    // Recherche arrêtée : rendue tout de suite, les essais déjà partis finissent seuls sans rien annoncer
    await Promise.race([Promise.all(Array.from({ length: Math.min(concurrency, hosts.length || 1) }, worker)), stop.promise]);
    };
    onProgress({ phase: 'scan', done: 0, total: all.length, message: `Balayage de ${prefixes.length} réseau(x) : ${prefixes.map((p) => p + '.x').join(', ')}` });
    await pass(all, timeout, [...ports, EISCP_PORT]);
    // Un port muet n'identifie aucun récepteur. Ne pas le solliciter une seconde fois.
    if (!stop.stopped && !found.some((d) => d.source !== 'silent') && retryTimeout > timeout) {
      const silent = new Set(found.map((d) => d.host));
      const remaining = all.filter((h) => !silent.has(h));
      onProgress({ phase: 'scan', done: 0, total: remaining.length, message: 'Rien au premier passage : second passage, plus patient…' });
      await pass(remaining, retryTimeout, [...ports, EISCP_PORT]);
    }
    return found;
  }

  return { probePort, askPower, askEiscp, wake, identify, inspect, askMac, askIdentity, upnpMac, scan, portState, diagnose, httpGet, netProbe };
}

// Arrêt d'une recherche en cours : { stopped, promise, stop() } ; NEVER : recherche que rien n'arrête
function stopSignal() {
  let done;
  const s = { stopped: false, promise: new Promise((r) => { done = r; }), stop: () => { s.stopped = true; done(); } };
  return s;
}
const NEVER = { stopped: false, promise: new Promise(() => {}) };

// Les réseaux privés usuels d'abord, le lien-local (169.254) en dernier.
// Seuls les réseaux privés sont parcourus : jamais la plage d'une adresse publique ou d'un opérateur mobile (100.64/10),
// que le téléphone peut aussi porter (données mobiles, VPN).
const PRIVATE_NET = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/;
function rankPrefixes(list) {
  const rank = (p) => (p.startsWith('169.254.') ? 2 : p.startsWith('192.168.') ? 0 : 1);
  return [...new Set(list)].filter((p) => PRIVATE_NET.test(p + '.')).sort((a, b) => rank(a) - rank(b));
}

// Recherche complète, commune au serveur et à l'APK : UPnP, puis balayage du réseau même si UPnP a trouvé (un second
// ampli peut ne pas s'annoncer). Chaque récepteur est annoncé une fois, dès qu'il est trouvé. Si rien n'est trouvé et
// que le Wi-Fi a changé ou disparu en route, la réponse le dit (wifiLost) au lieu d'un simple « rien trouvé ».
// ssdp() → fiches ; networks() → préfixes /24 locaux ; scan(options) → fiches.
// ecn() → fiches des récepteurs eISCP qui répondent à la diffusion « ECNQSTN » (facultatif : APK sans greffon à jour).
async function discoverWith({ ssdp, ecn = null, networks, scan, onProgress = () => {}, avoid = () => false, scanOpts = {}, stop = NEVER }) {
  const found = new Map();
  const add = (d, message) => { if (stop.stopped || !d?.host || found.has(d.host)) return; found.set(d.host, d); onProgress({ phase: 'found', device: d, message: message || (d.port ? `Trouvé : ${d.host}:${d.port}` : `Trouvé par SSDP : ${d.host}`) }); };
  onProgress({ phase: 'ssdp', message: 'Recherche UPnP/SSDP (3 s)…' });
  let viaSsdp = [], viaEcn = [];
  const ended = () => ({ found: [...found.values()], stopped: true });
  // Les deux recherches en même temps ; ECN d'abord : sa fiche dit déjà le port (60128)
  await Promise.race([stop.promise, Promise.all([
    Promise.resolve().then(ssdp).then((r) => { viaSsdp = r || []; }, () => { /* UPnP indisponible : le balayage prend le relais */ }),
    ecn ? Promise.resolve().then(ecn).then((r) => { viaEcn = r || []; }, () => { /* diffusion impossible : idem */ }) : null,
  ])]);
  if (stop.stopped) return ended();
  for (const d of viaEcn) add(d, `Trouvé : ${d.host}:${d.port}`);
  for (const d of viaSsdp) add(d, `Trouvé par SSDP : ${d.host}`);
  const nets = async () => { try { return (await networks()) || []; } catch { return []; } };
  const before = await nets();
  if (stop.stopped) return ended();
  if (!before.length) {
    if (!found.size) onProgress({ phase: 'scan', message: 'Aucun réseau Wi-Fi local détecté. Vérifie le Wi-Fi.' });
    return { found: [...found.values()] };
  }
  onProgress({ phase: 'ssdp', message: found.size ? "Balayage du réseau pour d'autres récepteurs…" : 'SSDP : aucune réponse. Balayage du réseau…' });
  const more = await scan({ ...scanOpts, avoid, stop, prefixes: before, skip: [...found.keys()], ...(found.size ? { retryTimeout: 0 } : {}),
    onProgress: (p) => (p.phase === 'found' ? add(p.device, p.message) : onProgress(p)) });
  if (stop.stopped) return ended();
  for (const d of more || []) add(d);
  if (!found.size) {
    const after = await nets();
    if (after.join() !== before.join()) return { found: [], wifiLost: true };
  }
  return { found: [...found.values()] };
}

module.exports = { CONTROL_PORTS, EISCP_PORT, tag, isPioneer, deviceFromXml, createProbes, rankPrefixes, discoverWith, ECN_QUERIES, parseEcn, isEiscp, eiscpPortsFor, magicPacket, macFromXml, stopSignal };
