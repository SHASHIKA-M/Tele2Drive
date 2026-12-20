'use strict';
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { IndexStore } = require('../src/index-store');
const { importarConversas } = require('../src/sync');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdfilter-'));
  try {
    const index = new IndexStore(path.join(tmp, 'index.json'));
    const ref = { type: 'self', id: '1' };
    const tg = { async *varrerMidia() {
      yield { msg: { id: 1, date: 100 }, info: { name: 'photo.jpg', mime: 'image/jpeg', size: 100 } };
      yield { msg: { id: 2, date: 101 }, info: { name: 'notes.txt', mime: 'text/plain', size: 100 } };
      yield { msg: { id: 3, date: 102 }, info: { name: 'big.txt', mime: 'text/plain', size: 2 * 1024 * 1024 } };
    } };
    const chat = { title: 'Saved', ref, lastId: 0 };
    const added = await importarConversas(tg, index, [chat], { filter: { categories: ['Documents'], maxSizeMB: 1 } });
    assert.strictEqual(added, 1);
    assert.ok(index.get('/Telegram/Saved/Documents/notes.txt'));
    assert.strictEqual(index.get('/Telegram/Saved/Photos/photo.jpg'), null);
    assert.strictEqual(index.get('/Telegram/Saved/Documents/big.txt'), null);
    assert.strictEqual(chat.lastId, 3);
    console.log('OK: sync category and size filters apply to newly imported files');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
