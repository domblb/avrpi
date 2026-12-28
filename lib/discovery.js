'use strict';
const dgram = require('node:dgram');
const net = require('node:net');
const http = require('node:http');
const os = require('node:os');
const { CONTROL_PORTS, tag, isPioneer, deviceFromXml, createProbes, rankPrefixes, discoverWith, ECN_QUERIES, parseEcn, magicPacket } = require('./discovery-core');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

function fetchText(url, timeout = 2000) {
  // Adresse annoncée par un appareil du réseau : seule une adresse http est lue (http.get lève sur toute autre)
  if (!/^http:\/\//i.test(String(url))) return Promise.resolve('');
  return new Promise((resolve) => {
    // Réponse coupée en route (« aborted », fermeture sans fin) ou appareil qui égrène ses octets : la lecture finit
    // quand même, au plus tard au double du délai. Sinon la recherche, partagée par toutes les demandes (scan, nouvelle
    // adresse de l'ampli), restait en attente pour de bon.
    let done = false, limit = null;
    const finish = (text) => { if (done) return; done = true; clearTimeout(limit); resolve(text); };
    const req = http.get(url, { timeout }, (res) => {
      let b = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { b += d; if (b.length > 100000) { req.destroy(); finish(''); } });
      res.on('end', () => finish(b));
      res.on('aborted', () => finish(''));
      res.on('error', () => finish(''));
      res.on('close', () => finish(res.complete ? b : ''));
    });
    limit = setTimeout(() => { req.destroy(); finish(''); }, timeout * 2);
    req.on('error', () => finish(''));
    req.on('timeout', () => { req.destroy(); finish(''); });
  });
}

// Découverte SSDP. `target` permet de viser un faux récepteur en test.
function ssdp({ timeout = 3000, target = { address: SSDP_ADDR, port: SSDP_PORT } } = {}) {
  return new Promise((resolve) => {
    const found = new Map();
    const pending = [];
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => {});
    sock.on('message', (msg, rinfo) => {
      const m = /^location:\s*(.+)$/im.exec(msg.toString());
      if (!m || found.has(rinfo.address)) return;
      found.set(rinfo.address, null);
      pending.push(fetchText(m[1].trim()).then((xml) => {
        const dev = deviceFromXml(rinfo.address, xml);
        if (dev) found.set(rinfo.address, dev); else found.delete(rinfo.address);
      }));
    });
    sock.bind(0, () => {
      const msg = Buffer.from([
        'M-SEARCH * HTTP/1.1', `HOST: ${SSDP_ADDR}:${SSDP_PORT}`, 'MAN: "ssdp:discover"',
        'MX: 2', 'ST: upnp:rootdevice', '', '',
      ].join('\r\n'));
      sock.send(msg, target.port, target.address);
      setTimeout(() => { try { sock.send(msg, target.port, target.address); } catch { /* recherche déjà finie (délai court) */ } }, 500);
    });
    setTimeout(async () => {
      sock.close();
      await Promise.all(pending);
      resolve([...found.values()].filter(Boolean));
    }, timeout);
  });
}

// Découverte eISCP : diffusion UDP de « ECNQSTN » sur le port 60128 (voir parseEcn). `target` vise un faux récepteur en test.
function ecn({ timeout = 3000, target = { address: '255.255.255.255', port: 60128 } } = {}) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', () => {});
    sock.on('message', (msg, rinfo) => {
      const dev = parseEcn(rinfo.address, msg.toString('latin1'));
      if (dev && !found.has(rinfo.address)) found.set(rinfo.address, dev);
    });
    const send = () => { for (const q of ECN_QUERIES) { try { sock.send(Buffer.from(q, 'latin1'), target.port, target.address); } catch { /* socket fermé */ } } };
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch { /* sans diffusion : la cible directe seulement */ }
      send();
      setTimeout(send, 500);
    });
    setTimeout(() => { try { sock.close(); } catch { /* déjà fermé */ } resolve([...found.values()]); }, timeout);
  });
}

// « Wake-on-LAN » en diffusion sur les ports usuels (9 et 7), trois fois. true si le paquet a pu partir.
function wol(mac, { targets = [['255.255.255.255', 9], ['255.255.255.255', 7]], every = 300 } = {}) {
  const packet = magicPacket(mac);
  if (!packet) return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let sent = false, n = 0;
    sock.on('error', () => {});
    const round = () => {
      if (n++ >= 3) { try { sock.close(); } catch { /* déjà fermé */ } return resolve(sent); }
      for (const [address, port] of targets) { try { sock.send(packet, port, address, (e) => { if (!e) sent = true; }); } catch { /* diffusion impossible */ } }
      setTimeout(round, every);
    };
    sock.bind(0, () => { try { sock.setBroadcast(true); } catch { /* cible directe seulement */ } round(); });
  });
}

function localSubnets() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) out.push(i.address.split('.').slice(0, 3).join('.'));
    }
  }
  return rankPrefixes(out);
}

const { probePort, askPower, askEiscp, wake, identify, askMac, askIdentity, upnpMac, diagnose, netProbe, scan: scanCore } = createProbes((host, port) => net.createConnection({ host, port }));
const scan = (opts = {}) => scanCore({ prefixes: localSubnets(), ...opts });

// { found, wifiLost? } : voir discoverWith
function discover(opts = {}) {
  return discoverWith({ ssdp: () => ssdp(opts.ssdp), ecn: () => ecn(opts.ecn), networks: async () => localSubnets(), scan: (o) => scanCore(o),
    onProgress: opts.onProgress, avoid: opts.avoid, stop: opts.stop, scanOpts: { retryTimeout: 2000, ...(opts.scan || {}) } });
}

module.exports = { ssdp, ecn, wol, scan, discover, probePort, askPower, askEiscp, wake, identify, askMac, askIdentity, upnpMac, diagnose, netProbe, isPioneer, localSubnets, CONTROL_PORTS };
