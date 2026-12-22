'use strict';
// Local algorithm benchmark only: Telegram GetFile is replaced with an in-process fixture.
// Results measure readRange/cache/scheduler overhead, NOT real Telegram or WinFsp throughput.
const { TelegramStorage } = require('../src/telegram');
const MB = 1024 * 1024;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const time = async (fn) => { const start = process.hrtime.bigint(); const result = await fn(); return { ms: Number(process.hrtime.bigint() - start) / 1e6, result }; };
async function readAll(storage, part, start, end) {
  let bytes = 0;
  for await (const chunk of storage.readRange(part, start, end)) bytes += chunk.length;
  return bytes;
}

(async () => {
  const storage = new TelegramStorage({ apiId: 1, apiHash: 'c'.repeat(32), session: '' });
  const part = { msgId: 9001, size: 64 * MB, chat: { type: 'channel', id: 'fixture', hash: '1' } };
  if (global.gc) global.gc();
  const rssBefore = process.memoryUsage().rss;
  let requests = 0;
  storage._getChunk = async (_part, offset) => { requests++; await delay(2); return Buffer.alloc(MB, Math.floor(offset / MB) % 251); };

  const coldSequential = await time(() => readAll(storage, part, 0, 16 * MB - 1));
  const coldSequentialRequests = requests;
  const warmSequential = await time(() => readAll(storage, part, 0, 16 * MB - 1));
  const warmSequentialRequests = requests - coldSequentialRequests;

  const randomOffsets = [21, 42, 17, 33, 54, 26, 39, 49].map((n) => n * MB + 17);
  const coldRandom = await time(async () => { let bytes = 0; for (const offset of randomOffsets) bytes += await readAll(storage, part, offset, offset + 127); return bytes; });
  const coldRandomRequests = requests - coldSequentialRequests - warmSequentialRequests;
  const warmRandom = await time(async () => { let bytes = 0; for (const offset of randomOffsets) bytes += await readAll(storage, part, offset, offset + 127); return bytes; });
  const warmRandomRequests = requests - coldSequentialRequests - warmSequentialRequests - coldRandomRequests;

  const overlapOffsets = [60, 61, 62, 63].map((n) => n * MB);
  const beforeConcurrent = requests;
  const concurrent = await time(() => Promise.all(overlapOffsets.flatMap((offset) => [
    readAll(storage, part, offset, offset + 4095),
    readAll(storage, part, offset, offset + 4095),
  ])));
  const concurrentRequests = requests - beforeConcurrent;
  const cache = storage.readCacheInfo();
  if (global.gc) global.gc();
  const rssAfter = process.memoryUsage().rss;
  const memory = process.memoryUsage();

  console.log(JSON.stringify({
    benchmark: 'in-process scheduler/cache fixture; 1 MiB chunks; mocked 2 ms GetFile latency; Node ' + process.version,
    coldSequential: { bytes: coldSequential.result, elapsedMs: +coldSequential.ms.toFixed(2), requests: coldSequentialRequests },
    warmSequential: { bytes: warmSequential.result, elapsedMs: +warmSequential.ms.toFixed(2), requests: warmSequentialRequests },
    coldRandom: { bytes: coldRandom.result, elapsedMs: +coldRandom.ms.toFixed(2), requests: coldRandomRequests },
    warmRandom: { bytes: warmRandom.result, elapsedMs: +warmRandom.ms.toFixed(2), requests: warmRandomRequests },
    concurrentDeduplicated: { consumers: 8, bytes: concurrent.result.reduce((sum, bytes) => sum + bytes, 0), elapsedMs: +concurrent.ms.toFixed(2), remoteRequests: concurrentRequests },
    ramCache: { bytes: cache.bytes, limitBytes: cache.limit, chunks: cache.chunks, withinLimit: cache.bytes <= cache.limit },
    memory: { rssBeforeBytes: rssBefore, rssAfterBytes: rssAfter, rssDeltaBytes: rssAfter - rssBefore, externalBytesAfter: memory.external },
    note: 'Mocked GetFile means these figures must not be presented as internet, Telegram, Windows, or WinFsp performance.',
  }, null, 2));
  if (!cache || cache.bytes > cache.limit || warmSequentialRequests !== 0 || warmRandomRequests !== 0 || concurrentRequests !== overlapOffsets.length) process.exitCode = 1;
  await storage.disconnect();
})().catch((error) => { console.error(error); process.exitCode = 1; });
