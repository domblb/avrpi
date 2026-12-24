'use strict';
// Préréglages côté serveur Node : logique pure dans presets-core.js, stockage dans un fichier JSON.
const path = require('node:path');
const core = require('./presets-core');
const { createJsonFile } = require('./json-file');

const FILE = process.env.PIONEER_PRESETS || path.join(__dirname, '..', 'presets.json');

const open = (file = FILE, warn = () => {}) => createJsonFile(file, { valid: Array.isArray, empty: () => [], warn });

module.exports = { ...core, open, FILE };
