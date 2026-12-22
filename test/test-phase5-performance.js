'use strict';
const assert = require('assert');
const { PerformanceMonitor } = require('../src/performance-monitor');
const { TelegramStorage } = require('../src/telegram');
const { Engine } = require('../src/engine');

(() => {
  let at = 1000, cpuUser = 0, cpuSystem = 0, mem = { rss: 100, heapUsed: 40, heapTotal: 80, external: 10, arrayBuffers: 5 };
  const cpu = [{ times: { user: 30, nice: 0, sys: 10, idle: 60, irq: 0 } }];
  const osModule = { cpus: () => cpu, totalmem: () => 1000, freemem: () => 400 };
  const processObject = {
    memoryUsage: () => ({ ...mem }),
    cpuUsage: (previous) => {
      if (previous) return { user: cpuUser - previous.user, system: cpuSystem - previous.system };
      return { user: cpuUser, system: cpuSystem };
    },
  };
  const monitor = new PerformanceMonitor({ osModule, processObject, now: () => at, historyLimit: 2 });
  const first = monitor.sample();
  assert.strictEqual(first.appCpuPercent, null, 'CPU is unavailable until a real measurement interval exists');
  at += 1000; cpuUser += 200000; cpu[0].times.user += 20; cpu[0].times.idle += 80; mem.rss = 200;
  const second = monitor.sample();
  assert.strictEqual(second.appCpuPercent, 20, 'process CPU is measured from CPU time over elapsed wall time');
  assert(Math.abs(second.systemCpuPercent - 20) < 0.001, 'system CPU derives from OS CPU times');
  assert.strictEqual(second.peakRssBytes, 200);
  assert.strictEqual(second.systemMemoryUsedPercent, 60);
  at += 1000; monitor.sample();
  assert.strictEqual(monitor.snapshot().history.length, 2, 'history is bounded');

  const tg = new TelegramStorage({ apiId: 1, apiHash: 'b'.repeat(32), session: '' });
  tg.setResourceLimits({ readActive: 1, readBackground: 8, ramCacheBytes: 4 * 1024 * 1024 });
  assert.strictEqual(tg._maxReadActive, 2, 'resource floor avoids choking active reads');
  assert.strictEqual(tg._maxReadBackground, 2, 'background concurrency is bounded');
  assert.strictEqual(tg.readCacheInfo().limit, 4 * 1024 * 1024);
  for (let i = 0; i < 5; i++) tg._guardarCacheRAM(`chunk-${i}`, Buffer.alloc(1024 * 1024));
  assert(tg._readChunkBytes <= 4 * 1024 * 1024);
  assert.strictEqual(tg.readCacheInfo().ramEvictions, 1);
  tg.setResourceLimits({ readActive: 6, readBackground: 0, ramCacheBytes: 8 * 1024 * 1024, prefetchEnabled: false });
  assert.strictEqual(tg._maxReadBackground, 0, 'resource policy can suspend optional background reads');
  assert.strictEqual(tg._prefetchEnabled, false);
  const meta = new TelegramStorage({ apiId: 1, apiHash: 'c'.repeat(32), session: '' });
  meta.setResourceLimits({ messageCacheEntries: 32 });
  for (let i = 0; i < 40; i++) meta._cacheMessage(`message-${i}`, { id: i });
  assert.strictEqual(meta._msgCache.size, 32, 'message metadata LRU stays within its entry budget');
  assert.strictEqual(meta._msgCache.has('message-0'), false, 'oldest metadata is evicted first');
  assert.strictEqual(meta.readCacheInfo().messageLimit, 32);
  let applied;
  const policyEngine = { tg: { setResourceLimits: (limits) => { applied = limits; } }, server: { maxConcurrentUploads: 2 }, _syncThumbnailPolicy() {}, _resourceProfile: () => 'balanced', _resourcePressure: 'normal', _pressureRelaxCount: 0 };
  Engine.prototype._applyResourcePolicy.call(policyEngine, { appCpuPercent: 95, rssBytes: 0, systemMemoryFreeBytes: 4 * 1024 * 1024 * 1024 });
  assert.strictEqual(applied.readActive, 4, 'high CPU pressure reduces new work, not active operations');
  assert.strictEqual(applied.readBackground, 0);
  assert.strictEqual(policyEngine.server.maxConcurrentUploads, 1);
  let lowLimits, lowProfile = 'low-memory', thumbnailStops = 0, thumbnailStarts = 0;
  const thumbnailHelper = { ativo: true, parar() { this.ativo = false; thumbnailStops++; }, iniciar() { this.ativo = true; thumbnailStarts++; } };
  const lowMemoryEngine = { tg: { setResourceLimits: (limits) => { lowLimits = limits; } }, server: { maxConcurrentUploads: 2 }, _syncThumbnailPolicy: Engine.prototype._syncThumbnailPolicy, mounter: { mode: 'rclone' }, miniaturas: thumbnailHelper, config: { miniaturas: true }, _resourceProfile: () => lowProfile, _resourcePressure: 'normal', _pressureRelaxCount: 0 };
  Engine.prototype._applyResourcePolicy.call(lowMemoryEngine, { appCpuPercent: 10, rssBytes: 0, systemMemoryFreeBytes: 4 * 1024 * 1024 * 1024 });
  assert.deepStrictEqual({ readActive: lowLimits.readActive, readBackground: lowLimits.readBackground, ramCacheBytes: lowLimits.ramCacheBytes, messageCacheEntries: lowLimits.messageCacheEntries, prefetchEnabled: lowLimits.prefetchEnabled }, {
    readActive: 2, readBackground: 0, ramCacheBytes: 4 * 1024 * 1024, messageCacheEntries: 64, prefetchEnabled: false,
  }, 'low-memory profile applies bounded per-account RAM caches and disables optional background reads');
  assert.strictEqual(lowMemoryEngine.server.maxConcurrentUploads, 1);
  assert.strictEqual(thumbnailStops, 1, 'low-memory profile pauses optional thumbnail generation');
  lowProfile = 'balanced';
  Engine.prototype._syncThumbnailPolicy.call(lowMemoryEngine);
  assert.strictEqual(thumbnailStarts, 1, 'thumbnail generation resumes when leaving low-memory profile');

  let systemLimits;
  const cpuThumbs = { ativo: true, parar() { this.ativo = false; }, iniciar() { this.ativo = true; } };
  const systemPressureEngine = { tg: { setResourceLimits: (limits) => { systemLimits = limits; } }, server: { maxConcurrentUploads: 2 }, _syncThumbnailPolicy: Engine.prototype._syncThumbnailPolicy, mounter: { mode: 'rclone' }, miniaturas: cpuThumbs, config: { miniaturas: true }, _resourceProfile: () => 'balanced', _resourcePressure: 'normal', _pressureRelaxCount: 0 };
  Engine.prototype._applyResourcePolicy.call(systemPressureEngine, { appCpuPercent: 10, systemCpuPercent: 80, rssBytes: 0, systemMemoryFreeBytes: 4 * 1024 * 1024 * 1024 });
  assert.strictEqual(systemPressureEngine._resourcePressure, 'elevated', 'system CPU pressure is considered even when app CPU is low');
  assert.strictEqual(cpuThumbs.ativo, false, 'measured system pressure pauses optional thumbnail work');
  Engine.prototype._applyResourcePolicy.call(systemPressureEngine, { appCpuPercent: 10, systemCpuPercent: 95, rssBytes: 0, systemMemoryFreeBytes: 4 * 1024 * 1024 * 1024 });
  assert.strictEqual(systemPressureEngine._resourcePressure, 'high');
  assert.strictEqual(systemLimits.readBackground, 0);
  for (let i = 0; i < 3; i++) Engine.prototype._applyResourcePolicy.call(systemPressureEngine, { appCpuPercent: 10, systemCpuPercent: 10, rssBytes: 0, systemMemoryFreeBytes: 4 * 1024 * 1024 * 1024 });
  assert.strictEqual(systemPressureEngine._resourcePressure, 'normal');
  assert.strictEqual(cpuThumbs.ativo, true, 'thumbnail work resumes after system pressure eases');

  for (let i = 0; i < 2; i++) Engine.prototype._applyResourcePolicy.call(policyEngine, { appCpuPercent: 10, rssBytes: 0, systemMemoryFreeBytes: 4 * 1024 * 1024 * 1024 });
  assert.strictEqual(policyEngine._resourcePressure, 'high', 'resource relief waits for sustained low-pressure samples to avoid oscillation');
  Engine.prototype._applyResourcePolicy.call(policyEngine, { appCpuPercent: 10, rssBytes: 0, systemMemoryFreeBytes: 4 * 1024 * 1024 * 1024 });
  assert.strictEqual(policyEngine._resourcePressure, 'normal');
  console.log('Phase 5 system measurement, bounded trends, cache eviction, and safe resource limits passed.');
})();
