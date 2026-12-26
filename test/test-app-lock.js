'use strict';
// App lock: PIN rules, scrypt record + constant-time verification, the wrong-PIN throttle and the
// idle auto-lock policy.
const assert = require('assert');
const lock = require('../src/app-lock');

// --- PIN rules -----------------------------------------------------------------------------
assert.strictEqual(lock.validatePin('4821'), null);
assert.match(lock.validatePin(''), /Enter a PIN/);
assert.match(lock.validatePin('12ab'), /digits only/);
assert.match(lock.validatePin('123'), /4 to 6 digits/);
assert.match(lock.validatePin('1234567'), /4 to 6 digits/);
assert.match(lock.validatePin('1111'), /same digit repeated/);
assert.match(lock.validatePin('1234'), /too easy to guess/);
assert.throws(() => lock.createPinRecord('12'), /4 to 6 digits/);

// --- record + verification ----------------------------------------------------------------
const record = lock.createPinRecord('482913');
assert.ok(/^[a-f0-9]{32}$/.test(record.salt));
assert.ok(/^[a-f0-9]{64}$/.test(record.hash));
assert.strictEqual(record.length, 6);
assert.strictEqual(lock.verifyPin(record, '482913'), true);
assert.strictEqual(lock.verifyPin(record, '482914'), false);
assert.strictEqual(lock.verifyPin(record, ' 482913 '), true, 'surrounding spaces are ignored');
assert.strictEqual(lock.verifyPin(record, '48291'), false);
assert.strictEqual(lock.verifyPin(null, '482913'), false);
assert.strictEqual(lock.verifyPin({ salt: record.salt }, '482913'), false);
const outro = lock.createPinRecord('482913');
assert.notStrictEqual(outro.salt, record.salt, 'each PIN gets a fresh salt');
assert.notStrictEqual(outro.hash, record.hash);

// --- wrong-PIN throttle -------------------------------------------------------------------
let agora = 1000;
const limiter = new lock.AttemptLimiter({ now: () => agora });
assert.strictEqual(limiter.remainingAttempts, 5);
for (let i = 0; i < 4; i++) { limiter.registerFailure(); assert.strictEqual(limiter.retryAfterMs(), 0); }
assert.strictEqual(limiter.remainingAttempts, 1);
limiter.registerFailure();                       // 5th failure starts the first wait
assert.ok(limiter.retryAfterMs() > 0);
const primeiraEspera = limiter.retryAfterMs();
limiter.registerFailure();                       // the wait doubles after another failure
assert.ok(limiter.retryAfterMs() > primeiraEspera);
agora += limiter.retryAfterMs() + 1;
assert.strictEqual(limiter.retryAfterMs(), 0, 'the wait expires');
limiter.registerSuccess();
assert.strictEqual(limiter.failures, 0);
assert.strictEqual(limiter.remainingAttempts, 5);

// --- auto-lock policy ---------------------------------------------------------------------
assert.strictEqual(lock.shouldAutoLock({ enabled: true, autoLockMinutes: 5, idleSeconds: 299 }), false);
assert.strictEqual(lock.shouldAutoLock({ enabled: true, autoLockMinutes: 5, idleSeconds: 300 }), true);
assert.strictEqual(lock.shouldAutoLock({ enabled: false, autoLockMinutes: 5, idleSeconds: 9000 }), false);
assert.strictEqual(lock.shouldAutoLock({ enabled: true, autoLockMinutes: 0, idleSeconds: 9000 }), false, '0 means no idle auto-lock');
assert.strictEqual(lock.autoLockMinutes('15'), 15);
assert.strictEqual(lock.autoLockMinutes(7), lock.DEFAULT_AUTO_LOCK, 'unknown values fall back to the default');

// --- config plumbing ----------------------------------------------------------------------
const config = {};
assert.deepStrictEqual(lock.publicLock(config), { enabled: false, autoLockMinutes: lock.DEFAULT_AUTO_LOCK, unmountWhenLocked: true, hello: false });
assert.throws(() => lock.updateLockOptions(config, { autoLockMinutes: 5 }), /App lock is off/);

const on = lock.writeLock(config, { pin: '7391', autoLockMinutes: 15, unmountWhenLocked: false });
assert.deepStrictEqual(on, { enabled: true, autoLockMinutes: 15, unmountWhenLocked: false, hello: false });
// Windows Hello is an extra unlock path, off until the user turns it on (0.19.0).
assert.strictEqual(lock.setHello(config, true).hello, true);
assert.strictEqual(lock.publicLock(config).hello, true);
assert.strictEqual(lock.setHello(config, false).hello, false);
assert.strictEqual(config.lock.enabled, true);
assert.strictEqual(lock.verifyPin(lock.readLock(config).record, '7391'), true);
assert.ok(!JSON.stringify(lock.publicLock(config)).includes('7391'), 'the PIN is never stored in clear text');

const opts = lock.updateLockOptions(config, { unmountWhenLocked: true });
assert.strictEqual(opts.unmountWhenLocked, true);
assert.strictEqual(opts.autoLockMinutes, 15);
assert.strictEqual(lock.verifyPin(lock.readLock(config).record, '7391'), true, 'changing options keeps the PIN');

lock.writeLock(config, { pin: '9182' });
assert.strictEqual(lock.verifyPin(lock.readLock(config).record, '9182'), true);
assert.strictEqual(lock.verifyPin(lock.readLock(config).record, '7391'), false);

assert.deepStrictEqual(lock.clearLock(config).enabled, false);
assert.strictEqual(config.lock, undefined);

console.log('OK: app lock PIN rules, hashing, wrong-PIN throttle, idle policy and config plumbing');
