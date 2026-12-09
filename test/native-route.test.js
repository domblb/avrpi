'use strict';
// APK : fetch est remplacé pour servir /api/… localement. Les envois vers le site du projet doivent sortir (issue #3).
const test = require('node:test');
const assert = require('node:assert');
const { isLocalApi } = require('../mobile/native/route');
const { APP_INFO } = require('../public/version');

const BASE = 'https://localhost/index.html';   // adresse de la WebView Capacitor

test('appels de l\'appli à elle-même : servis par le moteur local', () => {
  assert.ok(isLocalApi('/api/connect', BASE));
  assert.ok(isLocalApi('https://localhost/api/refresh', BASE));
});

test('adresses extérieures : partent sur le réseau, même sous /api/', () => {
  assert.ok(!isLocalApi(APP_INFO.reports, BASE));
  assert.ok(!isLocalApi(APP_INFO.links, BASE));
  assert.ok(!isLocalApi('https://api.github.com/repos/domblb/avrpi/releases/latest', BASE));
});

test('le reste de l\'appli locale n\'est pas intercepté', () => {
  assert.ok(!isLocalApi('/index.html', BASE));
});
