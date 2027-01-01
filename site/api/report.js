'use strict';
// Diagnostic reports and receiver profiles sent from the app, only when the user taps "Send to the author".
//   POST /api/report                                  body: the report (JSON)   -> { id: 'K7F3-9QXM' }
//   GET  /api/report?key=<STATS_KEY>                  latest reports (&n=50, &format=text for a table)
//   GET  /api/report?key=<STATS_KEY>&id=K7F3-9QXM     one report in full
// Privacy: the app masks IP and MAC addresses before sending and nothing is stored about the sender. Kept 180 days.
// Storage: Upstash Redis, like the launch counters. Limits: 300 KB per report, 200 reports a day.
const crypto = require('node:crypto');
const { redis, day } = require('./links');
const { author } = require('./_auth');
const { fromTestLab } = require('./_testlab');

const MAX_BYTES = 300 * 1024, MAX_PER_DAY = 200, KEEP_DAYS = 180, KEEP_LIST = 1000, SWEEP = 20;
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';   // no 0/O, 1/I/L, U : codes are read aloud and retyped
const ID_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;
function newId() {
  const b = crypto.randomBytes(8);
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[b[i] % ALPHABET.length];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}
// These fields come from whoever sent the report and end up in the author's terminal and in the import index: one line,
// no control character (a line break would forge a second entry), and model names reduced to model-name characters.
const short = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim().slice(0, n) : null);
const plain = (v, n) => { const s = short(v, n); return s === null ? null : s.replace(/[^\w .+\/()-]/g, ''); };

// One line of the list, taken from the report itself.
function meta(r, id, now = new Date()) {
  // Guided discovery: how many functions the tester saw working, not working, or could not tell.
  const n = (v) => (Number.isInteger(v) && v >= 0 && v < 100 ? v : 0);
  const g = r.guided && typeof r.guided === 'object' ? { yes: n(r.guided.yes), no: n(r.guided.no), unknown: n(r.guided.unknown) } : null;
  return {
    id, at: now.toISOString(), kind: r.kind, version: short(r.version, 12), build: Number.isInteger(r.build) && r.build > 0 && r.build < 1e9 ? r.build : null, platform: short(r.platform, 12),
    model: plain(r.receiver?.model, 40), firmware: plain(r.receiver?.firmware, 40), limited: !!r.receiver?.limited,
    works: typeof r.works === 'boolean' ? r.works : null, request: r.request === true, guided: g, note: short(r.note, 120) || '',
    // Settings the receiver refused, each kept with the receiver's state at that moment (app 1.5.5+): how many.
    refused: Array.isArray(r.refused) ? Math.min(r.refused.length, 99) : 0,
    // Vérification de compatibilité : version de la consigne, complète ou partielle, questions en erreur sur posées ;
    // targeted : version de la consigne propre au modèle à laquelle ce rapport répond (0 = aucune)
    check: r.check && typeof r.check === 'object' ? { version: n(r.check.version), mode: r.check.mode === 'full' ? 'full' : 'delta',
      failed: Array.isArray(r.check.failed) ? Math.min(r.check.failed.length, 999) : 0, asked: Number.isInteger(r.check.asked) && r.check.asked >= 0 ? Math.min(r.check.asked, 9999) : 0, targeted: n(r.check.targeted) } : null,
  };
}

// Accepts what the app builds (public/journal.js) and nothing else: { report, text } or { error: <HTTP status> }.
function parse(body) {
  let r = body;
  if (typeof r === 'string') {
    if (r.length > MAX_BYTES) return { error: 413 };
    try { r = JSON.parse(r); } catch { return { error: 400 }; }
  }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: 400 };
  if (r.app !== 'pioneer-remote' || !['diagnostic', 'profile'].includes(r.kind)) return { error: 400 };
  let text;
  try { text = JSON.stringify(r); } catch { return { error: 400 }; }   // nesting too deep to serialise
  if (Buffer.byteLength(text) > MAX_BYTES) return { error: 413 };
  return { report: r, text };
}

const line = (r) => [
  r.id, r.at.slice(0, 16).replace('T', ' '), r.kind === 'profile' ? (r.request ? 'idea  ' : r.works === false ? 'KO    ' : 'works ') : 'report',
  r.model || '?', `fw ${r.firmware || '?'}`, `v${r.version || '?'}${r.build ? `+${r.build}` : ''} ${r.platform || ''}`.trim(),
  r.limited ? 'limited' : '', r.guided ? `guided ${r.guided.yes} ok / ${r.guided.no} ko / ${r.guided.unknown} ?` : '',
  r.check ? `check v${r.check.version} ${r.check.mode} ${r.check.failed}/${r.check.asked}${r.check.targeted ? ` model v${r.check.targeted}` : ''}` : '',
  r.refused ? `refused ${r.refused}` : '',
  r.note ? `| ${r.note.replace(/\s+/g, ' ')}` : '',
].filter(Boolean).join('  ');

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  const query = req.query || {};
  const down = () => res.status(503).json({ error: 'storage unavailable' });

  if (req.method === 'POST') {
    // Google's test robot: 400 makes the app forget the report instead of trying again later
    if (fromTestLab(req.headers)) { res.status(400).json({ error: 'not a report' }); return; }
    let body;
    try { body = req.body; } catch { body = null; }   // Vercel throws here on malformed JSON
    let p;
    try { p = parse(body); } catch { p = { error: 400 }; }   // nesting too deep to parse
    if (p.error) { res.status(p.error).json({ error: p.error === 413 ? 'report too large' : 'not a report' }); return; }
    const id = newId(), countKey = `reports:n:${day()}`;
    let out;
    try {
      const n = await redis([['INCR', countKey], ['EXPIRE', countKey, 2 * 86400]]);
      if (!n) return down();
      if (+n[0]?.result > MAX_PER_DAY) { res.status(429).json({ error: 'too many reports today' }); return; }
      out = await redis([
        ['SET', `report:${id}`, p.text, 'EX', KEEP_DAYS * 86400],
        ['LPUSH', 'reports', JSON.stringify(meta(p.report, id))], ['LTRIM', 'reports', 0, KEEP_LIST - 1],
        // No report at all for that long: the whole list goes, like the reports themselves
        ['EXPIRE', 'reports', KEEP_DAYS * 86400],
      ]);
    } catch { out = null; }
    if (!out || out[0]?.error) return down();
    // A list line carries the note the tester typed: it must not outlive its report. Old lines were only dropped when
    // the author read the list. Each report received now also clears the oldest ones (the list is newest first). Each
    // is removed by its exact text, so two reports arriving together cannot remove a line that is still due.
    try {
      const tail = await redis([['LRANGE', 'reports', -SWEEP, -1]]);
      const limit = Date.now() - KEEP_DAYS * 86400000;
      const old = (tail?.[0]?.result || []).filter((l) => { try { return !(Date.parse(JSON.parse(l).at) > limit); } catch { return true; } });
      if (old.length) await redis(old.map((l) => ['LREM', 'reports', -1, l]));
    } catch { /* the next report or the next reading will do it */ }
    res.status(200).json({ id });
    return;
  }

  // Reading is for the author only.
  if (req.method !== 'GET' || !author(req)) { res.status(404).json({ error: 'not found' }); return; }
  const one = ID_RE.test(query.id || '');
  if (query.id && !one) { res.status(404).json({ error: 'not found' }); return; }
  let out;
  try {
    out = await redis([one ? ['GET', `report:${query.id}`]
      : ['LRANGE', 'reports', 0, Math.max(1, Math.min(KEEP_LIST, parseInt(query.n, 10) || 50)) - 1]]);
  } catch { out = null; }
  if (!out) return down();
  if (one) {
    const text = out[0]?.result;
    if (!text) { res.status(404).json({ error: 'not found' }); return; }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).send(text);
    return;
  }
  const all = (out[0]?.result || []).map((s) => { try { return JSON.parse(s); } catch { return null; } });
  // The list is newest first: from the first entry older than the reports themselves are kept, everything goes.
  const limit = Date.now() - KEEP_DAYS * 86400000, cut = all.findIndex((r) => r && !(Date.parse(r.at) > limit));
  if (cut >= 0) { try { await redis([cut ? ['LTRIM', 'reports', 0, cut - 1] : ['DEL', 'reports']]); } catch { /* next read will do it */ } }
  const rows = (cut >= 0 ? all.slice(0, cut) : all).filter(Boolean);
  if (query.format === 'text') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.status(200).send(rows.map(line).join('\n') + '\n');
    return;
  }
  res.status(200).json({ reports: rows });
};
module.exports.parse = parse;
module.exports.meta = meta;
module.exports.newId = newId;
module.exports.MAX_BYTES = MAX_BYTES;
