'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RECOVERY_REASON = 'Interrupted by application shutdown; remote outcome requires verification.';

// Local, account-scoped evidence journal. Interrupted Telegram writes are never replayed automatically.
// Reviewed is a manual acknowledgement only, never a claim of remote upload success.
class OperationJournal {
  constructor(file, { limit = 500, now = Date.now } = {}) {
    this.file = file;
    const numericLimit = Number(limit);
    this.limit = Number.isFinite(numericLimit) ? Math.max(1, Math.floor(numericLimit)) : 500;
    this.now = now; this.operations = []; this.loadError = null;
    this.load();
    let recovered = 0;
    for (const op of this.operations) if (['Pending', 'Running', 'Committing'].includes(op.state)) {
      op.state = 'RequiresUserAction'; op.updatedAt = this.now(); op.reason = RECOVERY_REASON; recovered++;
    }
    if (recovered) {
      try { this._save(); }
      catch (e) {
        // _save records a blocking error. The original active entries remain on disk and will be
        // recovered again on the next start; no remote write is replayed here.
      }
    }
  }
  load() {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!v || v.version !== 1 || !Array.isArray(v.operations)) throw new Error('Unsupported journal format.');
      const loaded = v.operations.map((op) => {
        if (!op || typeof op !== 'object' || Array.isArray(op)
          || typeof op.id !== 'string' || op.id.length === 0
          || typeof op.state !== 'string' || op.state.length === 0) {
          throw new Error('Invalid journal operation.');
        }
        return op;
      });
      this.operations = loaded.slice(-this.limit);
    } catch (e) {
      this.operations = [];
      if (fs.existsSync(this.file)) {
        this.loadError = `Journal could not be read or validated (${e.code || 'invalid format'}). Existing file preserved; upload writes are paused until it is reviewed.`;
      }
    }
  }
  _save() {
    let tmp = null;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      tmp = `${this.file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, operations: this.operations.slice(-this.limit) }), { mode: 0o600, flag: 'wx' });
      const fd = fs.openSync(tmp, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      fs.renameSync(tmp, this.file);
    } catch (e) {
      this.loadError = `Journal could not be saved (${e.code || 'write error'}); upload writes are paused until storage is available.`;
      const wrapped = new Error(this.loadError);
      if (e.code) wrapped.code = e.code;
      throw wrapped;
    } finally {
      if (tmp) { try { fs.unlinkSync(tmp); } catch (e) { /* best-effort temporary-file cleanup */ } }
    }
  }
  beginUpload({ id, name, size }) {
    if (this.loadError) throw new Error(this.loadError);
    const op = { id: String(id || crypto.randomUUID()), type: 'telegram-upload', name: path.basename(String(name || 'file')).slice(0, 120), size: Number.isFinite(size) && size >= 0 ? size : null, state: 'Running', createdAt: this.now(), updatedAt: this.now() };
    const previous = this.operations;
    this.operations = [...previous, op].slice(-this.limit);
    try { this._save(); }
    catch (e) { this.operations = previous; throw e; }
    return op.id;
  }
  finish(id, success, { cancelled = false } = {}) {
    if (this.loadError) throw new Error(this.loadError);
    const op = this.operations.findLast ? this.operations.findLast((x) => x.id === String(id)) : [...this.operations].reverse().find((x) => x.id === String(id));
    if (!op || op.state !== 'Running') return false;
    const previousState = op.state;
    const previousUpdatedAt = op.updatedAt;
    op.state = success ? 'Completed' : (cancelled ? 'Cancelled' : 'Failed'); op.updatedAt = this.now();
    try { this._save(); }
    catch (e) { op.state = previousState; op.updatedAt = previousUpdatedAt; throw e; }
    return true;
  }
  requiresUserAction(id, reason) {
    if (this.loadError) throw new Error(this.loadError);
    const op = this.operations.findLast ? this.operations.findLast((x) => x.id === String(id)) : [...this.operations].reverse().find((x) => x.id === String(id));
    if (!op) return false;
    if (op.state === 'RequiresUserAction') return true;
    if (!['Pending', 'Running', 'Committing'].includes(op.state)) return false;
    const previousState = op.state;
    const previousUpdatedAt = op.updatedAt;
    const previousReason = op.reason;
    op.state = 'RequiresUserAction';
    op.reason = reason || RECOVERY_REASON;
    op.updatedAt = this.now();
    try { this._save(); }
    catch (e) {
      op.state = previousState; op.updatedAt = previousUpdatedAt; op.reason = previousReason;
      throw e;
    }
    return true;
  }
  markReviewed(id) {
    if (this.loadError) throw new Error(this.loadError);
    const op = this.operations.findLast ? this.operations.findLast((x) => x.id === String(id)) : [...this.operations].reverse().find((x) => x.id === String(id));
    if (!op) return false;
    if (op.state === 'Reviewed') return true;
    if (op.state !== 'RequiresUserAction') return false;
    const previousState = op.state;
    const previousUpdatedAt = op.updatedAt;
    const previousReviewedAt = op.reviewedAt;
    const reviewedAt = this.now();
    op.state = 'Reviewed'; op.reviewedAt = reviewedAt; op.updatedAt = reviewedAt;
    try { this._save(); }
    catch (e) {
      op.state = previousState; op.updatedAt = previousUpdatedAt;
      if (previousReviewedAt === undefined) delete op.reviewedAt;
      else op.reviewedAt = previousReviewedAt;
      throw e;
    }
    return true;
  }
  summary() {
    const counts = {}; for (const op of this.operations) counts[op.state] = (counts[op.state] || 0) + 1;
    const present = ({ id, type, name, size, state, createdAt, updatedAt, reviewedAt, reason }) => ({
      id, type, name, size, state, createdAt, updatedAt,
      ...(reviewedAt !== undefined ? { reviewedAt } : {}), ...(reason ? { reason } : {}),
    });
    const recovery = this.operations.filter((op) => op.state === 'RequiresUserAction').map(present);
    let warning = this.loadError;
    if (!warning && recovery.length) {
      const recoveryRequired = recovery.length;
      warning = `${recoveryRequired} upload${recoveryRequired === 1 ? '' : 's'} ${recoveryRequired === 1 ? 'requires' : 'require'} verification in Telegram before retrying.`;
    }
    return { count: this.operations.length, counts, available: !this.loadError, warning, recent: this.operations.slice(-20).map(present), recovery };
  }
}
module.exports = { OperationJournal };
