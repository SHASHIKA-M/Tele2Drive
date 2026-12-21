'use strict';

// Empty profiles created by the Add Account flow are disposable until Telegram login succeeds.
// Preserve linked accounts, encrypted sessions we could not decrypt, and unreadable config files.
function isUnconnectedAccountProfile(raw, loaded = {}, unreadSession = false) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const hasSession = Boolean(loaded.session || raw.session || raw.sessionEnc || unreadSession);
  const hasChannel = Boolean(loaded.channel || raw.channel);
  if (raw.accountLinked === true || hasSession || hasChannel) return false;
  return raw.accountPending === true || Boolean(raw.accountName);
}

module.exports = { isUnconnectedAccountProfile };
