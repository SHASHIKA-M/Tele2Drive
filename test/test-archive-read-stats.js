'use strict';
const assert = require('assert');
const { DriveServer } = require('../src/webdav');
const { TelegramStorage } = require('../src/telegram');

async function test() {
  const drive = new DriveServer({ index: {}, storage: {} });
  drive.beginArchiveReadSession('job-1', ['/games/setup.part01.rar', '/games/setup.part02.rar']);
  const active = drive._track('baixando', 'setup.part01.rar', 1024, null, '/games/setup.part01.rar');
  drive._contarLeituraArquivo(active, 512);
  let stats = drive.archiveReadStats('job-1');
  assert.strictEqual(stats.bytes, 512);
  assert.strictEqual(stats.active, 1);
  drive._recordArchiveReadError(active, new Error('Telegram source unavailable'));
  stats = drive.archiveReadStats('job-1');
  assert.strictEqual(stats.errors.at(-1).message, 'Telegram source unavailable');
  drive._untrack(active);
  assert.strictEqual(drive.archiveReadStats('job-1').active, 0);
  const unrelated = drive._track('baixando', 'other.zip', 512, null, '/games/other.zip');
  drive._contarLeituraArquivo(unrelated, 512);
  assert.strictEqual(drive.archiveReadStats('job-1').bytes, 512, 'unrelated files are excluded');
  drive._untrack(unrelated);

  const storage = Object.create(TelegramStorage.prototype);
  storage._getChunk = async () => Buffer.alloc(8);
  storage._guardarCacheRAM = () => {};
  storage._adquirirSlotLeitura = async () => {};
  storage._liberarSlotLeitura = () => {};
  storage._dedupe = new Map();
  storage._ramCache = new Map();
  storage._readChunks = new Map();
  storage._readChunkInflight = new Map();
  storage._readStats = { cacheHits: 0, cacheMisses: 0, remoteBytes: 0, remoteErrors: 0, floodWaits: 0, floodWaitUntil: 0, samples: [] };
  storage._readQueue = [];
  storage._readActive = 0;
  storage._maxReadActive = 8;
  storage._maxReadQueue = 64;
  storage._getReadState = () => ({ key: 'account-a' });
  const fetched = [];
  for await (const chunk of storage.readRange({ size: 8 }, 0, 7, { onRemoteChunk: (n) => fetched.push(n) })) assert.strictEqual(chunk.length, 8);
  assert.deepStrictEqual(fetched, [8], 'remote-byte callback fires for fetched Telegram chunks');
  console.log('OK: per-job archive stats include only remote source-volume bytes and surface read errors');
}
test().catch((error) => { console.error(error); process.exitCode = 1; });
