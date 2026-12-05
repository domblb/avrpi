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
}));
