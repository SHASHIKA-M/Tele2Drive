'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Previas } = require('../src/previas');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-cache-integrity-'));
  let cache;
  try {
    cache = new Previas(dir, 1024, 0);
    await cache.pronto;
    const payload = Buffer.from('valid bytes');
    await Promise.all([cache.gravar('file', 0, payload), cache.gravar('file', 0, payload)]);
    assert.strictEqual(cache.info().arquivos, 1, 'concurrent cache writers converge on a single entry');
    const [a, b] = await Promise.all([cache.ler('file', 0, payload.length), cache.ler('file', 0, payload.length)]);
    assert.deepStrictEqual(a, payload);
    assert.deepStrictEqual(b, payload);
    const entry = path.join(dir, cache._nome('file', 0));
    assert(fs.existsSync(entry + '.sha256'), 'writes persist a digest for subsequent integrity verification');

    fs.writeFileSync(entry, Buffer.from('xxxxx bytes'));
    assert.strictEqual(await cache.ler('file', 0, payload.length), null, 'same-length cache corruption is rejected by its digest');
    assert.strictEqual(cache.info().corrupt, 1);
    assert.strictEqual(fs.existsSync(entry), false, 'corrupt disposable cache data is removed');

    await cache.gravar('legacy', 0, Buffer.from('old'));
    const legacyPath = path.join(dir, cache._nome('legacy', 0));
    await fs.promises.rm(legacyPath + '.sha256');
    cache.close();
    cache = new Previas(dir, 1024, 0);
    await cache.pronto;
    assert.deepStrictEqual(await cache.ler('legacy', 0, 3), Buffer.from('old'));
    assert(fs.existsSync(legacyPath + '.sha256'), 'legacy cache entries gain a digest on first valid read');

    const pinDir = path.join(dir, 'pin-test');
    const pinCache = new Previas(pinDir, 10, 0);
    await pinCache.pronto;
    await pinCache.gravar('pinned', 0, Buffer.from('123456'));
    const pinnedName = path.join(pinDir, pinCache._nome('pinned', 0));
    let releaseRead;
    const readGate = new Promise((resolve) => { releaseRead = resolve; });
    const originalReadFile = fs.promises.readFile;
    fs.promises.readFile = async (file, ...args) => {
      if (file === pinnedName) await readGate;
      return originalReadFile.call(fs.promises, file, ...args);
    };
    try {
      const activeRead = pinCache.ler('pinned', 0, 6);
      await Promise.resolve();
      await Promise.resolve();
      assert(pinCache._reads.has(path.basename(pinnedName)), 'in-flight cache read is pinned');
      await pinCache.gravar('eviction-candidate', 0, Buffer.from('abcdef'));
      assert(pinCache.itens.has(path.basename(pinnedName)), 'size eviction leaves the active read intact');
      assert(!pinCache.itens.has(pinCache._nome('eviction-candidate', 0)), 'an unpinned entry is evicted to respect the limit');
      releaseRead();
      assert.deepStrictEqual(await activeRead, Buffer.from('123456'));
    } finally {
      releaseRead();
      fs.promises.readFile = originalReadFile;
      pinCache.close();
    }
    console.log('OK: disk cache writes deduplicate, verify checksums, pin active reads, and retain compatibility');
  } finally {
    if (cache) cache.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
