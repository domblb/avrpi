'use strict';
// Author-only reading (launch counts, received reports): the key set in STATS_KEY, given either as
// "Authorization: Bearer <key>" (stays out of URLs, browser history and request logs) or as ?key=<key>.
// Digests are compared in constant time, so the answer delay tells nothing about the key.
const crypto = require('node:crypto');

const digest = (s) => crypto.createHash('sha256').update(s).digest();
function author(req) {
  const secret = process.env.STATS_KEY;
  if (!secret) return false;
  const header = req.headers?.authorization, bearer = typeof header === 'string' && /^Bearer (.+)$/.exec(header);
  const given = bearer ? bearer[1] : req.query?.key;
  return typeof given === 'string' && crypto.timingSafeEqual(digest(given), digest(secret));
}
module.exports = { author };
