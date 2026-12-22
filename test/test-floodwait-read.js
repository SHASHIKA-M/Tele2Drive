'use strict';
const assert = require('assert');
const { TelegramStorage } = require('../src/telegram');

function makeStorage(invokeWithSender) {
  const tg = Object.create(TelegramStorage.prototype);
  tg.client = { getSender: async () => ({}), invokeWithSender };
  tg._message = async () => ({});
  tg._localizacao = () => ({ dcId: 1, loc: {} });
  tg._readStats = { cacheHits: 0, cacheMisses: 0, remoteBytes: 0, remoteErrors: 0, floodWaits: 0, floodWaitUntil: 0, samples: [] };
  return tg;
}

(async () => {
  let calls = 0;
  const tg = makeStorage(async () => {
    if (++calls === 1) throw Object.assign(new Error('FLOOD_WAIT_1'), { seconds: 0.04 });
    return { bytes: Buffer.from('ok') };
  });
  const began = Date.now();
  const result = await tg._getChunk({ msgId: 1 }, 0, {});
  assert.strictEqual(result.toString(), 'ok');
  assert.strictEqual(calls, 2, 'one flood wait does not consume a regular retry attempt');
  assert.strictEqual(tg._readStats.floodWaits, 1);
  assert(Date.now() - began >= 30, 'the complete FloodWait is honored');

  let abortedCalls = 0;
  const aborting = makeStorage(async () => {
    abortedCalls++;
    throw new Error('FLOOD_WAIT_10');
  });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 25);
  await assert.rejects(() => aborting._getChunk({ msgId: 2 }, 0, {}, controller.signal), (e) => e.name === 'AbortError');
  assert.strictEqual(abortedCalls, 1, 'disconnect cancels a FloodWait without another Telegram request');
  assert.strictEqual(aborting._readStats.floodWaitUntil, 0, 'cancellation clears the active FloodWait status');

  let transientCalls = 0;
  const transient = makeStorage(async () => {
    if (++transientCalls === 1) throw Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
    return { bytes: Buffer.from('recovered') };
  });
  const oldRandom = Math.random;
  Math.random = () => 0;
  try {
    assert.strictEqual((await transient._getChunk({ msgId: 3 }, 0, {})).toString(), 'recovered');
  } finally { Math.random = oldRandom; }
  assert.strictEqual(transientCalls, 2, 'transient network errors recover with bounded backoff');

  let permanentCalls = 0;
  const permanent = makeStorage(async () => { permanentCalls++; throw new Error('OFFSET_INVALID'); });
  await assert.rejects(() => permanent._getChunk({ msgId: 4 }, 0, {}), /OFFSET_INVALID/);
  assert.strictEqual(permanentCalls, 1, 'permanent Telegram errors are not retried');

  let referenceCalls = 0;
  const refreshed = makeStorage(async () => {
    if (++referenceCalls === 1) throw Object.assign(new Error('FILE_REFERENCE_EXPIRED'), { errorMessage: 'FILE_REFERENCE_EXPIRED' });
    return { bytes: Buffer.from('fresh') };
  });
  const freshness = [];
  refreshed._message = async (_part, fresh) => { freshness.push(!!fresh); return {}; };
  assert.strictEqual((await refreshed._getChunk({ msgId: 5 }, 0, {})).toString(), 'fresh');
  assert.deepStrictEqual(freshness, [false, true], 'expired file references refresh Telegram message metadata before retry');

  const dcIds = [];
  let migrationCalls = 0;
  const migrated = makeStorage(async () => {
    if (++migrationCalls === 1) throw Object.assign(new Error('FILE_MIGRATE_4'), { newDc: 4 });
    return { bytes: Buffer.from('migrated') };
  });
  migrated.client.getSender = async (dcId) => { dcIds.push(dcId); return {}; };
  assert.strictEqual((await migrated._getChunk({ msgId: 6 }, 0, {})).toString(), 'migrated');
  assert.deepStrictEqual(dcIds, [1, 4], 'Telegram data-center migration is retried through the destination DC');
  console.log('OK: FloodWait, transient/permanent errors, expired references, and DC migration recovery behave as expected');
})().catch((e) => { console.error(e); process.exitCode = 1; });
