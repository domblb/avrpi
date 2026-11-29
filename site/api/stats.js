'use strict';
// Launch counts of the last days: /api/stats?key=<STATS_KEY>&days=30 (JSON), add &format=text for a table.
const { redis, day } = require('./links');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const query = req.query || {};
  const secret = process.env.STATS_KEY;
  if (!secret || query.key !== secret) { res.status(404).json({ error: 'not found' }); return; }
  const n = Math.max(1, Math.min(400, parseInt(query.days, 10) || 30));
  const days = Array.from({ length: n }, (_, i) => day(new Date(Date.now() - i * 86400000)));
  let out;
  try { out = await redis(days.map((d) => ['HGETALL', `opens:${d}`])); } catch { out = null; }
  if (!out) { res.status(503).json({ error: 'storage unavailable' }); return; }
  const rows = [], total = {};
  days.forEach((d, i) => {
    const flat = out[i]?.result || [], counts = {};
    for (let j = 0; j + 1 < flat.length; j += 2) { counts[flat[j]] = +flat[j + 1]; total[flat[j]] = (total[flat[j]] || 0) + +flat[j + 1]; }
    if (flat.length) rows.push({ day: d, ...counts });
  });
  if (query.format === 'text') {
    const line = (label, c) => `${label}  ${Object.entries(c).sort().map(([k, v]) => `${k}=${v}`).join('  ')}`;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.status(200).send([line(`total ${n}d `, total), ...rows.map(({ day: d, ...c }) => line(d, c))].join('\n') + '\n');
    return;
  }
  res.status(200).json({ days: n, total, rows });
};
