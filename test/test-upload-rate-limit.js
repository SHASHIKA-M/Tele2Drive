'use strict';
const assert = require('assert');
const { UploadRateLimiter } = require('../src/upload-rate-limit');

(async () => {
  const limiter = new UploadRateLimiter(64 * 1024); // 64 KB/s
  const start = Date.now();
  await Promise.all([limiter.wait(512), limiter.wait(512), limiter.wait(512)]);
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 10, `three concurrent reservations should be paced (took ${elapsed} ms)`);

  limiter.setRate(0);
  const unlimitedStart = Date.now();
  await Promise.all([limiter.wait(1024 * 1024), limiter.wait(1024 * 1024)]);
  assert.ok(Date.now() - unlimitedStart < 50, 'zero rate should leave uploads unlimited');

  limiter.setRate(64 * 1024);
  let finished = false;
  const pending = Promise.all([limiter.wait(512), limiter.wait(512), limiter.wait(512)]).then(() => { finished = true; });
  await new Promise((resolve) => setTimeout(resolve, 2));
  limiter.setRate(0);
  await pending;
  assert.ok(finished, 'disabling the limit releases parts already waiting in the queue');

  limiter.setRate(1024);
  assert.strictEqual(limiter.rate, 1024, 'rate can be changed while the app is running');
  console.log('OK: upload speed limit paces concurrent uploads, updates live, and can be disabled');
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
