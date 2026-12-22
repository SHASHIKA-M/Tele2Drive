'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Miniaturas } = require('../src/miniaturas');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-thumbnail-scope-'));
try {
  const files = Array.from({ length: 180 }, (_, i) => ({
    type: 'file', path: `/folder/photo-${i}.jpg`, size: 1000, mtime: i,
  }));
  const unrelated = { type: 'file', path: '/other/not-opened.png', size: 1000, mtime: 999 };
  const text = { type: 'file', path: '/folder/readme.txt', size: 100, mtime: 1000 };
  const index = { nodes: new Map([...files, unrelated, text].map((n) => [n.path, n])) };
  const thumbs = new Miniaturas({ dir: tmp, index, letra: () => 'T' });

  assert.deepStrictEqual(thumbs._candidatos(), [], 'does not crawl files before a folder is opened');
  thumbs.ativo = true;
  thumbs.priorizar([...files, unrelated, text]);
  const batch = thumbs._candidatos();
  assert.strictEqual(batch.length, 12, 'processes a small bounded batch');
  assert.ok(batch.every((n) => files.includes(n)), 'batch contains only selected visual files');
  assert.strictEqual(thumbs.prioridade.length, 108, 'queue is capped to the 120-item current-folder limit');
  assert.strictEqual(thumbs._candidatos().length, 12, 'subsequent work remains batched');
  thumbs.priorizar([unrelated]);
  assert.deepStrictEqual(thumbs._candidatos().map((n) => n.path), [unrelated.path], 'opening another folder replaces stale queued work');
  thumbs.prioridade = ['/stale/queued.jpg'];
  thumbs.priorizar([]);
  assert.deepStrictEqual(thumbs._candidatos(), [], 'opening a folder with no new thumbnails cancels stale queued work');
  thumbs.parar();
  console.log('OK: thumbnail preparation is folder-scoped and batch-limited');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
