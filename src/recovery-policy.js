'use strict';
function reconnectDelayMs(attempt, random = Math.random) {
  const n = Math.max(0, Number.isFinite(Number(attempt)) ? Math.floor(Number(attempt)) : 0);
  const base = Math.min(5000 * (2 ** Math.min(n, 6)), 30000);
  const sample = random();
  const jitter = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0.5;
  return Math.round(base * (0.8 + jitter * 0.4));
}
function isPermanentReconnectError(message) {
  return /API_ID_INVALID|API_HASH_INVALID|AUTH_KEY_UNREGISTERED|SESSION_REVOKED|USER_DEACTIVATED|PHONE_NUMBER_BANNED/i.test(String(message || ''));
}
module.exports = { reconnectDelayMs, isPermanentReconnectError };
