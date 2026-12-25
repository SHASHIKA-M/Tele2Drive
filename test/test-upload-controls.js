'use strict';
const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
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
    const journalEvents = [];
    let msgId = 1;
    let slowUploads = false;
    let diskFull = false;
    let journalWriteFails = false;
    const storage = {
      novoEnvio({ nome }) {
        const chunks = [];
        return {
          escrever: async (b) => { if (diskFull) throw Object.assign(new Error('simulated storage full'), { code: 'ENOSPC' }); if (slowUploads) await new Promise((resolve) => setTimeout(resolve, 15)); chunks.push(Buffer.from(b)); },
          concluir: async () => { const data = Buffer.concat(chunks); uploaded.push({ name: nome, data }); return { msgId: msgId++, size: data.length }; },
          cancelar() {},
        };
      },
      async deleteMessages() {},
    };
    const server = new DriveServer({ index, storage, token: 't', log: () => {}, ganchos: { uploadStarted: (e) => { if (journalWriteFails) throw new Error('simulated journal disk error'); journalEvents.push({ id: e.id, state: 'Running' }); }, transferencia: (e) => { transferEvents.push(e); const op = journalEvents.find((x) => x.id === e.id); if (op) op.state = e.requiresUserAction ? 'RequiresUserAction' : (e.success ? 'Completed' : (e.cancelled ? 'Cancelled' : 'Failed')); } } });
    const port = await server.listen(0);

    server.pauseUploads();
    const pausedRequest = requestPut(port, 'paused.bin', Buffer.alloc(128 * 1024, 1));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.strictEqual(uploaded.length, 0, 'paused upload must not reach storage');
    assert.ok([...server.active.values()].some((x) => x.type === 'enviando'));
    server.resumeUploads();
    assert.strictEqual(await pausedRequest, 201);
    assert.deepStrictEqual(uploaded.map((x) => x.name), ['paused.bin']);
    assert.strictEqual(index.get('/paused.bin').sha256, crypto.createHash('sha256').update(uploaded[0].data).digest('hex'), 'stored checksum matches the uploaded bytes');
    assert.strictEqual(transferEvents.at(-1).success, true);
    assert.strictEqual(server.readPerformanceStats().requests.write.completed, 1, 'WebDAV write telemetry includes successful PUTs');
    assert(Number.isFinite(server.readPerformanceStats().requests.write.averageLatencyMs));
    assert.strictEqual(journalEvents.at(-1).state, 'Completed', 'upload journal hook transitions only after successful index commit');

    server.maxConcurrentUploads = 1;
    slowUploads = true;
    const firstQueuedTest = requestPut(port, 'queue-a.bin', Buffer.alloc(2 * 1024 * 1024, 3));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const secondQueuedTest = requestPut(port, 'queue-b.bin', Buffer.alloc(1024, 4)).catch(() => -1);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const queuedTask = [...server.active.values()].find((x) => x.type === 'queued' && x.name === 'queue-b.bin');
    assert.ok(queuedTask, 'second upload waits in the queue');
    assert.strictEqual(server._activeUploads, 1, 'queue enforces configured upload concurrency');
    assert.strictEqual(server.cancelUpload(queuedTask.id), true, 'queued transfers can be cancelled');
    assert.strictEqual(await secondQueuedTest, -1);
    assert.strictEqual(await firstQueuedTest, 201);
    assert.strictEqual(index.get('/queue-b.bin'), null);
    assert.strictEqual(server._activeUploads, 0, 'upload slots are released after completion or cancellation');
    slowUploads = false;
    assert.strictEqual(await requestPut(port, 'queue-c.bin', Buffer.alloc(16, 5)), 201, 'queue remains usable after cancellation');

    diskFull = true;
    assert.strictEqual(await requestPut(port, 'disk-full.bin', Buffer.alloc(16, 6)), 507, 'storage-full failures use HTTP 507');
    assert.strictEqual(index.get('/disk-full.bin'), null, 'a failed write never creates an index entry');
    assert.strictEqual(journalEvents.at(-1).state, 'Failed', 'failed storage writes remain visibly failed in the journal');
    diskFull = false;

    journalWriteFails = true;
    const beforeJournalFailure = uploaded.length;
    assert.strictEqual(await requestPut(port, 'journal-failure.bin', Buffer.alloc(16, 9)), 500, 'journal persistence failure rejects the write before Telegram upload');
    assert.strictEqual(uploaded.length, beforeJournalFailure, 'no Telegram upload begins without a durable journal entry');
    assert.strictEqual(index.get('/journal-failure.bin'), null);
    journalWriteFails = false;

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
    console.log('OK: uploads are queued with bounded concurrency, checksummed, and cancellable while queued or active');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
