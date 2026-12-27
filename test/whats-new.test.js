'use strict';
// The latest release is announced on the website (top strip, "What's new" section) and at the top of the README.
// These texts are written by hand at each release: the tests fail when the version changes and they were forgotten.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { APP_INFO } = require('../public/version.js');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('website: the top strip and the "What\'s new" section announce the current version', () => {
  const html = read('site', 'index.html');
  const strip = /class="release-bar"[^]*?<strong>AVRpi (\d+\.\d+\.\d+)<\/strong>/.exec(html);
  assert.ok(strip, 'release strip at the top of the page');
  assert.strictEqual(strip[1], APP_INFO.version);
  const section = /id="whatsnew"[^]*?class="release-ver">(\d+\.\d+\.\d+)</.exec(html);
  assert.ok(section, '"What\'s new" section');
  assert.strictEqual(section[1], APP_INFO.version);
  assert.ok(html.includes(`/releases/tag/v${APP_INFO.version}"`), 'link to the release notes of that version');
});

test('README: "What\'s new" starts with the current version', () => {
  const md = read('README.md');
  const m = /## What's new\s+### (\d+\.\d+\.\d+) /.exec(md);
  assert.ok(m, '"What\'s new" section with a version heading');
  assert.strictEqual(m[1], APP_INFO.version);
  // A version is either released on GitHub (APK and release notes) or distributed by Google Play only (beta page):
  // the README must not announce a package or release notes that will never exist.
  const apk = md.includes(`AVRpi-${APP_INFO.version}.apk`), notes = md.includes(`/releases/tag/v${APP_INFO.version})`);
  const section = md.slice(m.index).split(/\n### /)[1];
  assert.ok(apk && notes ? true : !apk && !notes && section.includes('/BETA.md'), 'release links, or the Google Play beta page');
});

test('receivers: every model named on the website list is also in the README table', () => {
  const html = read('site', 'index.html'), md = read('README.md');
  const models = [...html.matchAll(/class="tier-models">([^<]+)</g)].flatMap((m) => m[1].match(/\b(?:VSX|SC)-[A-Z]*\d+\b/g) || []);
  assert.ok(models.length > 40, 'model list found on the website');
  const missing = [...new Set(models)].filter((m) => !md.includes(m));
  assert.deepStrictEqual(missing, []);
});
