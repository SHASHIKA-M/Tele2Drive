'use strict';
// Optional app lock: a 4-6 digit PIN in front of the Tele2Drive window.
//
// The PIN is never stored. Config keeps a random salt and a scrypt hash, and verification uses a
// constant-time compare. Wrong attempts are throttled in memory (never persisted), so closing and
// reopening the app does not clear a lockout. This protects the window, not the files: when the
// lock is on, the main process refuses every other renderer call, and the drive can be unmounted
// while locked so Windows Explorer cannot read it either.
const crypto = require('crypto');

const PIN_MIN = 4;
const PIN_MAX = 6;
const KEY_LEN = 32;
const SALT_LEN = 16;
const AUTO_LOCK_CHOICES = [0, 1, 5, 15, 30];
const DEFAULT_AUTO_LOCK = 5;
const MAX_ATTEMPTS = 5;
const STEP_MS = 30_000;
const MAX_MS = 30 * 60_000;

function texto(v) { return typeof v === 'string' ? v : v == null ? '' : String(v); }

/** Returns a human error message, or null when the PIN is acceptable. */
function validatePin(pin) {
  const p = texto(pin).trim();
  if (!p) return 'Enter a PIN.';
  if (!/^\d+$/.test(p)) return 'The PIN must contain digits only.';
  if (p.length < PIN_MIN || p.length > PIN_MAX) return `The PIN must have ${PIN_MIN} to ${PIN_MAX} digits.`;
  if (/^(\d)\1+$/.test(p)) return 'Choose a PIN that is not the same digit repeated.';
  if (p === '1234' || p === '12345' || p === '123456' || p === '0000') return 'That PIN is too easy to guess. Choose another one.';
  return null;
}

function hashPin(pin, saltHex) {
  return crypto.scryptSync(texto(pin), Buffer.from(saltHex, 'hex'), KEY_LEN, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
}

/** Creates a fresh salt + hash record for a PIN (throws when the PIN is not acceptable). */
function createPinRecord(pin) {
  const erro = validatePin(pin);
  if (erro) throw new Error(erro);
  const p = texto(pin).trim();
  const salt = crypto.randomBytes(SALT_LEN).toString('hex');
  return { salt, hash: hashPin(p, salt), length: p.length, createdAt: Date.now() };
}

/** Constant-time PIN check against a stored record. */
function verifyPin(record, pin) {
  if (!record || !record.salt || !record.hash) return false;
  const p = texto(pin).trim();
  if (!/^\d+$/.test(p) || p.length < PIN_MIN || p.length > PIN_MAX) return false;
  const esperado = Buffer.from(texto(record.hash), 'hex');
  let obtido;
  try { obtido = Buffer.from(hashPin(p, record.salt), 'hex'); } catch { return false; }
  if (esperado.length !== obtido.length) return false;
  return crypto.timingSafeEqual(esperado, obtido);
}

/**
 * In-memory throttle for wrong PINs: after MAX_ATTEMPTS failures each further failure adds a
 * growing wait (30s, 60s, ... capped at 30 minutes).
 */
class AttemptLimiter {
  constructor({ maxAttempts = MAX_ATTEMPTS, stepMs = STEP_MS, maxMs = MAX_MS, now = () => Date.now() } = {}) {
    this.maxAttempts = maxAttempts;
    this.stepMs = stepMs;
    this.maxMs = maxMs;
    this.now = now;
    this.failures = 0;
    this.blockedUntil = 0;
  }

  /** Milliseconds left before another attempt is allowed (0 = allowed now). */
  retryAfterMs() {
    return Math.max(0, this.blockedUntil - this.now());
  }

  registerFailure() {
    this.failures += 1;
    if (this.failures >= this.maxAttempts) {
      const extra = this.failures - this.maxAttempts;
      const espera = Math.min(this.maxMs, this.stepMs * Math.pow(2, extra));
      this.blockedUntil = this.now() + espera;
    }
    return this.retryAfterMs();
  }

  registerSuccess() {
    this.failures = 0;
    this.blockedUntil = 0;
  }

  get remainingAttempts() {
    return Math.max(0, this.maxAttempts - this.failures);
  }
}

function autoLockMinutes(value, fallback = DEFAULT_AUTO_LOCK) {
  const n = Number(value);
  if (AUTO_LOCK_CHOICES.includes(n)) return n;
  return AUTO_LOCK_CHOICES.includes(fallback) ? fallback : DEFAULT_AUTO_LOCK;
}

/** True when the idle time measured by the OS has reached the configured limit. */
function shouldAutoLock({ enabled, autoLockMinutes: minutes, idleSeconds }) {
  if (!enabled) return false;
  const m = autoLockMinutes(minutes, 0);
  if (!m) return false;
  return Number(idleSeconds) >= m * 60;
}

/** Reads the lock settings from an account config (never returns the hash). */
function readLock(config) {
  const raw = config && config.lock && typeof config.lock === 'object' ? config.lock : {};
  return {
    enabled: raw.enabled === true && typeof raw.salt === 'string' && typeof raw.hash === 'string',
    autoLockMinutes: autoLockMinutes(raw.autoLockMinutes, DEFAULT_AUTO_LOCK),
    unmountWhenLocked: raw.unmountWhenLocked !== false,
    hello: raw.hello === true,
    record: raw.enabled === true && raw.salt && raw.hash ? { salt: raw.salt, hash: raw.hash, length: Number(raw.length) || PIN_MIN } : null,
  };
}

function publicLock(config) {
  const l = readLock(config);
  return { enabled: l.enabled, autoLockMinutes: l.autoLockMinutes, unmountWhenLocked: l.unmountWhenLocked, hello: l.hello };
}

/** Turns the lock on (or replaces the PIN) and keeps the other options. */
function writeLock(config, { pin, autoLockMinutes: minutes, unmountWhenLocked } = {}) {
  const cfg = config || {};
  const atual = readLock(cfg);
  const registro = createPinRecord(pin);
  cfg.lock = {
    enabled: true,
    salt: registro.salt,
    hash: registro.hash,
    length: registro.length,
    autoLockMinutes: minutes === undefined ? atual.autoLockMinutes : autoLockMinutes(minutes),
    unmountWhenLocked: unmountWhenLocked === undefined ? atual.unmountWhenLocked : unmountWhenLocked !== false,
    updatedAt: Date.now(),
  };
  return publicLock(cfg);
}

/** Updates the options without touching the stored PIN. */
function updateLockOptions(config, { autoLockMinutes: minutes, unmountWhenLocked, hello } = {}) {
  const cfg = config || {};
  const l = readLock(cfg);
  if (!l.enabled) throw new Error('App lock is off.');
  if (hello !== undefined) cfg.lock.hello = hello === true;
  cfg.lock.autoLockMinutes = minutes === undefined ? l.autoLockMinutes : autoLockMinutes(minutes);
  if (unmountWhenLocked !== undefined) cfg.lock.unmountWhenLocked = unmountWhenLocked !== false;
  return publicLock(cfg);
}

/**
 * Turns the Windows Hello unlock path on or off. It is an extra way in, never the only one, so the
 * PIN record must already exist; turning Hello off never removes the PIN.
 */
function setHello(config, ativo) {
  const cfg = config || {};
  const l = readLock(cfg);
  if (!l.enabled) throw new Error('Turn on the app lock before using Windows Hello.');
  cfg.lock.hello = ativo === true;
  return publicLock(cfg);
}

function clearLock(config) {
  const cfg = config || {};
  delete cfg.lock;
  return publicLock(cfg);
}

module.exports = {
  PIN_MIN, PIN_MAX, AUTO_LOCK_CHOICES, DEFAULT_AUTO_LOCK, MAX_ATTEMPTS,
  validatePin, createPinRecord, verifyPin, AttemptLimiter,
  autoLockMinutes, shouldAutoLock, readLock, publicLock, writeLock, updateLockOptions, setHello, clearLock,
};
