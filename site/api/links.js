'use strict';
// Serves /links.json (support link read by the app and the website) and counts app launches.
// Privacy: one counter per day, app version and platform. No IP address, no identifier, nothing per user.
// Storage: Upstash Redis through its REST API (env vars set by the Vercel integration). Without them, nothing is counted.
const LINKS = require('./_links.json');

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
  const v = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(query.v || '') ? query.v : 'old';
  if (query.p === 'android' || query.p === 'web') return `${query.p}:${v}`;
  const origin = String(headers.origin || '');
  if (origin === 'https://localhost') return `android:${v}`;
  if (/^https?:\/\//.test(origin)) return `web:${v}`;
  return 'direct';   // no origin: a browser tab, a crawler, curl…
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 'no-store');
  const query = req.query || {};
  if (req.method === 'GET') {
    const client = clientOf(query, req.headers || {});
    if (client) {
      const key = `opens:${day()}`;
      try { await redis([['HINCRBY', key, client, 1], ['EXPIRE', key, 400 * 86400]]); } catch { /* counting must never break the app */ }
    }
  }
  res.status(200).json(LINKS);
};
module.exports.clientOf = clientOf;
module.exports.redis = redis;
module.exports.day = day;
