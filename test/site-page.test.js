'use strict';
// Website page: what a visitor gets without help from the script or from a third party.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'site', f), 'utf8');
const html = read('index.html'), css = read('style.css'), js = read('main.js');
const latest = JSON.parse(read('api/_links.json')).latest.version;

test('download: every button is a direct link to the APK of the announced version, with or without the script', () => {
  const apk = `https://github.com/domblb/avrpi/releases/download/v${latest}/AVRpi-${latest}.apk`;
  const links = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*data-download/g)].map((m) => m[1]);
  assert.ok(links.length >= 4, `${links.length} download links`);
  for (const href of links) assert.equal(href, apk);
  assert.match(html, new RegExp(`"downloadUrl": "${apk.replace(/[.]/g, '\\.')}"`), 'structured data read by search engines');
});

test('privacy policy: a page of its own, labelled as such, reachable from the site and from the app, with the retention the code applies', () => {
  const policy = read('privacy.html'), app = (f) => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  assert.match(policy, /<title>Privacy policy – AVRpi<\/title>/);
  assert.match(policy, /<h1>Privacy policy<\/h1>/);
  assert.match(html, /<footer class="foot">[\s\S]*<a href="privacy\.html">Privacy policy<\/a>/, 'link in the footer of the home page');
  assert.equal(require('../public/version.js').APP_INFO.privacy, 'https://avrpi.vercel.app/privacy.html');
  assert.match(app('diag.js'), /text: 'Politique de confidentialité', onclick: \(\) => openExternal\(APP_INFO\.privacy\)/, 'button of the About card');
  // The figures promised are the ones the code applies
  const reports = /KEEP_DAYS = (\d+)/.exec(read('api/report.js'))[1], totals = /keep = (\d+) \* 86400/.exec(read('api/links.js'))[1];
  assert.match(policy, new RegExp('Reports are deleted automatically after ' + reports + ' days'));
  assert.match(policy, new RegExp('totals are deleted automatically after ' + totals + ' days'));
  assert.match(policy, /Android APK, Google Play or web/, 'the three platforms the website counts');
  assert.doesNotMatch(policy, /[\w.]+@[\w-]+\.[a-z]{2,}/i, 'no e-mail address on the website');
  assert.doesNotMatch(policy, /<script[^>]+src=/, 'a text page: no script to load, no page-view counter');
});

test('keyboard focus stays visible in the light theme', () => {
  const rule = css.split('\n').find((l) => l.startsWith(':focus-visible'));
  assert.match(rule, /outline: 2px solid var\(--amber-text\)/, 'plain amber on the light background is 1.6:1');
});

test('the demo knob is reachable by assistive technology (an image role hides what is inside)', () => {
  const fascia = html.split('\n').find((l) => l.includes('class="fascia"'));
  assert.doesNotMatch(fascia, /role="img"/);
  assert.match(fascia, /role="group"/);
});

test('phones do not download every screenshot up front: the preload is for the wide layout only', () => {
  assert.match(js, /if \(wide\.matches\) new Image\(\)\.src = /);
  assert.match(js, /const wide = matchMedia\('\(min-width: 901px\)'\)/);
});
