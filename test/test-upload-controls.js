'use strict';
const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-upload-controls-'));
const requestPut = (port, name, data) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method: 'PUT', path: '/' + name, headers: { Authorization: 'Bearer t', 'Content-Length': data.length } }, (res) => {
    res.resume(); res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject);
  req.end(data);
});

(async () => {
  try {
    const index = new IndexStore(path.join(tmp, 'index.json'));
    const uploaded = [];
    const transferEvents = [];
    let msgId = 1;
    const storage = {
      novoEnvio({ nome }) {
        const chunks = [];
        return {
          escrever: async (b) => { chunks.push(Buffer.from(b)); },
          concluir: async () => { uploaded.push(nome); return { msgId: msgId++, size: Buffer.concat(chunks).length }; },
          cancelar() {},
        };
      },
      async deleteMessages() {},
    };
    const server = new DriveServer({ index, storage, token: 't', log: () => {}, ganchos: { transferencia: (e) => transferEvents.push(e) } });
    const port = await server.listen(0);

    server.pauseUploads();
    const pausedRequest = requestPut(port, 'paused.bin', Buffer.alloc(128 * 1024, 1));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.strictEqual(uploaded.length, 0, 'paused upload must not reach storage');
    assert.ok([...server.active.values()].some((x) => x.type === 'enviando'));
    server.resumeUploads();
    assert.strictEqual(await pausedRequest, 201);
    assert.deepStrictEqual(uploaded, ['paused.bin']);
    assert.strictEqual(transferEvents.at(-1).success, true);

    server.pauseUploads();
    const cancelledRequest = requestPut(port, 'cancelled.bin', Buffer.alloc(256 * 1024, 2)).catch(() => -1);
    await new Promise((resolve) => setTimeout(resolve, 60));
    const active = [...server.active.values()].find((x) => x.type === 'enviando' && x.name === 'cancelled.bin');
    assert.ok(active, 'cancel target should be active');
    assert.strictEqual(server.cancelUpload(active.id), true);
    await cancelledRequest;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.strictEqual(index.get('/cancelled.bin'), null);
    assert.strictEqual(transferEvents.at(-1).cancelled, true);

    await server.close();
    console.log('OK: active uploads can be paused, resumed and cancelled with completion events');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
