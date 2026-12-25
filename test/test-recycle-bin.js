'use strict';
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { IndexStore } = require('../src/index-store');
const recycle = require('../src/recycle-bin');
const { mesclarIndices } = require('../src/sync');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tdtrash-'));
try {
  const index = new IndexStore(path.join(tmp, 'index.json'));
  index.mkdirp('/folder');
  const photoHash = 'a'.repeat(64);
  index.putFile('/folder/photo.jpg', { size: 123, parts: [{ msgId: 5, size: 123 }], sha256: photoHash });
  const id = recycle.capture(index, '/folder');
  index.remove('/folder');
  assert.strictEqual(index.get('/folder'), null, 'deleted path leaves the live index');
  assert.ok(index.usedTags().has('tdc:5'), 'trash keeps Telegram messages protected');
  assert.strictEqual(recycle.list(index)[0].files, 1);

  const restored = recycle.restore(index, id);
  assert.strictEqual(restored, '/folder');
  assert.strictEqual(index.get('/folder/photo.jpg').size, 123);
  assert.strictEqual(index.get('/folder/photo.jpg').sha256, photoHash, 'restore preserves file integrity metadata');
  assert.strictEqual(index.usedTags().has('tdc:5'), true);
  assert.strictEqual(recycle.list(index).length, 0);

  index.copy('/folder/photo.jpg', '/folder/copy.jpg');
  const id2 = recycle.capture(index, '/folder/photo.jpg');
  index.remove('/folder/photo.jpg');
  const id3 = recycle.capture(index, '/folder/copy.jpg');
  index.remove('/folder/copy.jpg');
  assert.ok(index.usedTags().has('tdc:5'));
  const emptied = recycle.empty(index, id2);
  assert.strictEqual(emptied.length, 1);
  assert.ok(index.usedTags().has('tdc:5'), 'duplicate trash copy still protects shared message');
  recycle.empty(index, id3);
  assert.strictEqual(index.usedTags().has('tdc:5'), false, 'message released after last trash reference is removed');

  index.putFile('/merge.txt', { size: 1, parts: [{ msgId: 6, size: 1 }] });
  const id4 = recycle.capture(index, '/merge.txt');
  index.remove('/merge.txt');
  const staleRemote = index.toJSON();
  recycle.restore(index, id4);
  const { json: restoredMerge } = mesclarIndices(null, index.toJSON(), staleRemote);
  assert.ok(restoredMerge.nodes.some((n) => n.path === '/merge.txt'), 'restore survives merge with a stale remote copy');
  assert.strictEqual((restoredMerge.meta.recycleBin || []).some((x) => x.id === id4), false);

  index.mkdirp('/linked');
  index.putFile('/linked/file.bin', { size: 2, parts: [{ msgId: 9, size: 2, chat: { type: 'channel', id: '7' }, dono: true }] });
  const linkedId = recycle.capture(index, '/linked', { preserve: true });
  index.remove('/linked');
  assert.deepStrictEqual(recycle.empty(index, linkedId), [], 'linked private-folder messages stay in their channel when trash is emptied');

  const local = index.toJSON();
  const remote = JSON.parse(JSON.stringify(local));
  const { json } = mesclarIndices(null, local, remote);
  assert.deepStrictEqual(json.meta.recycleBin || [], [], 'recycle metadata merges cleanly');
  console.log('OK: Recycle Bin restore, shared-message protection, and merged metadata');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
