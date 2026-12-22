'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Previas } = require('../src/previas');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tdcache-age-'));
  try {
    const old = path.join(dir, 'old.bin');
    const fresh = path.join(dir, 'fresh.bin');
    fs.writeFileSync(old, Buffer.from('old'));
    fs.writeFileSync(fresh, Buffer.from('fresh'));
    const twoDays = Date.now() - 2 * 86400000;
    fs.utimesSync(old, twoDays / 1000, twoDays / 1000);
    const cache = new Previas(dir, 1024 * 1024, 1);
    await cache.pronto;
    assert.strictEqual(fs.existsSync(old), false);
    assert.strictEqual(fs.existsSync(fresh), true);
    assert.strictEqual(cache.info().arquivos, 1);
    assert.strictEqual(cache.info().expired, 1, 'expired cache-entry count is measured');
    assert.strictEqual(cache.info().expiredBytes, 3, 'expired bytes are measured');
    await cache.setMaxAgeDays(0);
    const small = new Previas(path.join(dir, 'small'), 5, 0);
    await small.pronto;
    await small.gravar('first', 0, Buffer.from('aaaa'));
    await small.gravar('second', 0, Buffer.from('bbbb'));
    assert.strictEqual(small.info().evictions, 1, 'LRU eviction count is measured');
    assert.strictEqual(small.info().evictedBytes, 4);
    small.close(); cache.close();
    console.log('OK: preview cache removes expired files by age and retains recent files');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
