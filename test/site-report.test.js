'use strict';
// Website function behind /api/report: receives the reports sent from the app, lets the author read them (fetch is faked).
const test = require('node:test');
const assert = require('node:assert');
const report = require('../site/api/report');
const Diag = require('../public/journal');

const fakeRes = () => {
  const r = { headers: {}, code: 0, body: undefined };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
};
// In-memory stand-in for the Redis REST pipeline (only the commands the function uses).
function withRedis(fn, { down = false } = {}) {
  const db = { keys: {}, list: [], n: 0, expire: {} }, realFetch = global.fetch;
  Object.assign(process.env, { KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 't', STATS_KEY: 'secret' });
  const run = ([cmd, ...a]) => {
    if (cmd === 'INCR') return { result: ++db.n };
    if (cmd === 'SET') { db.keys[a[0]] = a[1]; return { result: 'OK' }; }
    if (cmd === 'GET') return { result: db.keys[a[0]] ?? null };
    if (cmd === 'LPUSH') { db.list.unshift(a[1]); return { result: db.list.length }; }
    const from = (i) => (i < 0 ? Math.max(0, db.list.length + i) : i), to = (i) => (i < 0 ? db.list.length + i : i) + 1;
    if (cmd === 'LRANGE') return { result: db.list.slice(from(a[1]), to(a[2])) };
    if (cmd === 'LTRIM') { db.list = db.list.slice(from(a[1]), to(a[2])); return { result: 'OK' }; }
    if (cmd === 'LREM') { const i = db.list.lastIndexOf(a[2]); if (i >= 0) db.list.splice(i, 1); return { result: i >= 0 ? 1 : 0 }; }
    if (cmd === 'EXPIRE') { db.expire[a[0]] = a[1]; return { result: 1 }; }
    return { result: 1 };
  };
  global.fetch = async (url, opt) => (down ? { ok: false } : { ok: true, json: async () => JSON.parse(opt.body).map(run) });
  return fn(db).finally(() => { global.fetch = realFetch; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; delete process.env.STATS_KEY; });
}
const sample = (over = {}) => ({ ...Diag.buildReport({ app: { version: '1.5.1' }, platform: 'android', host: '192.168.1.20', note: 'la radio ne répond pas',
  state: { model: 'VSX-828', firmware: '1-250', limited: true, mac: '0009b0123456' } }), ...over });
const post = async (body) => { const res = fakeRes(); await report({ method: 'POST', query: {}, body }, res); return res; };
const get = async (query) => { const res = fakeRes(); await report({ method: 'GET', query }, res); return res; };

test('report: stored under a short code, listed and read back by the author only', () => withRedis(async (db) => {
  const sent = await post(sample());
  assert.strictEqual(sent.code, 200);
  assert.match(sent.body.id, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.strictEqual(sent.headers['Access-Control-Allow-Origin'], '*');
  assert.ok(db.keys[`report:${sent.body.id}`].includes('192.168.1.x'), 'stored as built by the app, address already masked');
  await post(JSON.stringify(Diag.buildProfile({ app: { version: '1.5.1' }, platform: 'web', state: { model: 'SC-LX88', firmware: '1-300' } })));

  assert.strictEqual((await get({})).code, 404, 'no key: nothing to see');
  assert.strictEqual((await get({ key: 'wrong' })).code, 404);
  const list = await get({ key: 'secret' });
  assert.deepStrictEqual(list.body.reports.map((r) => [r.kind, r.model, r.works]), [['profile', 'SC-LX88', true], ['diagnostic', 'VSX-828', null]]);
  assert.strictEqual(list.body.reports[1].note, 'la radio ne répond pas');
  const text = await get({ key: 'secret', format: 'text' });
  assert.match(text.body, /works {2,}SC-LX88 {2}fw 1-300 {2}v1\.5\.1 web\n.*report {2}VSX-828 .*limited {2}\| la radio/s);
  const one = await get({ key: 'secret', id: sent.body.id });
  assert.strictEqual(JSON.parse(one.body).receiver.model, 'VSX-828');
  assert.strictEqual((await get({ key: 'secret', id: 'AAAA-BBBB' })).code, 404);
  assert.strictEqual((await get({ key: 'secret', id: '../x' })).code, 404);
}));

test('report: refuses what is not a report, what is too large, and a flood', () => withRedis(async (db) => {
  assert.strictEqual((await post({ hello: 1 })).code, 400);
  assert.strictEqual((await post('not json')).code, 400);
  assert.strictEqual((await post(sample({ kind: 'other' }))).code, 400);
  assert.strictEqual((await post(sample({ trace: ['x'.repeat(report.MAX_BYTES)] }))).code, 413);
  assert.strictEqual(Object.keys(db.keys).length, 0);
  db.n = 200;
  assert.strictEqual((await post(sample())).code, 429);
  const opt = fakeRes(); await report({ method: 'OPTIONS', query: {} }, opt);
  assert.strictEqual(opt.code, 204);
}));

test('report: storage down is reported to the app, which falls back to a GitHub issue', () => withRedis(async () => {
  assert.strictEqual((await post(sample())).code, 503);
  assert.strictEqual((await get({ key: 'secret' })).code, 503);
}, { down: true }));

test('profile: what the app detected, without trace, note, name or address', () => {
  const p = Diag.buildProfile({ app: { version: '1.5.1' }, platform: 'android', host: '192.168.1.20', note: 'x', works: false,
    state: { model: 'VSX-930', firmware: '1.2', mac: '0009b0123456', friendlyName: 'Salon de Dom', names: { '01': 'CD' }, params: { ATH: 1 } },
    caps: { zone2: true }, journal: [{ t: 0, sev: 'minor', title: 'T', raw: 'r' }], trace: [{ t: 0, dir: 'tx', text: '?V' }, { t: 5, dir: 'rx', text: 'VOL100' }] });
  assert.strictEqual(p.kind, 'profile');
  assert.strictEqual(p.works, false);
  assert.deepStrictEqual([p.receiver.model, p.receiver.host, p.receiver.mac, p.receiver.name], ['VSX-930', null, null, null]);
  assert.deepStrictEqual([p.trace, p.journal, p.note], [[], [], '']);
  assert.deepStrictEqual(p.caps, { zone2: true });
  assert.deepStrictEqual(p.inputs, ['01']);
  assert.strictEqual(p.summary.queries.answered, 1);
  assert.strictEqual(Diag.buildProfile({}).works, true);
});

test('report: a deeply nested body is refused, the function does not crash', () => withRedis(async () => {
  const deep = '['.repeat(20000) + ']'.repeat(20000);
  const res = await post('{"app":"pioneer-remote","kind":"profile","x":' + deep + '}');
  assert.strictEqual(res.code, 400);
}));

test('report: the list line cannot be forged from inside a report (no line break, no control character, plain model name)', () => withRedis(async (db) => {
  const sent = await post(sample({ version: '1.5.3\n9', platform: 'and\u001b[2Jroid', note: 'ok\nFAKE-CODE  2026-01-01  report  SC-LX99',
    receiver: { model: 'VSX-921\nZZZZ-ZZZZ  2026-01-01 00:00  works   SC-FAKE <a href=x>', firmware: '1-250\r\n\u0007' } }));
  assert.strictEqual(sent.code, 200);
  const m = JSON.parse(db.list[0]);
  for (const v of [m.version, m.platform, m.model, m.firmware, m.note]) assert.doesNotMatch(v, /[\u0000-\u001f\u007f]/, JSON.stringify(v));
  assert.doesNotMatch(m.model, /[<>=]/);
  assert.ok(m.model.startsWith('VSX-921 '));
  const text = await get({ key: 'secret', format: 'text' });
  assert.strictEqual(String(text.body).trim().split('\n').length, 1, 'one report, one line');
}));

test('report: a list entry older than 180 days is neither shown nor kept (same lifetime as the report itself)', () => withRedis(async (db) => {
  await post(sample());
  const old = (days, id) => JSON.stringify({ id, at: new Date(Date.now() - days * 86400000).toISOString(), kind: 'diagnostic', model: 'VSX-OLD', note: '' });
  db.list.push(old(100, 'AAAA-AAAA'), old(181, 'BBBB-BBBB'), old(300, 'CCCC-CCCC'));
  const list = await get({ key: 'secret' });
  assert.deepStrictEqual(list.body.reports.map((r) => r.id).slice(1), ['AAAA-AAAA']);
  assert.strictEqual(db.list.length, 2, 'expired entries are removed from the storage');
}));

test('report: the author key also works in the Authorization header, which keeps it out of URLs and request logs', () => withRedis(async () => {
  await post(sample());
  const read = async (req) => { const res = fakeRes(); await report({ method: 'GET', query: {}, ...req }, res); return res.code; };
  assert.strictEqual(await read({ headers: { authorization: 'Bearer secret' } }), 200);
  assert.strictEqual(await read({ headers: { authorization: 'Bearer wrong' } }), 404);
  assert.strictEqual(await read({ headers: { authorization: 'secret' } }), 404, 'not a bearer token');
  assert.strictEqual(await read({ headers: {} }), 404);
  assert.strictEqual(await read({ query: { key: ['secret', 'secret'] } }), 404, 'a repeated parameter is not a key, and does not crash');
  assert.strictEqual(await read({ query: { key: 'secre' } }), 404);
  assert.strictEqual(await read({ query: { key: 'secret' } }), 200, 'the link form keeps working (hourly import)');
}));

test('report: a list line (it carries the note) does not outlive the 180 days, even if the author never reads the list', () => withRedis(async (db) => {
  // Old lines were only dropped when the author read the list: with no reading, a note stayed after its report was gone.
  const line = (days, id) => JSON.stringify({ id, at: new Date(Date.now() - days * 86400000).toISOString(), kind: 'diagnostic', note: 'typed by a tester' });
  db.list = [line(10, 'AAAA-AAAA'), line(179, 'BBBB-BBBB'), line(181, 'CCCC-CCCC'), line(300, 'DDDD-DDDD')];
  const sent = await post(sample());
  assert.strictEqual(sent.code, 200);
  assert.deepStrictEqual(db.list.map((l) => JSON.parse(l).id), [sent.body.id, 'AAAA-AAAA', 'BBBB-BBBB']);
  // And with no report at all for 180 days, the whole list goes
  assert.strictEqual(db.expire.reports, 180 * 86400);
}));
