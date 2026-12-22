'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-webdav-abort-'));
  const index = new IndexStore(path.join(dir, 'index.json'));
  index.mkdirp('/media');
  index.putFile('/media/long.bin', { size: 1024 * 1024, parts: [{ msgId: 1, size: 1024 * 1024 }] });
  let observedAbort;
  const aborted = new Promise((resolve) => { observedAbort = resolve; });
  const storage = {
    async *readRange(_part, _start, _end, { signal }) {
      yield Buffer.alloc(4096, 1);
      await new Promise((resolve) => signal.addEventListener('abort', () => { observedAbort(); resolve(); }, { once: true }));
    },
  };
  const server = new DriveServer({ index, storage, token: 'archive-test-token' });
  const port = await server.listen(0);
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      let timer;
      const finish = (err) => { clearTimeout(timer); err ? reject(err) : resolve(); };
      const req = http.get({ host: '127.0.0.1', port, path: '/media/long.bin', headers: { Authorization: 'Bearer archive-test-token' } }, (res) => {
        res.once('data', () => req.destroy());
        res.once('close', () => finish());
      });
      timer = setTimeout(() => { req.destroy(); finish(new Error('Timed out waiting for the HTTP client to close')); }, 3000);
      req.once('error', (e) => e.code === 'ECONNRESET' ? finish() : finish(e));
    });
    await Promise.race([aborted, new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('WebDAV did not abort the remote range reader')), 1500); })]);
    console.log('OK: closing a WebDAV client propagates cancellation to the remote range reader');
  } finally {
    clearTimeout(timeout);
    await server.close();
    clearTimeout(index._saveTimer);
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
