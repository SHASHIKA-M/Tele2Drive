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
  const servedChunks = [];
  const first = await read(2 * MB + 4, 2 * MB + 20, { onServedChunk: (chunk) => servedChunks.push(chunk) });
  assert.strictEqual(first.length, 17);
  assert.strictEqual(first[0], 2);
  await read(2 * MB + 40, 2 * MB + 50, { onServedChunk: (chunk) => servedChunks.push(chunk) });
  assert.deepStrictEqual(fetched, [2 * MB], 'a repeated hot offset is served from bounded RAM cache');
  assert.deepStrictEqual(servedChunks, [
    { offset: 2 * MB + 4, bytes: 17, fromCache: false },
    { offset: 2 * MB + 40, bytes: 11, fromCache: true },
  ], 'cache-byte diagnostics count only requested bytes, not the full backing chunk');
  let cacheStats = tg.readCacheInfo();
  assert.strictEqual(cacheStats.remoteBytes, MB, 'remote byte count reflects actual Telegram chunks');
  assert.strictEqual(cacheStats.cacheHits, 1);
  assert.strictEqual(cacheStats.cacheMisses, 1);
  assert(cacheStats.frequentlyAccessedChunks[0] >= 1, 'hot RAM chunks retain bounded access frequency counters');

  let duplicateCalls = 0;
  tg._getChunk = async (_part, offset) => { duplicateCalls++; await sleep(40); return Buffer.alloc(MB, offset / MB); };
  const duplicateReads = await Promise.all([read(4 * MB, 4 * MB + 20), read(4 * MB + 4, 4 * MB + 24)]);
  assert.strictEqual(duplicateCalls, 1, 'simultaneous consumers of one offset share the same Telegram request');
  cacheStats = tg.readCacheInfo();
  assert(cacheStats.deduplicatedRequests >= 1, 'deduplicated in-flight cache requests are measured');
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
  assert(calls <= 5, 'cancellation bounds work to the initial chunk plus at most one four-chunk pipeline');

  const schedule = new TelegramStorage({ apiId: 1, apiHash: 'b'.repeat(32), session: '' });
  for (let i = 0; i < 6; i++) await schedule._adquirirSlotLeitura(null, 'foreground');
  for (let i = 0; i < 2; i++) await schedule._adquirirSlotLeitura(null, 'background');
  const queueOrder = [];
  const queuedBackground = schedule._adquirirSlotLeitura(null, 'background').then(() => queueOrder.push('background'));
  const queuedForeground = schedule._adquirirSlotLeitura(null, 'foreground').then(() => queueOrder.push('foreground'));
  schedule._liberarSlotLeitura('foreground');
  await Promise.resolve();
  assert.deepStrictEqual(queueOrder, ['foreground'], 'active user reads take priority over earlier background prefetch');
  schedule._liberarSlotLeitura('background');
  await Promise.all([queuedBackground, queuedForeground]);
  assert.deepStrictEqual(queueOrder, ['foreground', 'background']);
  for (let i = 0; i < 6; i++) schedule._liberarSlotLeitura('foreground');
  for (let i = 0; i < 2; i++) schedule._liberarSlotLeitura('background');

  let hugeOffsetCalls = 0;
  tg._getChunk = async (_part, offset) => { hugeOffsetCalls++; return Buffer.alloc(MB, (offset / MB) % 256); };
  const hugePart = { msgId: 72, size: Number.MAX_SAFE_INTEGER, chat: { type: 'channel', id: '5', hash: '1' } };
  const hugeIter = tg.readRange(hugePart, 0, Number.MAX_SAFE_INTEGER - 1);
  assert.strictEqual((await hugeIter.next()).value.length, MB, 'extreme file offsets are streamed without allocating a range-sized offset list');
  await hugeIter.return();
  await sleep(10);
  assert(hugeOffsetCalls <= 5, 'lazy range scheduling launches only bounded in-flight chunks');

  tg._readChunks.clear(); tg._readChunkBytes = 0;
  const block = Buffer.alloc(12 * MB);
  tg._guardarCacheRAM('a', block); tg._guardarCacheRAM('b', block); tg._guardarCacheRAM('c', block);
  assert(tg._readChunkBytes <= 32 * MB, 'RAM cache remains under the configured byte bound');
  assert.strictEqual(tg._readChunks.has('a'), false, 'least recently used range was evicted');
  tg._readChunks.clear(); tg._readChunkBytes = 0;
  console.log('OK: repeated random ranges use bounded RAM cache; aborted reads stop scheduling future chunks');
})().catch((e) => { console.error(e); process.exitCode = 1; });
