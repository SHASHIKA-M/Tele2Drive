'use strict';
// Signed loopback preview URLs: <img>/<video>/<iframe> cannot send an Authorization header, so the
// window reads one file through an HMAC of its exact path plus an expiry (Drive upgrade phase 5).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-previa-'));
  const index = new IndexStore(path.join(dir, 'index.json'));
  index.mkdirp('/Shots');
  index.putFile('/Shots/photo.png', { size: 4, parts: [{ msgId: 21, size: 4 }] });
  index.putFile('/Shots/secret.txt', { size: 4, parts: [{ msgId: 22, size: 4 }] });
  const storage = {
    async deleteMessages() {},
    async *readRange(part) {
      const base = part.msgId === 21 ? 0 : 50;
      yield Buffer.from([base, base + 1, base + 2, base + 3]);
    },
  };
  const server = new DriveServer({ index, storage, token: 'preview-token', log: () => {} });
  const port = await server.listen(0);
  const request = (method, pathname, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  const apenasCaminho = (url) => url.replace(`http://127.0.0.1:${port}`, '');

  try {
    await ok('a signed URL reads one file without the WebDAV token', async () => {
      const { url } = server.previewUrl('/Shots/photo.png');
      const r = await request('GET', apenasCaminho(url));
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual([...r.body], [0, 1, 2, 3]);
    });

    await ok('the token still works for ordinary WebDAV requests', async () => {
      const r = await request('GET', '/Shots/photo.png', { Authorization: 'Bearer preview-token' });
      assert.strictEqual(r.status, 200);
      const negado = await request('GET', '/Shots/photo.png');
      assert.strictEqual(negado.status, 401);
    });

    await ok('the signature is bound to the exact path', async () => {
      const { url } = server.previewUrl('/Shots/photo.png');
      const trocado = apenasCaminho(url).replace('/Shots/photo.png', '/Shots/secret.txt');
      const r = await request('GET', trocado);
      assert.strictEqual(r.status, 401, 'a signed image link must not open another file');
    });

    await ok('an expired or edited expiry is refused', async () => {
      const agora = Date.now();
      const { url, expiresAt } = server.previewUrl('/Shots/photo.png', { ttlMs: 60000, agora: () => agora });
      assert.ok(expiresAt > agora);
      const pt = new URL(url).searchParams.get('pt');
      const [exp, sig] = pt.split('.');
      const futuro = `${Number(exp) + 3600}.${sig}`;
      const r = await request('GET', apenasCaminho(url).replace(pt, futuro));
      assert.strictEqual(r.status, 401, 'extending the expiry invalidates the signature');
      const morto = server.previewUrl('/Shots/photo.png', { ttlMs: 1000, agora: () => agora - 120000 });
      assert.strictEqual(await server._previewValido({ url: apenasCaminho(morto.url), method: 'GET' }, '/Shots/photo.png'), false);
    });

    await ok('preview links are read-only and loopback-bound', async () => {
      const { url } = server.previewUrl('/Shots/photo.png');
      for (const method of ['PUT', 'DELETE', 'PROPPATCH', 'MKCOL']) {
        const r = await request(method, apenasCaminho(url), { 'Content-Length': '0' });
        assert.ok(r.status === 401 || r.status === 405, `${method} must not be accepted through a preview link (got ${r.status})`);
      }
      assert.ok(url.startsWith(`http://127.0.0.1:${port}/`));
    });

    await ok('separate servers, separate secrets', async () => {
      const outro = new DriveServer({ index, storage, token: 'preview-token', log: () => {} });
      const { url } = outro.previewUrl('/Shots/photo.png');
      assert.strictEqual(await server._previewValido({ url: apenasCaminho(url), method: 'GET' }, '/Shots/photo.png'), false);
    });

    await ok('a missing or malformed pt parameter is refused', () => {
      assert.strictEqual(server._previewValido({ url: '/Shots/photo.png', method: 'GET' }, '/Shots/photo.png'), false);
      assert.strictEqual(server._previewValido({ url: '/Shots/photo.png?pt=abc', method: 'GET' }, '/Shots/photo.png'), false);
      assert.strictEqual(server._previewValido({ url: '/Shots/photo.png?pt=12.34', method: 'GET' }, '/Shots/photo.png'), false);
    });

    console.log(`\n${n} checks passed`);
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
