'use strict';

/** Shared upload pacing across all active file transfers. Rate is in bytes per second; 0 disables it. */
class UploadRateLimiter {
  constructor(rate = 0) {
    this.rate = 0;
    this.nextAt = 0;
    this.pending = [];
    this.setRate(rate);
  }

  setRate(rate) {
    const n = Number(rate);
    this.rate = Number.isFinite(n) && n > 0 ? n : 0;
    this._reschedulePending();
  }

  async wait(bytes) {
    const n = Math.max(0, Number(bytes) || 0);
    if (!n || !this.rate) return;
    const now = Date.now();
    const sendAt = Math.max(now, this.nextAt);
    this.nextAt = sendAt + n * 1000 / this.rate;
    const delay = sendAt - now;
    if (delay <= 0) return;
    await new Promise((resolve) => {
      const entry = { bytes: n, resolve, timer: null };
      this.pending.push(entry);
      entry.timer = setTimeout(() => {
        this.pending = this.pending.filter((x) => x !== entry);
        resolve();
      }, delay);
    });
  }

  _reschedulePending() {
    const now = Date.now();
    const waiting = this.pending.splice(0);
    for (const entry of waiting) clearTimeout(entry.timer);
    if (!this.rate) {
      this.nextAt = 0;
      waiting.forEach((entry) => entry.resolve());
      return;
    }

    let cursor = now;
    for (const entry of waiting) {
      const sendAt = Math.max(now, cursor);
      cursor = sendAt + entry.bytes * 1000 / this.rate;
      const delay = sendAt - now;
      if (delay <= 0) {
        entry.resolve();
      } else {
        this.pending.push(entry);
        entry.timer = setTimeout(() => {
          this.pending = this.pending.filter((x) => x !== entry);
          entry.resolve();
        }, delay);
      }
    }
    this.nextAt = cursor;
  }
}

module.exports = { UploadRateLimiter };
