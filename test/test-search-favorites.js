'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { IndexStore } = require('../src/index-store');
const { Engine } = require('../src/engine');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-search-'));
try {
  const index = new IndexStore(path.join(tmp, 'index.json'));
  index.mkdirp('/Docs');
  index.putFile('/Docs/notes.txt', { size: 10, parts: [] });
  index.putFile('/Docs/other.pdf', { size: 20, parts: [] });
  const engine = Object.create(Engine.prototype);
  engine.index = index;
  engine.config = {};
  engine.saveConfig = () => {};
  engine.setFavorite('/Docs/notes.txt', true);
  assert.strictEqual(engine.searchFiles({ query: 'NOTES' })[0].favorite, true);
  assert.deepStrictEqual(engine.searchFiles({ favoritesOnly: true }).map((x) => x.path), ['/Docs/notes.txt']);
  engine.setFavorite('/Docs/notes.txt', false);
  assert.strictEqual(engine.searchFiles({ favoritesOnly: true }).length, 0);
  assert.throws(() => engine.setFavorite('/missing', true), /File not found/);
  console.log('OK: drive search and local favorites filter by path and toggle correctly');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
