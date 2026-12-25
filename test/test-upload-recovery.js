'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');
const { Engine } = require('../src/engine');
const { OperationJournal } = require('../src/operation-journal');

const requestPut = (port, name, data, token = 't') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method: 'PUT', path: '/' + name, headers: { Authorization: 'Bearer ' + token, 'Content-Length': data.length } }, (res) => {
    res.resume(); res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject);
  req.end(data);
});

async function withServer(index, storage, ganchos, fn, options = {}) {
  const server = new DriveServer({ index, storage, token: 't', log: () => {}, ganchos, ...options });
  const port = await server.listen(0);
  try { await fn(port, server); } finally {
    await server.close();
    clearTimeout(index._saveTimer);
  }
}

function envelope({ onWrite, onConclude, onCancel } = {}) {
  return {
    escrever: onWrite || (async () => {}),
    concluir: onConclude || (async () => ({ msgId: 1, size: 4 })),
    cancelar: onCancel || (() => {}),
  };
}

async function closeEngine(engine) {
  if (engine.server) await engine.server.close();
  clearInterval(engine._performanceTimer);
  clearTimeout(engine._emitT);
  clearTimeout(engine.index._saveTimer);
  clearTimeout(engine._backupTimer);
  engine._pararTimers();
  await engine.archiveJobs.close();
  engine.miniaturas.parar();
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-upload-recovery-'));
  try {
    // A failed conclusion is uncertain even when no message ID was returned.
    const uncertainIndex = new IndexStore(path.join(tmp, 'uncertain-index.json'));
    let uncertainDeletes = 0;
    let uncertainConclusions = 0;
    const uncertainEvents = [];
    await withServer(uncertainIndex, {
      novoEnvio: () => envelope({ onConclude: async () => { uncertainConclusions++; throw new Error('simulated uncertain Telegram conclusion'); } }),
      deleteMessages: async () => { uncertainDeletes++; },
    }, { transferencia: (event) => uncertainEvents.push(event) }, async (port) => {
      assert.strictEqual(await requestPut(port, 'uncertain.bin', Buffer.alloc(16, 1)), 500);
    });
    assert.strictEqual(uncertainConclusions, 1, 'uncertain send is not automatically replayed');
    assert.strictEqual(uncertainDeletes, 0, 'uncertain remote parts are not automatically deleted');
    assert.strictEqual(uncertainEvents.at(-1).requiresUserAction, true, 'uncertain send requests recovery verification');
    assert.strictEqual(uncertainIndex.get('/uncertain.bin'), null, 'uncertain send does not create an index entry');

    // The first part is confirmed, but the second send may have completed remotely.
    // The old cleanup path would delete that first part and incorrectly report Failed.
    const multipartIndex = new IndexStore(path.join(tmp, 'multipart-index.json'));
    let multipartConclusions = 0;
    let multipartDeletes = 0;
    const multipartEvents = [];
    await withServer(multipartIndex, {
      novoEnvio: () => envelope({ onConclude: async () => {
        multipartConclusions++;
        if (multipartConclusions === 2) throw new Error('second send outcome is unknown');
        return { msgId: 41, size: 4 };
      } }),
      deleteMessages: async () => { multipartDeletes++; },
    }, { transferencia: (event) => multipartEvents.push(event) }, async (port, server) => {
      assert.strictEqual(await requestPut(port, 'multipart.bin', Buffer.alloc(8, 2)), 500);
      assert.strictEqual(server.readPerformanceStats().requests.write.failed, 1);
    }, { partSize: 4 });
    assert.strictEqual(multipartConclusions, 2);
    assert.strictEqual(multipartDeletes, 0, 'confirmed earlier parts are preserved for verification');
    assert.strictEqual(multipartEvents.at(-1).requiresUserAction, true);
    assert.strictEqual(multipartIndex.get('/multipart.bin'), null);

    // A definite pre-send write failure retains the existing compensating cleanup.
    const ordinaryIndex = new IndexStore(path.join(tmp, 'ordinary-index.json'));
    let ordinaryEnvelopes = 0;
    const ordinaryDeletes = [];
    const ordinaryEvents = [];
    await withServer(ordinaryIndex, {
      novoEnvio: () => {
        const number = ++ordinaryEnvelopes;
        return envelope({
          onWrite: async () => { if (number === 2) throw new Error('local write failed'); },
          onConclude: async () => ({ msgId: 50, size: 4 }),
        });
      },
      deleteMessages: async (ids) => { ordinaryDeletes.push(...ids); },
    }, { transferencia: (event) => ordinaryEvents.push(event) }, async (port) => {
      assert.strictEqual(await requestPut(port, 'ordinary.bin', Buffer.alloc(8, 3)), 500);
    }, { partSize: 4 });
    assert.deepStrictEqual(ordinaryDeletes, [50], 'known partial upload is still cleaned up');
    assert.strictEqual(ordinaryEvents.at(-1).requiresUserAction, false);

    // Telegram refuses to delete imported non-channel conversations. A resolved
    // no-op must not be mistaken for successful compensating cleanup.
    const protectedIndex = new IndexStore(path.join(tmp, 'protected-index.json'));
    let protectedEnvelopes = 0;
    let protectedDeletes = 0;
    const protectedEvents = [];
    await withServer(protectedIndex, {
      novoEnvio: () => {
        const number = ++protectedEnvelopes;
        return envelope({
          onWrite: async () => { if (number === 2) throw new Error('write failed in imported conversation'); },
          onConclude: async () => ({ msgId: 55, size: 4 }),
        });
      },
      deleteMessages: async () => { protectedDeletes++; },
    }, {
      canalPara: async () => ({ type: 'chat', id: 'imported-conversation' }),
      transferencia: (event) => protectedEvents.push(event),
    }, async (port) => {
      assert.strictEqual(await requestPut(port, 'protected.bin', Buffer.alloc(8, 4)), 500);
    }, { partSize: 4 });
    assert.strictEqual(protectedDeletes, 0);
    assert.strictEqual(protectedEvents.at(-1).requiresUserAction, true);

    // If compensating deletion itself fails, its remote outcome is also uncertain.
    const cleanupIndex = new IndexStore(path.join(tmp, 'cleanup-index.json'));
    let cleanupEnvelopes = 0;
    const cleanupEvents = [];
    await withServer(cleanupIndex, {
      novoEnvio: () => {
        const number = ++cleanupEnvelopes;
        return envelope({
          onWrite: async () => { if (number === 2) throw new Error('local write failed'); },
          onConclude: async () => ({ msgId: 60, size: 4 }),
        });
      },
      deleteMessages: async () => { throw new Error('cleanup outcome is unknown'); },
    }, { transferencia: (event) => cleanupEvents.push(event) }, async (port) => {
      assert.strictEqual(await requestPut(port, 'cleanup.bin', Buffer.alloc(8, 4)), 500);
    }, { partSize: 4 });
    assert.strictEqual(cleanupEvents.at(-1).requiresUserAction, true);

    // If cancelling the active envelope also fails, do not clean up known parts:
    // the active envelope's remote outcome can no longer be considered definite.
    const cancelIndex = new IndexStore(path.join(tmp, 'cancel-index.json'));
    let cancelEnvelopes = 0;
    let cancelDeletes = 0;
    const cancelEvents = [];
    await withServer(cancelIndex, {
      novoEnvio: () => {
        const number = ++cancelEnvelopes;
        return envelope({
          onWrite: async () => { if (number === 2) throw new Error('write failed before cancellation'); },
          onConclude: async () => ({ msgId: 65, size: 4 }),
          onCancel: () => { if (number === 2) throw new Error('cancellation outcome is unknown'); },
        });
      },
      deleteMessages: async () => { cancelDeletes++; },
    }, { transferencia: (event) => cancelEvents.push(event) }, async (port) => {
      assert.strictEqual(await requestPut(port, 'cancel.bin', Buffer.alloc(8, 5)), 500);
    }, { partSize: 4 });
    assert.strictEqual(cancelDeletes, 0);
    assert.strictEqual(cancelEvents.at(-1).requiresUserAction, true);

    // Folder-channel creation can have a remote effect before its response fails.
    const channelIndex = new IndexStore(path.join(tmp, 'channel-index.json'));
    let channelEnvelopes = 0;
    let channelDeletes = 0;
    const channelEvents = [];
    await withServer(channelIndex, {
      novoEnvio: () => { channelEnvelopes++; throw new Error('should not create an envelope'); },
      deleteMessages: async () => { channelDeletes++; },
    }, {
      canalPara: async () => { throw new Error('channel creation outcome is unknown'); },
      transferencia: (event) => channelEvents.push(event),
    }, async (port) => {
      assert.strictEqual(await requestPut(port, 'channel.bin', Buffer.alloc(16, 5)), 500);
    });
    assert.strictEqual(channelEnvelopes, 0);
    assert.strictEqual(channelDeletes, 0);
    assert.strictEqual(channelEvents.at(-1).requiresUserAction, true);

    // Once all sends are confirmed, a local index failure still needs manual reconciliation.
    const commitIndex = new IndexStore(path.join(tmp, 'commit-index.json'));
    commitIndex.putFile = () => { throw new Error('simulated index commit failure'); };
    let commitConclusions = 0;
    let commitDeletes = 0;
    const commitEvents = [];
    await withServer(commitIndex, {
      novoEnvio: () => envelope({ onConclude: async () => { commitConclusions++; return { msgId: 99, size: 16 }; } }),
      deleteMessages: async () => { commitDeletes++; },
    }, { transferencia: (event) => commitEvents.push(event) }, async (port, server) => {
      assert.strictEqual(await requestPut(port, 'commit.bin', Buffer.alloc(16, 6)), 500);
      assert.strictEqual(server.readPerformanceStats().requests.write.failed, 1, 'post-send failure is not counted as completed');
    });
    assert.strictEqual(commitConclusions, 1);
    assert.strictEqual(commitDeletes, 0, 'post-send index failure does not guess at remote cleanup');
    assert.strictEqual(commitEvents.at(-1).requiresUserAction, true);
    assert.strictEqual(commitEvents.at(-1).success, false);

    // An empty PUT has no Telegram message to reconcile; an index error remains ordinary Failed.
    const emptyIndex = new IndexStore(path.join(tmp, 'empty-index.json'));
    emptyIndex.putFile = () => { throw new Error('empty index failure'); };
    const emptyEvents = [];
    await withServer(emptyIndex, { deleteMessages: async () => { throw new Error('must not delete'); } }, {
      transferencia: (event) => emptyEvents.push(event),
    }, async (port, server) => {
      assert.strictEqual(await requestPut(port, 'empty.bin', Buffer.alloc(0)), 500);
      assert.strictEqual(server.readPerformanceStats().requests.write.failed, 1);
      assert.strictEqual(server.readPerformanceStats().requests.write.completed, 0);
      assert.strictEqual(server.uploadFailures, 1);
    });
    assert.strictEqual(emptyEvents.at(-1).requiresUserAction, false);

    // Exercise the actual Engine hook and persistent account-scoped journal.
    const engineDir = path.join(tmp, 'engine');
    const engine = new Engine({ dataDir: engineDir, config: {}, onState: () => {} });
    let engineDeletes = 0;
    engine.tg = {
      novoEnvio: () => envelope({ onConclude: async () => { throw new Error('engine uncertain send'); } }),
      deleteMessages: async () => { engineDeletes++; },
      preaquecer() {},
    };
    try {
      await engine._startServer();
      assert.strictEqual(await requestPut(engine.server.port, 'engine.bin', Buffer.alloc(4), engine.token), 500);
      assert.strictEqual(engineDeletes, 0);
      assert.strictEqual(engine.operationJournal.summary().counts.RequiresUserAction, 1);
      const persisted = new OperationJournal(path.join(engineDir, 'operations-journal.json'));
      assert.strictEqual(persisted.summary().counts.RequiresUserAction, 1, 'engine hook persists recovery state');
      assert.strictEqual(persisted.summary().recent[0].reason, 'Telegram upload may have completed; verify the channel before retrying.');
      assert(!JSON.stringify(persisted.summary()).includes('engine uncertain send'), 'raw Telegram errors are not journal reasons');

      // The same durable hook must cover a confirmed send followed by an
      // index-commit exception, not just an uncertain Telegram conclusion.
      engine.index.putFile = () => { throw new Error('engine index commit failure'); };
      engine.tg.novoEnvio = () => envelope({ onConclude: async () => ({ msgId: 123, size: 4 }) });
      assert.strictEqual(await requestPut(engine.server.port, 'engine-commit.bin', Buffer.alloc(4), engine.token), 500);
      assert.strictEqual(engineDeletes, 0, 'post-send index failure does not clean up remote parts');
      assert.strictEqual(engine.operationJournal.summary().counts.RequiresUserAction, 2);
      assert.strictEqual(engine.operationJournal.summary().recovery.length, 2, 'review panel can access every retained pending entry');
      const persistedAfterCommit = new OperationJournal(path.join(engineDir, 'operations-journal.json'));
      assert.strictEqual(persistedAfterCommit.summary().counts.RequiresUserAction, 2, 'Engine persists recovery after index-commit failure');
      assert.strictEqual(persistedAfterCommit.summary().recent.at(-1).reason, 'Telegram upload may have completed; verify the channel before retrying.');
      const recoveryId = engine.operationJournal.summary().recent.find((entry) => entry.state === 'RequiresUserAction')?.id;
      assert.ok(recoveryId);
      assert.strictEqual(engine.reviewUpload(recoveryId), true, 'Engine records only the manual review acknowledgement');
      assert.strictEqual(engine.operationJournal.summary().counts.Reviewed, 1);
      assert.strictEqual(engine.operationJournal.summary().counts.RequiresUserAction, 1);
      assert.strictEqual(engine.operationJournal.summary().recovery.length, 1);
      const reviewedPersisted = new OperationJournal(path.join(engineDir, 'operations-journal.json'));
      assert.strictEqual(reviewedPersisted.summary().counts.Reviewed, 1, 'manual review survives restart without replay or deletion');
      assert.strictEqual(engineDeletes, 0);
    } finally {
      await closeEngine(engine);
    }

    // A recovery-transition save failure is visible and fail-closed. The last
    // durable entry is still Running, so a restart must recover it for review.
    const blockedEngineDir = path.join(tmp, 'engine-journal-save-failure');
    const blockedNotifications = [];
    const blockedEngine = new Engine({
      dataDir: blockedEngineDir,
      config: {},
      onState: () => {},
      onTransfer: (info) => blockedNotifications.push(info),
    });
    let blockedDeletes = 0;
    let failRecoverySave = false;
    const blockedJournal = blockedEngine.operationJournal;
    const saveBlockedJournal = blockedJournal._save.bind(blockedJournal);
    blockedJournal._save = function () {
      if (failRecoverySave) {
        failRecoverySave = false;
        this.loadError = 'Journal could not be saved (EIO); upload writes are paused until storage is available.';
        const error = new Error(this.loadError);
        error.code = 'EIO';
        throw error;
      }
      return saveBlockedJournal();
    };
    blockedEngine.tg = {
      novoEnvio: () => envelope({ onConclude: async () => {
        failRecoverySave = true;
        throw new Error('blocked engine uncertain send');
      } }),
      deleteMessages: async () => { blockedDeletes++; },
      preaquecer() {},
    };
    try {
      await blockedEngine._startServer();
      assert.strictEqual(await requestPut(blockedEngine.server.port, 'blocked-engine.bin', Buffer.alloc(4), blockedEngine.token), 500);
      assert.strictEqual(blockedDeletes, 0);
      assert.strictEqual(blockedEngine.operationJournal.summary().available, false, 'save failure pauses later journal writes');
      assert.strictEqual(blockedNotifications.at(-1).requiresUserAction, true, 'journal failure still produces a recovery notification');
      assert.strictEqual(blockedNotifications.at(-1).success, false);
      const blockedPersisted = new OperationJournal(path.join(blockedEngineDir, 'operations-journal.json'));
      assert.strictEqual(blockedPersisted.summary().counts.RequiresUserAction, 1, 'restart recovers the last durable Running entry');
    } finally {
      await closeEngine(blockedEngine);
    }

    console.log('OK: uncertain Telegram writes require verification and are never automatically replayed or deleted');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((error) => { console.error('FAILED:', error); process.exit(1); });
