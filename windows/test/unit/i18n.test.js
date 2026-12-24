'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { STRINGS } = require('../../src/ui/i18n');

const UI = path.join(__dirname, '../../src/ui');

test('every text exists in all four languages with the same placeholders', () => {
  for (const [key, texts] of Object.entries(STRINGS)) {
    assert.equal(texts.length, 4, key);
    const slots = texts.map((s) => [...s.matchAll(/\{\d\}/g)].map(String).sort().join());
    assert.equal(new Set(slots).size, 1, `${key}: ${slots}`);
  }
});

test('every text the window asks for exists', () => {
  const source = ['app.js', 'screens.js', 'index.html'].map((f) => fs.readFileSync(path.join(UI, f), 'utf8')).join('\n');
  const used = [...source.matchAll(/\bt\(\s*'(\w+)'/g), ...source.matchAll(/data-t(?:itle)?="(\w+)"/g)].map((m) => m[1]);
  assert.ok(used.length > 80);
  assert.deepEqual([...new Set(used)].filter((key) => !(key in STRINGS)), []);
});
