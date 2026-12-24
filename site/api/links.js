'use strict';
// Serves /links.json (support link read by the app and the website) and counts app launches.
// Privacy: counters per day (app version and platform, hour, country, region). No IP address, no identifier, nothing per user.
// Devices: from 1.5.3 the app adds d=1 on its first launch of the (UTC) day, m=1 on its first of the month and n=1 on its
// very first launch. Counting those flags gives distinct devices per day and month, and new installs, still without an id.
// Storage: Upstash Redis through its REST API (env vars set by the Vercel integration). Without them, nothing is counted.
const LINKS = require('./_links.json');
const { fromTestLab } = require('./_testlab');

const redisEnv = () => ({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
});
async function redis(commands) {
  const { url, token } = redisEnv();
  if (!url || !token) return null;
  const r = await fetch(`${url}/pipeline`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands), signal: AbortSignal.timeout(1500),
  });
  return r.ok ? r.json() : null;
}

const day = (d = new Date()) => d.toISOString().slice(0, 10);
// Which client is asking: the website says so, newer apps send their version and platform,
// 1.3.0 and older are recognised by their origin (the Android WebView is served from https://localhost).
function clientOf(query, headers) {
  if (query.src === 'site') return null;
  // A plausible version only: each distinct value becomes a counter, so their number has to stay bounded.
  const v = /^\d\.\d{1,2}\.\d{1,2}$/.test(query.v || '') ? query.v : 'old';
  // « play » : the app installed from Google Play (same code, built without the APK updater), counted apart from the APK.
  if (query.p === 'android' || query.p === 'play' || query.p === 'web') return `${query.p}:${v}`;
  const origin = String(headers.origin || '');
  if (origin === 'https://localhost') return `android:${v}`;
  if (/^https?:\/\//.test(origin)) return `web:${v}`;
  return 'direct';   // no origin: a browser tab, a crawler, curl…
}

// Beta on Google Play: announced as the new version to the Android versions listed in "from", with the page that shows what
// is new and how to join. Others keep "latest": before 1.5.3 the app ignores the link and asks for an APK not published yet.
function linksFor(query) {
  const { beta, ...rest } = LINKS;
  const invited = beta && query.p === 'android' && Array.isArray(beta.from) && beta.from.includes(query.v);
  return invited ? { ...rest, latest: { version: beta.version, url: beta.url } } : rest;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  const query = req.query || {};
  if (fromTestLab(req.headers)) { res.status(200).json(linksFor(query)); return; }   // Google's test robot: answered, not counted
  if (req.method === 'GET' && typeof query.amp === 'string') {
    // Receiver model in use (app 1.5.3+), to study compatibility: not a launch. d=1 / m=1 as for devices, so the counts
    // are phones per receiver model per day and per month. Nothing else about the receiver is sent.
    const model = query.amp.trim();
    if (/^[\w .+\/-]{1,30}$/.test(model)) {
      const field = `${model}${query.proto === 'eiscp' ? ' (eiscp)' : ''}${query.lim === '1' ? ' (limited)' : ''}`;
      const d = day(), keep = 400 * 86400, cmds = [];
      if (query.d === '1') cmds.push(['HINCRBY', `amps:${d}`, field, 1], ['EXPIRE', `amps:${d}`, keep]);
      if (query.m === '1') cmds.push(['HINCRBY', `amps:${d.slice(0, 7)}`, field, 1], ['EXPIRE', `amps:${d.slice(0, 7)}`, keep]);
      try { if (cmds.length) await redis(cmds); } catch { /* counting must never break the app */ }
    }
  } else if (req.method === 'GET') {
    const client = clientOf(query, req.headers || {});
    if (client) {
      const d = day(), key = `opens:${d}`, keep = 400 * 86400;
      const cmds = [['HINCRBY', key, client, 1], ['EXPIRE', key, keep]];
      const flag = (name, k) => { if (query[name] === '1') cmds.push(['HINCRBY', k, client, 1], ['EXPIRE', k, keep]); };
      flag('d', `devices:${d}`); flag('m', `devices:${d.slice(0, 7)}`); flag('n', `installs:${d}`);
      // Hour of the launch (UTC), country and region (ISO 3166-2, never the city) Vercel derives from the IP address, plus
      // phones and new installs per country from the same d/n flags. The address itself is never stored (it is only
      // compared with Google's test devices, see _testlab.js).
      // App launches only: a browser tab or a crawler ("direct") would blur the picture of when and where the app is used.
      const hour = new Date().toISOString().slice(11, 13), cc = String(req.headers?.['x-vercel-ip-country'] || '');
      const country = /^[A-Z]{2}$/.test(cc) ? cc : 'XX', region = String(req.headers?.['x-vercel-ip-country-region'] || '');
      const add = (k, field) => cmds.push(['HINCRBY', k, field, 1], ['EXPIRE', k, keep]);
      if (client !== 'direct') {
        add(`hours:${d}`, hour); add(`countries:${d}`, country);
        if (country !== 'XX' && /^[A-Z0-9]{1,3}$/.test(region)) add(`regions:${d}`, `${country}-${region}`);
        if (query.d === '1') add(`devcountries:${d}`, country);
        if (query.n === '1') add(`instcountries:${d}`, country);
      }
      try { await redis(cmds); } catch { /* counting must never break the app */ }
    }
  }
  res.status(200).json(linksFor(query));
};
module.exports.clientOf = clientOf;
module.exports.redis = redis;
module.exports.day = day;
