'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Engine } = require('../src/engine');
const { IndexStore } = require('../src/index-store');

function failTempWrite(fragment, fn) {
  const original = fs.writeFileSync;
  fs.writeFileSync = function (file, ...args) {
    if (String(file).includes(fragment) && String(file).endsWith('.tmp')) {
      throw Object.assign(new Error('simulated atomic write failure'), { code: 'EIO' });
    }
    return original.call(this, file, ...args);
  };
  try { return fn(); } finally { fs.writeFileSync = original; }
}

function bareEngine(dataDir) {
  const engine = Object.create(Engine.prototype);
  Object.assign(engine, {
    dataDir,
    config: { lastBackupMsgId: 7 },
    _backupTimer: null,
    _backingUp: false,
    _fila: Promise.resolve(),
    log: () => {},
    _emit: () => {},
  });
  return engine;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-index-persistence-'));
  try {
    const indexFile = path.join(tmp, 'index.json');
    const index = new IndexStore(indexFile);
    index.putFile('/before.txt', { size: 1, parts: [{ msgId: 1, size: 1 }] });
    index.saveNow();
    const before = fs.readFileSync(indexFile, 'utf8');
    index.putFile('/after.txt', { size: 1, parts: [{ msgId: 2, size: 1 }] });
    assert.throws(() => failTempWrite('index.json', () => index.saveNow()), /simulated atomic write failure/);
    assert.strictEqual(fs.readFileSync(indexFile, 'utf8'), before, 'failed index save preserves the previous complete snapshot');
    assert.deepStrictEqual(fs.readdirSync(tmp).filter((name) => name.includes('index.json.') && name.endsWith('.tmp')), [], 'failed atomic writes clean up temporary files');
    clearTimeout(index._saveTimer);

    const baseEngine = bareEngine(tmp);
    baseEngine._gravarBase({ rev: 1, nodes: [], meta: {} });
    const baseFile = path.join(tmp, 'indice-base.json');
    const baseBefore = fs.readFileSync(baseFile, 'utf8');
    assert.throws(() => failTempWrite('indice-base.json', () => baseEngine._gravarBase({ rev: 2, nodes: [], meta: {} })), /simulated atomic write failure/);
    assert.strictEqual(fs.readFileSync(baseFile, 'utf8'), baseBefore, 'failed merge-base save preserves the previous base');

    const corruptDir = path.join(tmp, 'corrupt-base');
    fs.mkdirSync(corruptDir, { recursive: true });
    const corruptBaseFile = path.join(corruptDir, 'indice-base.json');
    fs.writeFileSync(corruptBaseFile, '{broken');
    const corruptBase = bareEngine(corruptDir);
    assert.throws(() => corruptBase._lerBase(), /corrupt/, 'corrupt merge base fails closed');
    assert.strictEqual(fs.readFileSync(corruptBaseFile, 'utf8'), '{broken', 'corrupt merge base is preserved');
    let corruptReads = 0;
    let corruptWrites = 0;
    corruptBase.index = { rev: 9, toJSON: () => ({ nodes: [], meta: {} }), saveNow: () => {} };
    corruptBase.tg = {
      peer: true,
      findLatestIndex: async () => { corruptReads++; return null; },
      backupIndex: async () => { corruptWrites++; return 42; },
      deleteMessages: async () => {},
    };
    corruptBase._gravarBase = () => {};
    corruptBase.saveConfig = () => {};
    await assert.rejects(corruptBase.backupNow(), /corrupt/);
    await assert.rejects(corruptBase.buscarMudancas(), /corrupt/);
    assert.strictEqual(corruptReads, 0, 'corrupt base blocks remote change reads');
    assert.strictEqual(corruptWrites, 0, 'corrupt base blocks remote index writes');

    const offlineDir = path.join(tmp, 'offline');
    fs.mkdirSync(offlineDir, { recursive: true });
    const offlineIndex = new IndexStore(path.join(offlineDir, 'indice.json'));
    offlineIndex.putFile('/offline.txt', { size: 1, parts: [{ msgId: 1, size: 1 }] });
    offlineIndex.saveNow();
    fs.writeFileSync(path.join(offlineDir, 'indice-base.json'), '{broken');
    const offline = bareEngine(offlineDir);
    offline.index = offlineIndex;
    let offlineRemoteReads = 0;
    offline.tg = { findLatestIndex: async () => { offlineRemoteReads++; return null; } };
    const offlineLogs = [];
    offline.log = (...args) => { offlineLogs.push(args.join(' ')); };
    await offline._loadIndex(false);
    assert.ok(offline.index.get('/offline.txt'), 'local index remains available offline with a corrupt base');
    assert.strictEqual(offlineRemoteReads, 0, 'startup does not attempt automatic remote recovery with a corrupt base');
    assert.ok(offlineLogs.some((line) => line.includes('merge base needs review')), 'corrupt base produces a visible recovery warning');
    clearTimeout(offlineIndex._saveTimer);

    const events = [];
    const json = { app: 'xerife-teledisco', version: 1, rev: 9, nodes: [], meta: {} };
    const ordered = bareEngine(tmp);
    ordered.index = { rev: 9, toJSON: () => json, saveNow: () => { events.push('local'); } };
    ordered.tg = {
      peer: true,
      findLatestIndex: async () => null,
      backupIndex: async () => { events.push('remote'); return 42; },
      deleteMessages: async () => { events.push('delete'); },
    };
    ordered._gravarBase = () => { events.push('base'); };
    ordered.saveConfig = (config) => { events.push('config'); assert.strictEqual(config.lastBackupMsgId, 42); };
    await ordered.backupNow();
    assert.deepStrictEqual(events, ['local', 'remote', 'base', 'config', 'delete'], 'local index and base are durable before the cursor advances');

    let remoteCalls = 0;
    const localFailure = bareEngine(tmp);
    localFailure.index = { rev: 9, toJSON: () => json, saveNow: () => { throw new Error('local save failed'); } };
    localFailure.tg = {
      peer: true,
      findLatestIndex: async () => null,
      backupIndex: async () => { remoteCalls++; return 42; },
      deleteMessages: async () => {},
    };
    localFailure._gravarBase = () => {};
    localFailure.saveConfig = () => {};
    await assert.rejects(localFailure.backupNow(), /local save failed/);
    assert.strictEqual(remoteCalls, 0, 'local persistence failure prevents a Telegram backup write');
    assert.strictEqual(localFailure.config.lastBackupMsgId, 7);

    let configCalls = 0;
    let deleteCalls = 0;
    const baseFailure = bareEngine(tmp);
    baseFailure.index = { rev: 9, toJSON: () => json, saveNow: () => {} };
    baseFailure.tg = {
      peer: true,
      findLatestIndex: async () => null,
      backupIndex: async () => 42,
      deleteMessages: async () => { deleteCalls++; },
    };
    baseFailure._gravarBase = () => { throw new Error('base write failed'); };
    baseFailure.saveConfig = () => { configCalls++; };
    await assert.rejects(baseFailure.backupNow(), /base write failed/);
    assert.strictEqual(baseFailure.config.lastBackupMsgId, 7, 'base failure leaves the old cursor in place');
    assert.strictEqual(configCalls, 0, 'base failure prevents a cursor config write');
    assert.strictEqual(deleteCalls, 0, 'base failure does not delete the prior remote backup');

    let mergeRemoteCalls = 0;
    const mergeFailure = bareEngine(tmp);
    mergeFailure.index = { rev: 9, toJSON: () => json, saveNow: () => {} };
    mergeFailure.tg = {
      peer: true,
      findLatestIndex: async () => ({ msgId: 8, data: json }),
      backupIndex: async () => { mergeRemoteCalls++; return 42; },
      deleteMessages: async () => {},
    };
    mergeFailure._aplicarRemoto = () => { throw new Error('merge persistence failed'); };
    mergeFailure._gravarBase = () => {};
    mergeFailure.saveConfig = () => {};
    await assert.rejects(mergeFailure.backupNow(), /merge persistence failed/);
    assert.strictEqual(mergeRemoteCalls, 0, 'local merge failure aborts rather than overwriting the remote index');

    console.log('OK: atomic index persistence and crash-safe backup cursor ordering');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((error) => { console.error('FAILED:', error); process.exit(1); });
