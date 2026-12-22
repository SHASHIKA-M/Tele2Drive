'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Local, account-scoped evidence journal. Interrupted Telegram writes are never replayed automatically.
class OperationJournal {
  constructor(file, { limit = 500, now = Date.now } = {}) {
    this.file = file; this.limit = limit; this.now = now; this.operations = []; this.loadError = null;
    this.load();
    let recovered = 0;
    for (const op of this.operations) if (['Pending', 'Running', 'Committing'].includes(op.state)) {
      op.state = 'RequiresUserAction'; op.updatedAt = this.now(); op.reason = 'Interrupted by application shutdown; remote outcome requires verification.'; recovered++;
    }
    if (recovered) {
      try { this._save(); }
      catch (e) { this.loadError = `Interrupted journal entries could not be persisted (${e.code || 'write error'}); upload writes are paused until storage is available.`; }
    }
  }
  load() {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (v && v.version === 1 && Array.isArray(v.operations)) this.operations = v.operations.slice(-this.limit).filter((x) => x && typeof x.id === 'string' && typeof x.state === 'string');
      else if (fs.existsSync(this.file)) this.loadError = 'Journal format is unsupported or invalid; existing file preserved and upload writes are paused until reviewed.';
    } catch (e) {
      if (fs.existsSync(this.file)) this.loadError = `Journal could not be read (${e.code || 'parse error'}). Existing file preserved; upload writes are paused until it is reviewed.`;
    }
  }
  _save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, operations: this.operations.slice(-this.limit) }), { mode: 0o600 });
    const fd = fs.openSync(tmp, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, this.file);
  }
  beginUpload({ id, name, size }) {
    if (this.loadError) throw new Error(this.loadError);
    const op = { id: String(id || crypto.randomUUID()), type: 'telegram-upload', name: path.basename(String(name || 'file')).slice(0, 120), size: Number.isFinite(size) && size >= 0 ? size : null, state: 'Running', createdAt: this.now(), updatedAt: this.now() };
    this.operations.push(op); this.operations = this.operations.slice(-this.limit); this._save(); return op.id;
  }
  finish(id, success, { cancelled = false } = {}) {
    const op = this.operations.findLast ? this.operations.findLast((x) => x.id === String(id)) : [...this.operations].reverse().find((x) => x.id === String(id));
    if (!op || op.state !== 'Running') return false;
    op.state = success ? 'Completed' : (cancelled ? 'Cancelled' : 'Failed'); op.updatedAt = this.now(); this._save(); return true;
  }
  summary() {
    const counts = {}; for (const op of this.operations) counts[op.state] = (counts[op.state] || 0) + 1;
    return { count: this.operations.length, counts, available: !this.loadError, warning: this.loadError, recent: this.operations.slice(-20).map(({ id, type, name, size, state, createdAt, updatedAt, reason }) => ({ id, type, name, size, state, createdAt, updatedAt, ...(reason ? { reason } : {}) })) };
  }
}
module.exports = { OperationJournal };
