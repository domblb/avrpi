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
