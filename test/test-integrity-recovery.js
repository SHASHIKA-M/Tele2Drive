'use strict';
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Engine } = require('../src/engine');
const { IndexStore } = require('../src/index-store');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-integrity-'));
  try {
    const index = new IndexStore(path.join(tmp, 'index.json'));
    const good = Buffer.from('integrity sample');
    const bad = Buffer.from('corrupted sample');
    const missing = Buffer.from('missing sample');
    index.putFile('/good.txt', { size: good.length, parts: [{ msgId: 1, size: good.length }], sha256: crypto.createHash('sha256').update(good).digest('hex') });
    index.putFile('/bad.txt', { size: bad.length, parts: [{ msgId: 2, size: bad.length }], sha256: crypto.createHash('sha256').update(Buffer.from('original')).digest('hex') });
    index.putFile('/missing.txt', { size: missing.length, parts: [{ msgId: 3, size: missing.length }], sha256: crypto.createHash('sha256').update(missing).digest('hex') });
    index.putFile('/legacy.txt', { size: 4, parts: [{ msgId: 4, size: 4 }] });

    const engine = Object.create(Engine.prototype);
    engine.index = index;
    engine.dataDir = tmp;
    engine.config = {};
    engine.tg = { async *readRange(part) {
      if (part.msgId === 3) throw new Error('MESSAGE_ID_INVALID');
      yield part.msgId === 1 ? good : part.msgId === 2 ? bad : Buffer.from('old!');
    } };
    engine._integrityCheck = null;
    engine._integrityBusy = false;
    engine._emit = () => {};
    engine.log = () => {};

    const report = await engine.verifyIntegrity();
    assert.deepStrictEqual({ verified: report.verified, legacy: report.legacy, missing: report.missing, mismatched: report.mismatched, errors: report.errors },
      { verified: 1, legacy: 1, missing: 1, mismatched: 1, errors: 0 });
    assert.ok(report.issues.some((x) => x.path === '/bad.txt' && x.status === 'checksum mismatch'));
    assert.ok(report.issues.some((x) => x.path === '/missing.txt' && x.status === 'missing from Telegram'));

    const backup = new IndexStore(path.join(tmp, 'backup.json'));
    backup.mkdirp('/Recovered', true);
    backup.putFile('/Recovered/keep.txt', { size: 5, parts: [{ msgId: 10, size: 5 }] });
    const importResult = engine.importIndexBackup(backup.toJSON());
    assert.ok(index.get('/Recovered/keep.txt'), 'backup entries are merged into the current index');
    assert.strictEqual(importResult.files, 5);
    assert.throws(() => engine.importIndexBackup({ nodes: [] }), /supported Tele2Drive index backup/);

    clearTimeout(index._saveTimer);
    clearTimeout(backup._saveTimer);
    console.log('OK: integrity verification and safe index-backup merge');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
