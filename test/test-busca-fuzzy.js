'use strict';
// Fuzzy drive search: scoring, typo tolerance, inline filters, dropdown filters and the Engine
// integration (favorites still rank first).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const busca = require('../src/busca');
const { IndexStore } = require('../src/index-store');
const { Engine } = require('../src/engine');

const MB = 1024 * 1024;
const agora = Date.UTC(2024, 5, 1);
const dia = 24 * 60 * 60 * 1000;
const nos = [
  { path: '/Docs/final_document_v2.pdf', type: 'file', size: 2 * MB, mtime: agora },
  { path: '/Docs/notes.txt', type: 'file', size: 10, mtime: agora - 3 * dia },
  { path: '/Movies/holiday.mp4', type: 'file', size: 300 * MB, mtime: agora - 40 * dia },
  { path: '/Photos/2023/pic.jpg', type: 'file', size: 700 * 1024, mtime: agora - 400 * dia },
  { path: '/Docs', type: 'dir', size: 0, mtime: agora },
];

// --- scoring ------------------------------------------------------------------------------
const exato = busca.rankear(nos, { query: 'notes.txt', now: agora });
assert.strictEqual(exato.results[0].path, '/Docs/notes.txt');

const prefixo = busca.rankear(nos, { query: 'holi', now: agora });
assert.strictEqual(prefixo.results[0].path, '/Movies/holiday.mp4');

const meio = busca.rankear(nos, { query: 'document', now: agora });
assert.strictEqual(meio.results[0].path, '/Docs/final_document_v2.pdf');

// typo tolerance: the trigram fallback still finds the file
const comErro = busca.rankear(nos, { query: 'documnt', now: agora });
assert.strictEqual(comErro.results[0].path, '/Docs/final_document_v2.pdf');

// a word from a parent folder matches too
const pasta = busca.rankear(nos, { query: 'photos', now: agora });
assert.ok(pasta.results.some((r) => r.path === '/Photos/2023/pic.jpg'));

// nothing matching means nothing returned (no noisy results)
assert.strictEqual(busca.rankear(nos, { query: 'zzzqqq', now: agora }).results.length, 0);

// every token must match something
assert.strictEqual(busca.rankear(nos, { query: 'notes holiday', now: agora }).results.length, 0);
assert.strictEqual(busca.rankear(nos, { query: 'docs notes', now: agora }).results[0].path, '/Docs/notes.txt');

// --- inline filters -----------------------------------------------------------------------
assert.deepStrictEqual(busca.parseQuery('ext:pdf report').ext, 'pdf');
const pdfs = busca.rankear(nos, { query: 'ext:pdf', now: agora });
assert.deepStrictEqual(pdfs.results.map((r) => r.path), ['/Docs/final_document_v2.pdf']);
assert.strictEqual(busca.rankear(nos, { query: 'type:folder', now: agora }).results[0].path, '/Docs');
const grandes = busca.rankear(nos, { query: 'size>100mb', now: agora });
assert.deepStrictEqual(grandes.results.map((r) => r.path), ['/Movies/holiday.mp4']);
const pequenos = busca.rankear(nos, { query: 'size<1mb', now: agora });
assert.deepStrictEqual(pequenos.results.map((r) => r.path).sort(), ['/Docs/notes.txt', '/Photos/2023/pic.jpg']);
const recentes = busca.rankear(nos, { query: 'after:2024-05-01', now: agora });
assert.ok(recentes.results.every((r) => r.mtime >= Date.UTC(2024, 4, 1)));
assert.strictEqual(busca.bytesDe('5mb'), 5 * MB);
assert.strictEqual(busca.bytesDe('1,5gb'), Math.round(1.5 * 1024 * MB));

// --- dropdown filters ---------------------------------------------------------------------
const soPastas = busca.rankear(nos, { kind: 'folders', now: agora });
assert.deepStrictEqual(soPastas.results.map((r) => r.path), ['/Docs']);
const soArquivos = busca.rankear(nos, { kind: 'files', now: agora });
assert.ok(soArquivos.results.every((r) => r.type === 'file'));
const grandesDrop = busca.rankear(nos, { sizeRange: 'large', now: agora });
assert.deepStrictEqual(grandesDrop.results.map((r) => r.path), ['/Movies/holiday.mp4']);
const medios = busca.rankear(nos, { sizeRange: 'medium', now: agora });
assert.deepStrictEqual(medios.results.map((r) => r.path), ['/Docs/final_document_v2.pdf']);
const ultimaSemana = busca.rankear(nos, { dateRange: '7d', now: agora });
assert.deepStrictEqual(ultimaSemana.results.map((r) => r.path), ['/Docs', '/Docs/final_document_v2.pdf', '/Docs/notes.txt']);

// limit + total
const limitado = busca.rankear(nos, { query: 'o', limit: 2, now: agora });
assert.strictEqual(limitado.results.length, 2);
assert.ok(limitado.total >= 2);

// --- Engine integration -------------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-fuzzy-'));
try {
  const index = new IndexStore(path.join(tmp, 'index.json'));
  index.mkdirp('/Docs');
  index.mkdirp('/Movies');
  index.putFile('/Docs/final_document_v2.pdf', { size: 2 * MB, parts: [] });
  index.putFile('/Docs/notes.txt', { size: 10, parts: [] });
  index.putFile('/Movies/holiday.mp4', { size: 300 * MB, parts: [] });
  const engine = Object.create(Engine.prototype);
  engine.index = index;
  engine.config = {};
  engine.saveConfig = () => {};

  assert.strictEqual(engine.searchFiles({ query: 'documnt' })[0].path, '/Docs/final_document_v2.pdf');
  assert.strictEqual(engine.searchFiles({ query: 'holiday' })[0].type, 'file');
  assert.deepStrictEqual(engine.searchFiles({ query: 'type:folder' }).map((r) => r.path), ['/Docs', '/Movies']);

  engine.setFavorite('/Docs/notes.txt', true);
  const favoritos = engine.searchFiles({ query: 'notes' });
  assert.strictEqual(favoritos[0].favorite, true);
  assert.deepStrictEqual(engine.searchFiles({ favoritesOnly: true }).map((r) => r.path), ['/Docs/notes.txt']);
  assert.ok(engine.searchFiles({ sizeRange: 'large' }).every((r) => r.path === '/Movies/holiday.mp4'));
  assert.strictEqual(engine.searchFiles({ query: 'nothing-matches-this' }).length, 0);
  assert.throws(() => engine.setFavorite('/missing', true), /File not found/);
  console.log('OK: fuzzy search scoring, typo tolerance, inline/dropdown filters and Engine parity');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
