'use strict';
// Google's test robots (Firebase Test Lab, run after each upload to Google Play) recognised by the address blocks Google
// publishes: on 23 December 2026 a robot running 1.5.6 r3 sent two reports although the app asks Android for the
// "firebase.test.lab" setting. The website answers them, but neither counts their launches nor keeps their reports.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const links = require('../site/api/links');
const report = require('../site/api/report');
const { fromTestLab } = require('../site/api/_testlab');
const Diag = require('../public/journal');

const fakeRes = () => {
  const r = { headers: {}, code: 0, body: undefined };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
function withRedis(fn) {
  const calls = [], realFetch = global.fetch;
  Object.assign(process.env, { KV_REST_API_URL: 'https://redis.test', KV_REST_API_TOKEN: 't' });
  global.fetch = async (url, opt) => { const c = JSON.parse(opt.body); calls.push(c); return { ok: true, json: async () => c.map(() => ({ result: 1 })) }; };
  return fn(calls).finally(() => { global.fetch = realFetch; delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN; });
}
const call = async (fn, req) => { const res = fakeRes(); await fn(req, res); return res; };
const robot = { 'x-real-ip': '108.177.6.12', 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'SC' };
const person = { 'x-real-ip': '203.0.113.7', 'x-vercel-ip-country': 'US', 'x-vercel-ip-country-region': 'SC' };
const body = Diag.buildReport({ app: { version: '1.5.6' }, platform: 'play', state: {} });

test('addresses: first and last of a block are the robot, the neighbours are not', () => {
  const at = (ip) => fromTestLab({ 'x-real-ip': ip });
  for (const ip of ['70.32.128.0', '70.32.159.255', '34.68.194.64', '34.68.194.71', '172.217.120.191', '2001:4860:1008::1', '2001:4860:103a:ffff::9', '::ffff:108.177.6.12']) assert.strictEqual(at(ip), true, ip);
  for (const ip of ['70.32.127.255', '70.32.160.0', '34.68.194.63', '34.68.194.72', '172.217.120.192', '2001:4860:1009::1', '203.0.113.7', '74.125.122.33']) assert.strictEqual(at(ip), false, ip);
});

test('address read from x-real-ip, else the first of x-forwarded-for; anything unreadable is a person', () => {
  assert.strictEqual(fromTestLab({ 'x-forwarded-for': '108.177.6.12, 10.0.0.1' }), true);
  assert.strictEqual(fromTestLab({ 'x-forwarded-for': '203.0.113.7, 108.177.6.12' }), false);
  for (const h of [undefined, {}, { 'x-real-ip': '' }, { 'x-real-ip': 'unknown' }, { 'x-real-ip': '108.177.6.999' }, { 'x-real-ip': ['108.177.6.12'] }]) assert.strictEqual(typeof fromTestLab(h), 'boolean');
  assert.strictEqual(fromTestLab({ 'x-real-ip': 'unknown' }), false);
});

test('links: a robot gets the same answer, but neither its launch nor its receiver model is counted', () => withRedis(async (calls) => {
  const query = { v: '1.5.6', p: 'play', d: '1', m: '1', n: '1' };
  const res = await call(links, { method: 'GET', query, headers: robot });
  await call(links, { method: 'GET', query: { ...query, amp: 'VSX-923' }, headers: robot });
  assert.deepStrictEqual(calls, []);
  const other = await call(links, { method: 'GET', query, headers: person });
  assert.strictEqual(res.code, 200);
  assert.deepStrictEqual(res.body, other.body);
  assert.strictEqual(calls.length, 1, 'someone in the same American region is counted');
  await call(links, { method: 'GET', query: { ...query, amp: 'VSX-923' }, headers: person });
  assert.strictEqual(calls.length, 2);
}));

test('report: a robot is refused with 400, which makes the app forget the report, and nothing is stored', () => withRedis(async (calls) => {
  const res = await call(report, { method: 'POST', query: {}, headers: robot, body });
  assert.strictEqual(res.code, 400);
  assert.deepStrictEqual(calls, []);
  const mem = {}, store = { get: (k, d) => mem[k] ?? d, set: (k, v) => { mem[k] = v; } };
  const outbox = Diag.createOutbox({ store, send: async () => { throw new Error(`HTTP ${res.code}`); } });
  assert.deepStrictEqual(await outbox.submit(body), { refused: true });
  const ok = await call(report, { method: 'POST', query: {}, headers: person, body });
  assert.strictEqual(ok.code, 200);
  assert.ok(calls.length > 0);
}));

test('the privacy page says the address is compared, and still not kept', () => {
  const page = fs.readFileSync(path.join(__dirname, '../site/privacy.html'), 'utf8');
  assert.match(page, /compared with the addresses Google publishes for its test devices/);
  assert.match(page, /never stored/);
});
