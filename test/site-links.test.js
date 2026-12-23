'use strict';
// Website function behind /links.json: serves the support link and counts app launches (no storage in tests: fetch is faked).
const test = require('node:test');
const assert = require('node:assert');
const links = require('../site/api/links');
const stats = require('../site/api/stats');

const fakeRes = () => {
  const r = { headers: {}, code: 0, body: undefined };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.send = (b) => { r.body = b; return r; };
  return r;
};
function withRedis(reply, fn) {
  const calls = [], realFetch = global.fetch;
  Object.assign(process.env, { KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 't', STATS_KEY: 'secret' });
  global.fetch = async (url, opt) => { calls.push(JSON.parse(opt.body)); if (reply instanceof Error) throw reply; return { ok: true, json: async () => reply(JSON.parse(opt.body)) }; };
  return fn(calls).finally(() => { global.fetch = realFetch; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; delete process.env.STATS_KEY; });
}

test('client detection: site ignored, new apps by parameters, old apps by origin', () => {
  assert.strictEqual(links.clientOf({ src: 'site' }, {}), null);
  assert.strictEqual(links.clientOf({ v: '1.4.0', p: 'android' }, {}), 'android:1.4.0');
  assert.strictEqual(links.clientOf({ v: '1.4.0', p: 'web' }, { origin: 'http://localhost:3000' }), 'web:1.4.0');
  assert.strictEqual(links.clientOf({}, { origin: 'https://localhost' }), 'android:old');
  assert.strictEqual(links.clientOf({}, { origin: 'http://192.168.1.10:3000' }), 'web:old');
  assert.strictEqual(links.clientOf({}, {}), 'direct');
  assert.strictEqual(links.clientOf({ v: '1.5.5', p: 'play' }, { origin: 'https://localhost' }), 'play:1.5.5', 'the Google Play build is counted apart');
  assert.strictEqual(links.clientOf({ v: '1.5.5', p: 'ios' }, {}), 'direct', 'an unknown platform does not create a counter');
  assert.strictEqual(links.clientOf({ v: '<script>', p: 'android' }, {}), 'android:old');
});

test('links: serves the support link and increments the counter of the day', () => withRedis(() => [{ result: 1 }, { result: 1 }], async (calls) => {
  const res = fakeRes();
  await links({ method: 'GET', query: { v: '1.4.0', p: 'android' }, headers: {} }, res);
  assert.strictEqual(res.code, 200);
  assert.match(res.body.support.url, /^https:\/\//);
  assert.match(res.body.latest.version, /^\d+\.\d+\.\d+$/, 'latest published version, announced by the app');
  assert.strictEqual(res.headers['Access-Control-Allow-Origin'], '*');
  assert.deepStrictEqual(calls[0][0], ['HINCRBY', `opens:${links.day()}`, 'android:1.4.0', 1]);
  const site = fakeRes();
  await links({ method: 'GET', query: { src: 'site' }, headers: {} }, site);
  assert.strictEqual(site.code, 200);
  assert.strictEqual(calls.length, 1, 'the website itself is not counted');
}));

test('links: the announced version is never ahead of the code (the APK must exist before it is announced)', () => {
  const { APP_INFO } = require('../public/version.js');
  const num = (v) => v.split('.').reduce((n, p) => n * 1000 + Number(p), 0);
  assert.ok(num(require('../site/api/_links.json').latest.version) <= num(APP_INFO.version));
});

test('links: still answers when the storage fails or is not configured', async () => {
  await withRedis(new Error('down'), async () => {
    const res = fakeRes();
    await links({ method: 'GET', query: {}, headers: { origin: 'https://localhost' } }, res);
    assert.strictEqual(res.code, 200);
    assert.ok(res.body.support);
  });
  const res = fakeRes();
  await links({ method: 'GET', query: {}, headers: {} }, res);
  assert.strictEqual(res.code, 200);
});

test('stats: refused without the key, totals per client with it', () => withRedis((cmds) => cmds.map((c, i) => ({ result: i === 0 ? ['android:old', '3', 'web:1.4.0', '1'] : i === 1 ? ['android:old', '2'] : [] })), async () => {
  const no = fakeRes();
  await stats({ query: { key: 'wrong' } }, no);
  assert.strictEqual(no.code, 404);
  const res = fakeRes();
  await stats({ query: { key: 'secret', days: '5' } }, res);
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(res.body.total, { 'android:old': 5, 'web:1.4.0': 1 });
  assert.strictEqual(res.body.rows.length, 2);
  const txt = fakeRes();
  await stats({ query: { key: 'secret', days: '5', format: 'text' } }, txt);
  assert.match(txt.body, /android:old=5/);
  assert.match(txt.body, /^total 5d {2}total=6 /, 'grand total of launches');
  assert.match(txt.body, /\n\d{4}-\d\d-\d\d (Mon|Tue|Wed|Thu|Fri|Sat|Sun) {2}total=4 {2}android:old=3 {2}web:1\.4\.0=1\n/, 'weekday and total of each day first');
}));

test('links: device flags from 1.5.3 are counted per day, per month and as new installs', () => withRedis(() => [], async (calls) => {
  const d = links.day();
  await links({ method: 'GET', query: { v: '1.5.3', p: 'android', d: '1', m: '1', n: '1' }, headers: {} }, fakeRes());
  const keys = calls[0].filter((c) => c[0] === 'HINCRBY').map((c) => c[1]);
  assert.deepStrictEqual(keys.slice(0, 4), [`opens:${d}`, `devices:${d}`, `devices:${d.slice(0, 7)}`, `installs:${d}`]);
  await links({ method: 'GET', query: { v: '1.5.3', p: 'android', d: 'x' }, headers: {} }, fakeRes());
  assert.deepStrictEqual(calls[1].filter((c) => c[0] === 'HINCRBY').map((c) => c[1]), [`opens:${d}`, `hours:${d}`, `countries:${d}`], 'only the value 1 counts');
}));

test('stats: distinct devices per day and per month next to the launches', () => withRedis((cmds) => cmds.map((c) => {
  const k = c[1];
  if (k.startsWith('opens:')) return { result: k === `opens:${links.day()}` ? ['android:1.5.3', '7'] : [] };
  if (k === `devices:${links.day()}`) return { result: ['android:1.5.3', '3'] };
  if (k === `devices:${links.day().slice(0, 7)}`) return { result: ['android:1.5.3', '5', 'web:1.5.3', '1'] };
  if (k === `installs:${links.day()}`) return { result: ['android:1.5.3', '1'] };
  return { result: [] };
}), async () => {
  const res = fakeRes();
  await stats({ query: { key: 'secret', days: '3' } }, res);
  const { weekday, ...row } = res.body.rows[0];
  assert.match(weekday, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/);
  assert.deepStrictEqual(row, { day: links.day(), total: 7, devices: 3, installs: 1, counts: { 'android:1.5.3': 7 }, devicesBy: { 'android:1.5.3': 3 } });
  assert.deepStrictEqual(res.body.monthly[0], { month: links.day().slice(0, 7), 'android:1.5.3': 5, 'web:1.5.3': 1 });
  const txt = fakeRes();
  await stats({ query: { key: 'secret', days: '3', format: 'text' } }, txt);
  assert.match(txt.body, /\d{4}-\d\d-\d\d \w{3} {2}total=7 {2}devices=3 {2}installs=1 {2}android:1\.5\.3=7/);
  assert.match(txt.body, /devices \d{4}-\d\d {2}total=6 {2}android:1\.5\.3=5 {2}web:1\.5\.3=1/);
}));

test('links: hour (UTC) and country of each launch are counted, never the IP address', () => withRedis(() => [], async (calls) => {
  const d = links.day();
  await links({ method: 'GET', query: { v: '1.5.2', p: 'android' }, headers: { 'x-vercel-ip-country': 'FR', 'x-forwarded-for': '1.2.3.4' } }, fakeRes());
  const cmds = calls[0].filter((c) => c[0] === 'HINCRBY');
  assert.ok(cmds.some((c) => c[1] === `hours:${d}` && /^\d\d$/.test(c[2])));
  assert.ok(cmds.some((c) => c[1] === `countries:${d}` && c[2] === 'FR'));
  assert.ok(!JSON.stringify(calls).includes('1.2.3.4'), 'the IP address is never sent to storage');
  await links({ method: 'GET', query: { v: '1.5.2', p: 'android' }, headers: { 'x-vercel-ip-country': '<x>' } }, fakeRes());
  assert.ok(calls[1].some((c) => c[1] === `countries:${d}` && c[2] === 'XX'), 'unknown or malformed country');
}));

test('links: region of each launch, phones and new installs per country, never the city', () => withRedis(() => [], async (calls) => {
  const d = links.day(), keysOf = (i) => calls[i].filter((c) => c[0] === 'HINCRBY').map((c) => c[1] + '=' + c[2]);
  const geo = { 'x-vercel-ip-country': 'DE', 'x-vercel-ip-country-region': 'BY', 'x-vercel-ip-city': 'Munich' };
  await links({ method: 'GET', query: { v: '1.5.5', p: 'android', d: '1', n: '1' }, headers: geo }, fakeRes());
  for (const k of [`regions:${d}=DE-BY`, `devcountries:${d}=DE`, `instcountries:${d}=DE`]) assert.ok(keysOf(0).includes(k), k);
  assert.ok(!JSON.stringify(calls).includes('Munich'), 'the city is never stored');
  await links({ method: 'GET', query: { v: '1.5.5', p: 'android' }, headers: { ...geo, 'x-vercel-ip-country-region': '<b>' } }, fakeRes());
  assert.ok(!keysOf(1).some((k) => /^(regions|devcountries|instcountries):/.test(k)), 'malformed region, no flag: nothing more');
  await links({ method: 'GET', query: { d: '1' }, headers: geo }, fakeRes());
  assert.deepStrictEqual(keysOf(2).filter((k) => /regions|countries/.test(k)), [], 'direct requests have no place');
}));

test('stats: each day carries its own details, and the main figures survive a failure of the details', async () => {
  const d = links.day(), data = { [`opens:${d}`]: ['android:1.5.5', '4'], [`countries:${d}`]: ['DE', '4'], [`regions:${d}`]: ['DE-BY', '3'],
    [`devcountries:${d}`]: ['DE', '2'], [`instcountries:${d}`]: ['DE', '1'], [`amps:${d}`]: ['VSX-930', '2'] };
  const answer = (cmds) => cmds.map((c) => ({ result: data[c[1]] || [] }));
  await withRedis(answer, async (calls) => {
    const res = fakeRes();
    await stats({ query: { key: 'secret', days: '100' } }, res);
    const { weekday, ...row } = res.body.rows[0];
    assert.deepStrictEqual(row, { day: d, total: 4, counts: { 'android:1.5.5': 4 }, countries: { DE: 4 }, amps: { 'VSX-930': 2 }, regions: { 'DE-BY': 3 }, countryDevices: { DE: 2 }, countryInstalls: { DE: 1 } });
    assert.ok(calls.every((c) => c.length <= 600), 'each request stays within the storage time limit');
  });
  await withRedis((cmds) => { if (cmds[0][1].startsWith('amps:')) throw new Error('slow'); return answer(cmds); }, async () => {
    const res = fakeRes();
    await stats({ query: { key: 'secret', days: '2' } }, res);
    assert.strictEqual(res.code, 200);
    assert.strictEqual(res.body.rows[0].total, 4);
    assert.ok(!('regions' in res.body.rows[0]));
  });
});

test('stats: countries and a weekday x hour heatmap in the requested time zone', () => withRedis((cmds) => cmds.map((c) => {
  const k = c[1];
  if (k === `opens:${links.day()}`) return { result: ['android:1.5.2', '4'] };
  if (k === `hours:${links.day()}`) return { result: ['20', '3', '07', '1'] };
  if (k === `countries:${links.day()}`) return { result: ['FR', '3', 'US', '1'] };
  return { result: [] };
}), async () => {
  const res = fakeRes();
  await stats({ query: { key: 'secret', days: '2', tz: 'UTC' } }, res);
  assert.deepStrictEqual(res.body.countries, { FR: 3, US: 1 });
  const wd = (new Date(`${links.day()}T12:00:00Z`).getUTCDay() + 6) % 7;
  assert.strictEqual(res.body.heatmap[wd][20], 3);
  assert.strictEqual(res.body.heatmap[wd][7], 1);
  const paris = fakeRes();
  await stats({ query: { key: 'secret', days: '2', tz: 'Europe/Paris' } }, paris);
  assert.strictEqual(paris.body.heatmap.flat().reduce((a, b) => a + b, 0), 4, 'same launches, shifted hours');
  const bad = fakeRes();
  await stats({ query: { key: 'secret', days: '2', tz: 'Mars/Olympus' } }, bad);
  assert.strictEqual(bad.body.tz, 'Europe/Paris', 'unknown zone falls back to Paris');
  const txt = fakeRes();
  await stats({ query: { key: 'secret', days: '2', format: 'text', tz: 'UTC' } }, txt);
  assert.match(txt.body, /countries 2d {2}FR=3 {2}US=1/);
  assert.match(txt.body, /heatmap \(UTC time, launches per hour\)\n {5}00 {2}02 {2}04/);
  assert.match(txt.body, /\nMon .*\n.*\nSun .* \d+\n/s);
}));

test('links: receiver model (compatibility study) counted per day and month, not as a launch', () => withRedis(() => [], async (calls) => {
  const d = links.day();
  const res = fakeRes();
  await links({ method: 'GET', query: { v: '1.5.3', p: 'android', amp: 'VSX-LX303', proto: 'eiscp', d: '1', m: '1' }, headers: {} }, res);
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(calls[0].filter((c) => c[0] === 'HINCRBY'), [['HINCRBY', `amps:${d}`, 'VSX-LX303 (eiscp)', 1], ['HINCRBY', `amps:${d.slice(0, 7)}`, 'VSX-LX303 (eiscp)', 1]]);
  await links({ method: 'GET', query: { amp: 'VSX-828', lim: '1', d: '1' }, headers: {} }, fakeRes());
  assert.deepStrictEqual(calls[1].filter((c) => c[0] === 'HINCRBY').map((c) => c[2]), ['VSX-828 (limited)']);
  await links({ method: 'GET', query: { amp: '<script>', d: '1' }, headers: {} }, fakeRes());
  assert.strictEqual(calls.length, 2, 'malformed model: nothing stored');
}));

test('stats: phones per receiver model and month, most used first', () => withRedis((cmds) => cmds.map((c) => {
  if (c[1] === `amps:${links.day().slice(0, 7)}`) return { result: ['SC-LX87', '2', 'VSX-921', '5'] };
  if (c[1] === `opens:${links.day()}`) return { result: ['android:1.5.3', '3'] };
  return { result: [] };
}), async () => {
  const res = fakeRes();
  await stats({ query: { key: 'secret', days: '2' } }, res);
  assert.deepStrictEqual(res.body.amps, [{ month: links.day().slice(0, 7), models: { 'SC-LX87': 2, 'VSX-921': 5 } }]);
  const txt = fakeRes();
  await stats({ query: { key: 'secret', days: '2', format: 'text' } }, txt);
  assert.match(txt.body, /amps \d{4}-\d\d {2}total=7 {2}VSX-921=5 {2}SC-LX87=2/);
}));

test('links: a request without origin (browser tab, crawler) is counted as "direct" but not in the hours and countries of app launches', () => withRedis(() => [{ result: 1 }], async (calls) => {
  await links({ method: 'GET', query: {}, headers: { 'x-vercel-ip-country': 'US' } }, fakeRes());
  const keys = calls[0].map((c) => c[1]);
  assert.ok(keys.includes(`opens:${links.day()}`));
  assert.ok(!keys.some((k) => k.startsWith('hours:') || k.startsWith('countries:')), keys.join(' '));
  await links({ method: 'GET', query: { v: '1.5.3', p: 'android' }, headers: { 'x-vercel-ip-country': 'FR' } }, fakeRes());
  assert.ok(calls[1].some((c) => c[1].startsWith('countries:') && c[2] === 'FR'), 'app launches still are');
}));

test('client detection: an implausible version number is counted as "old" (bounded number of counters)', () => {
  assert.strictEqual(links.clientOf({ v: '999.888.777', p: 'android' }, {}), 'android:old');
  assert.strictEqual(links.clientOf({ v: '12.0.0', p: 'android' }, {}), 'android:old');
  assert.strictEqual(links.clientOf({ v: '1.5.3', p: 'android' }, {}), 'android:1.5.3');
  assert.strictEqual(links.clientOf({ v: '2.10.42', p: 'web' }, {}), 'web:2.10.42');
});

test('stats: the number of days read is capped (one request must stay within the storage time limit)', () => withRedis((cmds) => cmds.map(() => ({ result: [] })), async (calls) => {
  const res = fakeRes();
  await stats({ method: 'GET', query: { key: 'secret', days: '400' } }, res);
  assert.strictEqual(res.code, 200);
  assert.ok(calls[0].length <= 600, `${calls[0].length} commands in one request`);
}));

test('stats: the key is accepted in the Authorization header too', () => withRedis((cmds) => cmds.map(() => ({ result: [] })), async () => {
  const ask = async (req) => { const res = fakeRes(); await stats({ query: {}, ...req }, res); return res.code; };
  assert.strictEqual(await ask({ headers: { authorization: 'Bearer secret' } }), 200);
  assert.strictEqual(await ask({ headers: { authorization: 'Bearer nope' } }), 404);
  assert.strictEqual(await ask({ query: { key: ['secret'] } }), 404);
}));

test('stats: requests without origin ("direct") are shown apart, outside the launch totals', () => withRedis((cmds) => cmds.map((c) => {
  const k = c[1] || '';
  if (k === `opens:${links.day()}`) return { result: ['android:1.5.4', '3', 'direct', '49'] };
  if (k === `devices:${links.day()}`) return { result: ['android:1.5.4', '2', 'direct', '5'] };
  if (k === `installs:${links.day()}`) return { result: ['android:1.5.4', '1', 'direct', '4'] };
  if (k === `devices:${links.day().slice(0, 7)}`) return { result: ['android:1.5.4', '2', 'direct', '5'] };
  return { result: [] };
}), async () => {
  const res = fakeRes();
  await stats({ query: { key: 'secret', days: '1' } }, res);
  assert.deepStrictEqual(res.body.total, { 'android:1.5.4': 3 }, 'launch totals hold app launches only');
  assert.strictEqual(res.body.direct, 49);
  assert.strictEqual(res.body.rows[0].total, 3);
  assert.strictEqual(res.body.rows[0].direct, 49);
  assert.strictEqual(res.body.rows[0].devices, 2);
  assert.strictEqual(res.body.rows[0].installs, 1);
  const txt = fakeRes();
  await stats({ query: { key: 'secret', days: '1', format: 'text' } }, txt);
  assert.match(txt.body, /^total 1d {2}total=3 {2}android:1\.5\.4=3 {2}\(not launches: direct=49\)\n/);
  assert.match(txt.body, /\ndevices \d{4}-\d\d {2}total=2 {2}android:1\.5\.4=2\n/);
  assert.match(txt.body, /\n\d{4}-\d\d-\d\d \w{3} {2}total=3 {2}devices=2 {2}installs=1 {2}android:1\.5\.4=3 {2}\(not launches: direct=49\)\n/);
}));

test('stats: a day with only "direct" requests still shows them', () => withRedis((cmds) => cmds.map((c) => ({ result: c[1] === `opens:${links.day()}` ? ['direct', '7'] : [] })), async () => {
  const txt = fakeRes();
  await stats({ query: { key: 'secret', days: '1', format: 'text' } }, txt);
  assert.match(txt.body, /^total 1d {2}total=0 {2}\(not launches: direct=7\)\n/);
  assert.match(txt.body, /\n\d{4}-\d\d-\d\d \w{3} {2}total=0 {2}\(not launches: direct=7\)\n/);
}));

test('links: the 1.5.6 beta is announced to the published Android versions that can open its page, and to nobody else', async () => {
  const ask = async (query, headers = {}) => { const res = fakeRes(); await links({ method: 'GET', query, headers }, res); return res.body; };
  const file = require('../site/api/_links.json'), Diag = require('../public/journal.js'), Apk = require('../public/update-apk.js');
  const { APP_INFO } = require('../public/version.js');
  for (const v of ['1.5.3', '1.5.4', '1.5.5']) {
    const body = await ask({ v, p: 'android' });
    assert.deepStrictEqual(body.latest, { version: file.beta.version, url: file.beta.url }, v);
    // What the app does with it: a page of the project, not an APK that does not exist
    const offer = Diag.updateOffer(body.latest, { current: v, native: true, repo: APP_INFO.repo, apk: Apk });
    assert.deepStrictEqual(offer, { version: file.beta.version, label: 'Mettre à jour', url: file.beta.url });
  }
  // Older apps ignore the link and would build the address of an APK that is not published
  for (const q of [{ v: '1.5.2', p: 'android' }, { v: '1.5.0', p: 'android' }, { v: '1.5.6', p: 'android' }, { v: '1.5.6', p: 'play' }, { v: '1.5.5', p: 'web' }, { src: 'site' }, {}]) {
    assert.deepStrictEqual((await ask(q)).latest, file.latest, JSON.stringify(q));
  }
  assert.deepStrictEqual((await ask({}, { origin: 'https://localhost' })).latest, file.latest);
  assert.ok(!('beta' in await ask({ v: '1.5.5', p: 'android' })), 'the setting itself is not served');
  assert.strictEqual(file.beta.version, APP_INFO.version, 'never ahead of the code');
});
