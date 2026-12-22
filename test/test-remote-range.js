'use strict';
const assert = require('assert');
const { TelegramStorage } = require('../src/telegram');
const MB = 1024 * 1024;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const tg = new TelegramStorage({ apiId: 1, apiHash: 'a'.repeat(32), session: '' });
  const part = { msgId: 71, size: 8 * MB, chat: { type: 'channel', id: '5', hash: '1' } };
  const fetched = [];
  tg._getChunk = async (_part, offset) => { fetched.push(offset); return Buffer.alloc(MB, offset / MB); };
  const read = async (start, end, opts) => {
    const out = [];
    for await (const chunk of tg.readRange(part, start, end, opts)) out.push(chunk);
    return Buffer.concat(out);
  };
  const first = await read(2 * MB + 4, 2 * MB + 20);
  assert.strictEqual(first.length, 17);
  assert.strictEqual(first[0], 2);
  await read(2 * MB + 40, 2 * MB + 50);
  assert.deepStrictEqual(fetched, [2 * MB], 'a repeated hot offset is served from bounded RAM cache');

  let duplicateCalls = 0;
  tg._getChunk = async (_part, offset) => { duplicateCalls++; await sleep(40); return Buffer.alloc(MB, offset / MB); };
  const duplicateReads = await Promise.all([read(4 * MB, 4 * MB + 20), read(4 * MB + 4, 4 * MB + 24)]);
  assert.strictEqual(duplicateCalls, 1, 'simultaneous consumers of one offset share the same Telegram request');
  assert.strictEqual(duplicateReads[0][0], duplicateReads[1][0]);

  const ctrl = new AbortController();
  let calls = 0;
  tg._getChunk = async (_part, _offset, _state, signal) => {
    calls++;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 80);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(Object.assign(new Error('cancelled'), { code: 'ABORT_ERR' })); }, { once: true });
    });
    return Buffer.alloc(MB, 9);
  };
  const it = tg.readRange(part, 0, 5 * MB - 1, { signal: ctrl.signal });
  const firstChunk = await it.next();
  assert.strictEqual(firstChunk.value.length, MB);
  ctrl.abort();
  await assert.rejects(() => it.next(), (e) => e.code === 'ABORT_ERR');
  await sleep(20);
  assert.strictEqual(calls, 2, 'cancellation prevents launching additional range requests');

  tg._readChunks.clear(); tg._readChunkBytes = 0;
  const block = Buffer.alloc(12 * MB);
  tg._guardarCacheRAM('a', block); tg._guardarCacheRAM('b', block); tg._guardarCacheRAM('c', block);
  assert(tg._readChunkBytes <= 32 * MB, 'RAM cache remains under the configured byte bound');
  assert.strictEqual(tg._readChunks.has('a'), false, 'least recently used range was evicted');
  tg._readChunks.clear(); tg._readChunkBytes = 0;
  console.log('OK: repeated random ranges use bounded RAM cache; aborted reads stop scheduling future chunks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
