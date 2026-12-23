'use strict';
// Launch counts of the last days: /api/stats?key=<STATS_KEY>&days=30 (JSON), add &format=text for a table.
// Also: distinct devices per day and month and new installs (app 1.5.3+), phones per receiver model and month (app
// 1.5.3+, compatibility study), launches per country, and a weekday × hour
// heatmap shown in the time zone given by &tz= (default Europe/Paris). Counters only, see links.js.
// Each day also carries its phones per client and per receiver model, and its countries and regions (JSON only).
const { redis, day } = require('./links');
const { author } = require('./_auth');

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const SHADES = ' .:-=+*#%@';
const sum = (c) => Object.values(c).reduce((a, b) => a + b, 0);
// "direct" = a request to /links.json without origin (browser tab, crawler, script): not an app launch. Kept apart from
// the launch, device and install totals, and shown on its own.
const DIRECT = 'direct';
const apps = (c) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== DIRECT));
const directNote = (v) => (v ? `(not launches: direct=${v})` : '');
const pairs = (c) => Object.entries(c).sort().map(([k, v]) => `${k}=${v}`).join('  ');
const weekday = (d) => WEEKDAYS[(new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7];
const validTz = (tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };

// Hourly UTC counters → grid[weekday 0..6][hour 0..23] in the given time zone.
function heatmap(hoursByDay, tz) {
  const grid = WEEKDAYS.map(() => Array(24).fill(0));
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
  for (const [d, hours] of Object.entries(hoursByDay)) {
    for (const [h, v] of Object.entries(hours)) {
      const parts = Object.fromEntries(fmt.formatToParts(new Date(`${d}T${h}:30:00Z`)).map((x) => [x.type, x.value]));
      const wd = WEEKDAYS.indexOf(parts.weekday), hr = +parts.hour;
      if (wd >= 0 && hr >= 0 && hr < 24) grid[wd][hr] += v;
    }
  }
  return grid;
}
function heatmapText(grid, tz) {
  const max = Math.max(0, ...grid.flat());
  // Two characters per hour; hours labelled every two hours
  const cell = (v) => (v ? SHADES[Math.max(1, Math.round((v / max) * (SHADES.length - 1)))] : ' ').repeat(2);
  const hours = Array.from({ length: 12 }, (_, i) => String(i * 2).padStart(2, '0') + '  ').join('');
  const rows = grid.map((r, i) => `${WEEKDAYS[i]}  ${r.map(cell).join('')}  ${sum(r)}`);
  return [`heatmap (${tz} time, launches per hour)`, `     ${hours}`, ...rows, `scale: "${SHADES.slice(1)}", @ = ${max} launches in one hour slot`].join('\n');
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const query = req.query || {};
  if (!author(req)) { res.status(404).json({ error: 'not found' }); return; }
  // 5 counters per day in one request to the storage: 100 days stay within its time limit.
  const n = Math.max(1, Math.min(100, parseInt(query.days, 10) || 30));
  const tz = typeof query.tz === 'string' && validTz(query.tz) ? query.tz : 'Europe/Paris';
  const days = Array.from({ length: n }, (_, i) => day(new Date(Date.now() - i * 86400000)));
  const months = [...new Set(days.map((d) => d.slice(0, 7)))];
  const PER_DAY = ['opens', 'devices', 'installs', 'hours', 'countries'];
  // Details per day, in a second request sent at the same time: if it fails, the main figures are still served.
  const EXTRA = [['amps', 'amps'], ['regions', 'regions'], ['countryDevices', 'devcountries'], ['countryInstalls', 'instcountries']];
  let out, extra;
  try {
    [out, extra] = await Promise.all([redis([...PER_DAY.flatMap((p) => days.map((d) => ['HGETALL', `${p}:${d}`])), ...months.map((m) => ['HGETALL', `devices:${m}`]),
      ...months.map((m) => ['HGETALL', `amps:${m}`])]),
    redis(EXTRA.flatMap(([, p]) => days.map((d) => ['HGETALL', `${p}:${d}`]))).catch(() => null)]);
  } catch { out = null; }
  if (!out) { res.status(503).json({ error: 'storage unavailable' }); return; }
  const hash = (i, from = out) => { const flat = from?.[i]?.result || [], c = {}; for (let j = 0; j + 1 < flat.length; j += 2) c[flat[j]] = +flat[j + 1]; return c; };
  const at = (p, i) => hash(PER_DAY.indexOf(p) * n + i);
  const filled = (name, c) => (Object.keys(c).length ? { [name]: c } : {});
  const details = (i) => Object.assign({}, filled('devicesBy', apps(at('devices', i))), filled('countries', at('countries', i)),
    ...EXTRA.map(([name], k) => filled(name, hash(k * n + i, extra))));
  const rows = [], total = {}, countries = {}, hoursByDay = {};
  let direct = 0;
  days.forEach((d, i) => {
    const all = at('opens', i), counts = apps(all), devices = sum(apps(at('devices', i))), installs = sum(apps(at('installs', i)));
    const dayDirect = all[DIRECT] || 0;
    direct += dayDirect;
    for (const [k, v] of Object.entries(counts)) total[k] = (total[k] || 0) + v;
    for (const [k, v] of Object.entries(at('countries', i))) countries[k] = (countries[k] || 0) + v;
    const hours = at('hours', i);
    if (Object.keys(hours).length) hoursByDay[d] = hours;
    if (Object.keys(all).length) rows.push({ day: d, weekday: weekday(d), total: sum(counts), ...(devices ? { devices } : {}), ...(installs ? { installs } : {}), ...(dayDirect ? { direct: dayDirect } : {}), counts, ...details(i) });
  });
  const monthly = months.map((m, i) => ({ month: m, ...apps(hash(PER_DAY.length * n + i)) })).filter((m) => Object.keys(m).length > 1);
  // Phones per receiver model and month (compatibility study), most used first
  const amps = months.map((m, i) => ({ month: m, models: hash(PER_DAY.length * n + months.length + i) })).filter((a) => Object.keys(a.models).length);
  const grid = heatmap(hoursByDay, tz);
  if (query.format === 'text') {
    const byCount = Object.entries(countries).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join('  ');
    const lines = [
      [`total ${n}d  total=${sum(total)}`, pairs(total), directNote(direct)].filter(Boolean).join('  '),
      ...monthly.map(({ month, ...c }) => `devices ${month}  total=${sum(c)}  ${pairs(c)}`),
      ...amps.map(({ month, models }) => `amps ${month}  total=${sum(models)}  ${Object.entries(models).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('  ')}`),
      byCount ? `countries ${n}d  ${byCount}` : '',
      ...rows.map((r) => [`${r.day} ${r.weekday}  total=${r.total}`, r.devices ? `devices=${r.devices}` : '', r.installs ? `installs=${r.installs}` : '', pairs(r.counts), directNote(r.direct)].filter(Boolean).join('  ')),
      Object.keys(hoursByDay).length ? `\n${heatmapText(grid, tz)}` : '',
    ].filter(Boolean);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.status(200).send(lines.join('\n') + '\n');
    return;
  }
  res.status(200).json({ days: n, total, direct, monthly, amps, countries, tz, heatmap: grid, rows });
};
module.exports.heatmap = heatmap;
