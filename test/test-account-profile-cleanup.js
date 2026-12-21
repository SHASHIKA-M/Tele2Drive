'use strict';
const assert = require('assert');
const { isUnconnectedAccountProfile } = require('../src/account-profile');

const legacyPlaceholder = { accountName: 'Account 7', session: '', channel: null };
assert.strictEqual(isUnconnectedAccountProfile(legacyPlaceholder, {}), true, 'cleans up old empty account placeholders');
assert.strictEqual(isUnconnectedAccountProfile({ accountPending: true }, {}), true, 'cleans up a new pending profile');
assert.strictEqual(isUnconnectedAccountProfile({ accountPending: true, sessionEnc: 'encrypted' }, { session: '' }), false, 'preserves encrypted sessions');
assert.strictEqual(isUnconnectedAccountProfile({ accountName: 'Account 2', session: '' }, { session: 'saved-session' }), false, 'preserves saved sessions');
assert.strictEqual(isUnconnectedAccountProfile({ accountName: 'Account 3', channel: { id: 42 } }, {}), false, 'preserves accounts with a channel');
assert.strictEqual(isUnconnectedAccountProfile({ accountLinked: true, accountName: 'Account 4' }, {}), false, 'preserves previously linked accounts after logout');
assert.strictEqual(isUnconnectedAccountProfile(null, {}), false, 'preserves unreadable profile configs');
console.log('OK: abandoned account profiles are removable without deleting linked profiles');
