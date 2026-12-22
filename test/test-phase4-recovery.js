'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { OperationJournal } = require('../src/operation-journal');
const { reconnectDelayMs, isPermanentReconnectError } = require('../src/recovery-policy');
const { Engine, redigirLog, categoriaLog } = require('../src/engine');

(async () => {
  assert.strictEqual(reconnectDelayMs(0, () => 0), 4000);
  assert.strictEqual(reconnectDelayMs(0, () => 1), 6000);
  assert.strictEqual(reconnectDelayMs(100, () => 1), 36000);
  assert.strictEqual(isPermanentReconnectError('API_ID_INVALID'), true);
  assert.strictEqual(isPermanentReconnectError('ETIMEDOUT'), false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tele2drive-phase4-'));
  try {
    const file = path.join(dir, 'journal.json'); let time = 100;
    const journal = new OperationJournal(file, { limit: 2, now: () => time++ });
    journal.beginUpload({ id: 'one', name: 'private filename.txt', size: 3 });
    journal.beginUpload({ id: 'two', name: 'second.txt', size: 10 });
    assert.strictEqual(journal.finish('one', true), true);
    assert.strictEqual(journal.finish('one', false), false, 'terminal transitions are immutable');
    const restarted = new OperationJournal(file, { limit: 2, now: () => time++ });
    assert.strictEqual(restarted.summary().counts.RequiresUserAction, 1, 'interrupted upload never auto-replays');
    assert.strictEqual(restarted.finish('two', false), false, 'recovered operation is not silently completed');
    restarted.beginUpload({ id: 'three', name: 'third.txt', size: 1 });
    assert.strictEqual(restarted.summary().count, 2, 'journal history is bounded');
    assert(!JSON.stringify(restarted.summary()).includes(dir), 'journal does not retain account data-directory paths');
    assert(fs.existsSync(file));
    const corruptFile = path.join(dir, 'corrupt.json'); fs.writeFileSync(corruptFile, '{broken');
    const corrupt = new OperationJournal(corruptFile);
    assert.strictEqual(corrupt.summary().available, false);
    assert.throws(() => corrupt.beginUpload({ id: 'blocked', name: 'x', size: 1 }), /preserved/);
    assert.strictEqual(fs.readFileSync(corruptFile, 'utf8'), '{broken', 'corrupt journal is not overwritten');
    assert(!redigirLog('contact +1 555 123 4567 key ' + 'a'.repeat(90)).includes('+1 555'), 'phone details are redacted from logs');
    assert.strictEqual(categoriaLog('Telegram reconnect attempt'), 'account');
    const engine = new Engine({ dataDir: path.join(dir, 'engine'), config: {}, onState: () => {} });
    for (let i = 0; i < 320; i++) engine.log('event ' + i);
    assert.strictEqual(engine.logEvents.length, 300, 'structured log history is bounded');
    assert.strictEqual(engine.logEvents[0].message, 'event 20');
    clearTimeout(engine._emitT); clearTimeout(engine.index._saveTimer);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  console.log('Phase 4 retry policy and durable journal tests passed.');
})().catch((e) => { console.error(e); process.exitCode = 1; });
