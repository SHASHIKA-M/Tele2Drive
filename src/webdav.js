'use strict';
// Servidor WebDAV local (127.0.0.1) que expõe o índice + Telegram como sistema de arquivos.
// O rclone (com WinFsp) monta este servidor como letra de unidade no Windows.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { norm, parentOf, baseOf, tagParte: tagMsg } = require('./index-store');

const PART_SIZE = 1900 * 1024 * 1024; // abaixo do limite de 2 GB por arquivo do Telegram
const FAKE_TOTAL = 1024 ** 5; // 1 PB: o Windows mostra a unidade como "infinita"

const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
const hrefOf = (p, isDir) => {
  const enc = p.split('/').map((s) => encodeURIComponent(s)).join('/');
  return isDir && !enc.endsWith('/') ? enc + '/' : enc;
};

const MIME = {
  '.txt': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.json': 'application/json', '.xml': 'application/xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.tif': 'image/tiff', '.tiff': 'image/tiff', '.heic': 'image/heic', '.heif': 'image/heif', '.avif': 'image/avif', '.ico': 'image/vnd.microsoft.icon',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo', '.webm': 'video/webm', '.wmv': 'video/x-ms-wmv', '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg',
  '.srt': 'text/plain; charset=utf-8', '.ass': 'text/plain; charset=utf-8', '.ssa': 'text/plain; charset=utf-8', '.vtt': 'text/vtt; charset=utf-8', '.sub': 'text/plain; charset=utf-8', '.idx': 'application/octet-stream',
  '.pdf': 'application/pdf', '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', '.rtf': 'application/rtf', '.zip': 'application/zip',
};
const MEDIA_EXTENSIONS = /\.(?:mp4|m4v|mov|mkv|avi|webm|wmv|3gp|mp3|m4a|aac|flac|wav|ogg|opus)$/i;

const nodeMtime = (node) => node.mtime !== null && node.mtime !== undefined && node.mtime !== '' && Number.isFinite(Number(node.mtime)) ? Number(node.mtime) : Date.now();
const nodeCtime = (node) => node.ctime !== null && node.ctime !== undefined && node.ctime !== '' && Number.isFinite(Number(node.ctime)) ? Number(node.ctime) : nodeMtime(node);
const nodeEtag = (node) => {
  if (typeof node.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(node.sha256)) return `"sha256-${node.sha256.toLowerCase()}"`;
  const hash = crypto.createHash('sha256');
  for (const part of node.parts || []) hash.update(String(tagMsg(part))).update('\\0');
  hash.update(String(Number(node.size) || 0));
  return `W/"index-${hash.digest('hex')}"`;
};
const etagOpaque = (etag) => String(etag).replace(/^W\//, '');

const LOOPBACK = '127.0.0.1';

class DriveServer {
  /**
   * @param {object} o
   * @param {import('./index-store').IndexStore} o.index
   * @param {object} o.storage  backend com uploadFile/readRange/deleteMessages
   * @param {string} [o.tmpDir] (não usado: o envio é direto, sem arquivo temporário)
   * @param {string} [o.token]  token Bearer exigido (rclone envia)
   */
  constructor({ index, storage, tmpDir, token, log, onActivity, ganchos, host }) {
    this.index = index;
    this.ganchos = ganchos || {}; // canalPara, aoCriarPasta, aoMover, antesDeApagar (pastas = canais)
    this.storage = storage;
    this.token = token || null;
    this.log = log || (() => {});
    this.onActivity = onActivity || (() => {});
    this.server = null;
    this.port = 0;
    // Loopback by default. A phone on the same network can only reach the drive when the user
    // explicitly turns the LAN listener on (Options > Android and other devices), and even then the
    // token is required for every request.
    this.host = host || LOOPBACK;
    this.carenciaApagar = 2 * 60 * 1000; // versão antiga de um arquivo substituído: apaga depois de 2 min
    this.active = new Map(); // id -> {type, name, done, total, req}
    this.archiveReadSessions = new Map(); // bounded per-job byte counts for reads served to archive tools
    this.fileReadStats = new Map(); // bounded per-path remote-read and cache counters
    this.mediaReadStats = { activeRequests: 0, requests: 0, responseBytes: 0, remoteBytesFetched: 0, cacheBytesServed: 0, remoteSamples: [], cacheHits: 0, cacheMisses: 0, errors: 0, seekRequests: 0, firstByteSamplesMs: [], seekFirstByteSamplesMs: [] };
    this._pinnedMessageCounts = new Map();
    this._deferredOrphans = new Map();
    this.remoteReadStats = { bytes: 0, cacheBytesServed: 0, cacheHits: 0, cacheMisses: 0, errors: 0, samples: [] };
    this.uploadFailures = 0;
    this.uploadCleanupErrors = 0;
    this.requestMetrics = {
      reads: { completed: 0, failed: 0, cancelled: 0, latencySamplesMs: [], totalBytes: 0, sequential: 0, random: 0 },
      writes: { completed: 0, failed: 0, cancelled: 0, latencySamplesMs: [], totalBytes: 0 },
      otherFailures: 0,
    };
    this.fileReadPatterns = new Map();
    this.uploadsPaused = false;
    this.maxConcurrentUploads = 2;
    this._activeUploads = 0;
    this._uploadQueue = [];
    this._pauseWaiters = new Set();
    // Preview URLs: the window needs to point <img>/<video>/<iframe> at this server, and those elements
    // cannot send an Authorization header. A short-lived HMAC of the exact path lets them read one file
    // for a few minutes, on loopback only, without handing out the WebDAV token.
    this.previewSecret = crypto.randomBytes(32);
  }

  _previewAssinatura(caminho, exp) { return crypto.createHmac('sha256', this.previewSecret).update(`${exp}\n${norm(caminho)}`).digest('base64url'); }

  /** { url, expiresAt } for one path; the URL works only for GET/HEAD and only until 'expiresAt'. */
  previewUrl(caminho, { ttlMs = 10 * 60 * 1000, agora = Date.now } = {}) {
    const exp = Math.floor((agora() + Math.max(1000, Number(ttlMs) || 0)) / 1000);
    const assinatura = this._previewAssinatura(caminho, exp);
    const caminhoCodificado = norm(caminho).split('/').map((x) => encodeURIComponent(x)).join('/');
    return { url: `http://127.0.0.1:${this.port}${caminhoCodificado}?pt=${exp}.${assinatura}`, expiresAt: exp * 1000 };
  }

  _previewValido(req, p) {
    let u;
    try { u = new URL(req.url, 'http://x'); } catch { return false; }
    const pt = u.searchParams.get('pt');
    if (!pt) return false;
    const [expTxt, assinatura] = String(pt).split('.');
    const exp = Number(expTxt);
    if (!Number.isInteger(exp) || !assinatura) return false;
    if (exp * 1000 < Date.now()) return false;
    const esperado = this._previewAssinatura(p, exp);
    const a = Buffer.from(assinatura), b = Buffer.from(esperado);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  listen(port = 0, host = this.host) {
    return new Promise((resolve, reject) => {
      this.host = host || LOOPBACK;
      this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => this._fail(res, e)));
      this.server.requestTimeout = 0;
      this.server.headersTimeout = 60000;
      this.server.keepAliveTimeout = 30000;
      this.server.on('error', reject);
      this.server.listen(port, this.host, () => { this.port = this.server.address().port; resolve(this.port); });
    });
  }

  /** Moves the listener between loopback and the LAN without touching the index or the token. */
  async rebind(port = this.port, host = this.host) {
    if (this.server) await new Promise((resolve) => this.server.close(() => resolve()));
    this.server = null;
    return this.listen(port, host);
  }

  close() { return new Promise((r) => (this.server ? this.server.close(() => r()) : r())); }

  _fail(res, e) {
    this.requestMetrics.otherFailures++;
    const map = { ENOENT: 404, EEXIST: 412, EISDIR: 405, ENOTDIR: 409, EPERM: 403, EACCES: 403, EINVAL: 400, EBUSY: 423, ENOSPC: 507, EDQUOT: 507, ENOMEM: 507, ETIMEDOUT: 504, ECONNRESET: 503 };
    const code = map[e.code] || 500;
    if (code === 500) this.log('Error:', e.stack || e.message);
    if (!res.headersSent) { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }); }
    res.end(String(e.message || e));
  }

  beginArchiveReadSession(jobId, sourcePaths) {
    const id = String(jobId);
    while (this.archiveReadSessions.size >= 100) {
      const oldest = [...this.archiveReadSessions].find(([, session]) => session.active === 0) || this.archiveReadSessions.entries().next().value;
      if (!oldest) break;
      this.archiveReadSessions.delete(oldest[0]);
    }
    this.archiveReadSessions.set(id, { paths: new Set(sourcePaths), bytes: 0, active: 0, started: Date.now(), samples: [], errors: [] });
    this.onActivity();
  }

  archiveReadStats(jobId) {
    const session = this.archiveReadSessions.get(String(jobId));
    if (!session) return null;
    const now = Date.now(), cutoff = now - 10000;
    while (session.samples.length && session.samples[0].at < cutoff) session.samples.shift();
    const bytesInWindow = session.samples.reduce((sum, sample) => sum + sample.bytes, 0);
    const windowMs = Math.max(1000, Math.min(10000, now - session.started));
    return { bytes: session.bytes, active: session.active, bytesPerSecond: bytesInWindow * 1000 / windowMs, errors: session.errors.slice(-3) };
  }

  _track(type, name, total, req, filePath = null, details = {}) {
    const id = crypto.randomBytes(4).toString('hex');
    const archiveSessionIds = [];
    if (type === 'baixando' && filePath) {
      for (const [jobId, session] of this.archiveReadSessions) {
        if (session.paths.has(filePath)) { session.active++; archiveSessionIds.push(jobId); }
      }
    }
    const t = { id, type, name, total, done: 0, started: Date.now(), req, filePath, archiveSessionIds, rateSamples: [], metricKind: type === 'baixando' ? 'read' : null, ...details };
    if (type === 'baixando' && filePath) {
      let pattern = this.fileReadPatterns.get(filePath);
      if (!pattern) { if (this.fileReadPatterns.size >= 500) this.fileReadPatterns.delete(this.fileReadPatterns.keys().next().value); pattern = { end: null, at: 0 }; }
      const requestStart = Number(details.rangeStart) || 0;
      const patternRecent = pattern.end !== null && Date.now() - pattern.at < 60000;
      const sequential = patternRecent && requestStart === pattern.end + 1;
      if (sequential || !patternRecent && requestStart === 0) this.requestMetrics.reads.sequential++;
      else this.requestMetrics.reads.random++;
      pattern.end = Number.isFinite(details.rangeEnd) ? details.rangeEnd : requestStart;
      pattern.at = Date.now(); this.fileReadPatterns.set(filePath, pattern);
      const node = this.index && typeof this.index.get === 'function' ? this.index.get(filePath) : null;
      t.pinnedParts = node && node.type === 'file' ? (node.parts || []).slice() : [];
      for (const part of t.pinnedParts) {
        const key = tagMsg(part);
        this._pinnedMessageCounts.set(key, (this._pinnedMessageCounts.get(key) || 0) + 1);
      }
      if (MEDIA_EXTENSIONS.test(filePath)) {
        t.media = true;
        this.mediaReadStats.activeRequests++;
        this.mediaReadStats.requests++;
        if (t.rangeStart > 0) this.mediaReadStats.seekRequests++;
      }
    }
    this.active.set(id, t);
    this.onActivity();
    return t;
  }

  _recordMediaFirstByte(task) {
    if (!task.media || task.firstByteMs !== undefined) return;
    task.firstByteMs = Math.max(0, Date.now() - task.started);
    const stats = this.mediaReadStats;
    stats.firstByteSamplesMs.push(task.firstByteMs);
    if (stats.firstByteSamplesMs.length > 100) stats.firstByteSamplesMs.shift();
    if (task.rangeStart > 0) {
      stats.seekFirstByteSamplesMs.push(task.firstByteMs);
      if (stats.seekFirstByteSamplesMs.length > 100) stats.seekFirstByteSamplesMs.shift();
    }
  }

  _average(samples) { return samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : null; }


  _fileReadMetric(filePath) {
    let metric = this.fileReadStats.get(filePath);
    if (!metric) {
      if (this.fileReadStats.size >= 500) this.fileReadStats.delete(this.fileReadStats.keys().next().value);
      metric = { path: filePath, remoteBytes: 0, cacheBytesServed: 0, cacheHits: 0, cacheMisses: 0, errors: 0, samples: [], lastReadAt: Date.now() };
      this.fileReadStats.set(filePath, metric);
    }
    metric.lastReadAt = Date.now();
    this.fileReadStats.delete(filePath);
    this.fileReadStats.set(filePath, metric);
    return metric;
  }

  _contarLeituraArquivo(t, bytes) {
    const now = Date.now();
    this.remoteReadStats.bytes += bytes;
    this.remoteReadStats.samples.push({ at: now, bytes });
    if (t.media) {
      this.mediaReadStats.remoteBytesFetched += bytes;
      this.mediaReadStats.remoteSamples.push({ at: now, bytes });
      while (this.mediaReadStats.remoteSamples.length > 256 || (this.mediaReadStats.remoteSamples.length && this.mediaReadStats.remoteSamples[0].at < now - 10000)) this.mediaReadStats.remoteSamples.shift();
    }
    const metric = t.filePath ? this._fileReadMetric(t.filePath) : null;
    if (metric) { metric.remoteBytes += bytes; metric.samples.push({ at: now, bytes }); }
    for (const samples of [this.remoteReadStats.samples, metric && metric.samples]) {
      if (!samples) continue;
      while (samples.length > 256 || (samples.length && samples[0].at < now - 10000)) samples.shift();
    }
    for (const jobId of t.archiveSessionIds || []) {
      const session = this.archiveReadSessions.get(jobId);
      if (!session) continue;
      session.bytes += bytes;
      session.samples.push({ at: now, bytes });
      while (session.samples.length > 256 || (session.samples.length && session.samples[0].at < now - 10000)) session.samples.shift();
    }
  }

  _recordCacheEvent(t, kind) {
    const key = kind === 'hit' ? 'cacheHits' : 'cacheMisses';
    this.remoteReadStats[key]++;
    if (t.filePath) this._fileReadMetric(t.filePath)[key]++;
    if (t.media) this.mediaReadStats[key]++;
  }

  _recordServedChunk(t, chunk) {
    if (!chunk || !chunk.fromCache || !Number.isSafeInteger(chunk.bytes) || chunk.bytes <= 0) return;
    this.remoteReadStats.cacheBytesServed += chunk.bytes;
    if (t.filePath) this._fileReadMetric(t.filePath).cacheBytesServed += chunk.bytes;
    if (t.media) this.mediaReadStats.cacheBytesServed += chunk.bytes;
  }

  readPerformanceStats() {
    const now = Date.now(), cutoff = now - 10000;
    const prune = (samples) => { while (samples.length && samples[0].at < cutoff) samples.shift(); return samples.reduce((sum, item) => sum + item.bytes, 0); };
    const bytesWindow = prune(this.remoteReadStats.samples);
    const files = [...this.fileReadStats.values()].map(({ samples, ...item }) => ({ ...item, remoteBytesPerSecond: prune(samples) / 10 }));
    const uploads = [...this.active.values()].filter((task) => task.type === 'enviando');
    const uploadBytesWindow = uploads.reduce((sum, task) => sum + prune(task.rateSamples), 0);
    const requestSummary = (metric, active) => ({
      requests: metric.completed + metric.failed + metric.cancelled + active,
      active, completed: metric.completed, failed: metric.failed, cancelled: metric.cancelled,
      averageLatencyMs: metric.latencySamplesMs.length ? metric.latencySamplesMs.reduce((a, b) => a + b, 0) / metric.latencySamplesMs.length : null,
      latencySampleCount: metric.latencySamplesMs.length,
      totalBytes: metric.totalBytes,
      averageBytes: metric.completed ? metric.totalBytes / metric.completed : 0,
      sequential: metric.sequential ?? undefined, random: metric.random ?? undefined,
    });
    return {
      remoteBytes: this.remoteReadStats.bytes, remoteBytesPerSecond: bytesWindow / 10,
      cacheBytesServed: this.remoteReadStats.cacheBytesServed,
      cacheHits: this.remoteReadStats.cacheHits, cacheMisses: this.remoteReadStats.cacheMisses,
      cacheHitRatio: this.remoteReadStats.cacheHits + this.remoteReadStats.cacheMisses ? this.remoteReadStats.cacheHits / (this.remoteReadStats.cacheHits + this.remoteReadStats.cacheMisses) : 0,
      networkErrors: this.remoteReadStats.errors,
      activeReadRequests: [...this.active.values()].filter((task) => task.type === 'baixando').length,
      activeUploads: uploads.length, queuedUploads: [...this.active.values()].filter((task) => task.type === 'queued').length,
      uploadBytesPerSecond: uploadBytesWindow / 10,
      uploadFailures: this.uploadFailures, uploadCleanupErrors: this.uploadCleanupErrors,
      requests: {
        read: requestSummary(this.requestMetrics.reads, [...this.active.values()].filter((task) => task.metricKind === 'read').length),
        write: requestSummary(this.requestMetrics.writes, [...this.active.values()].filter((task) => task.metricKind === 'write').length),
        otherFailures: this.requestMetrics.otherFailures,
        openFileHandles: null,
      },
      media: {
        activeRequests: this.mediaReadStats.activeRequests,
        requests: this.mediaReadStats.requests,
        responseBytes: this.mediaReadStats.responseBytes,
        remoteBytesFetched: this.mediaReadStats.remoteBytesFetched,
        cacheBytesServed: this.mediaReadStats.cacheBytesServed,
        cacheByteRatio: this.mediaReadStats.responseBytes ? this.mediaReadStats.cacheBytesServed / this.mediaReadStats.responseBytes : 0,
        remoteBytesPerSecond: prune(this.mediaReadStats.remoteSamples) / 10,
        cacheHits: this.mediaReadStats.cacheHits,
        cacheMisses: this.mediaReadStats.cacheMisses,
        cacheHitRatio: this.mediaReadStats.cacheHits + this.mediaReadStats.cacheMisses ? this.mediaReadStats.cacheHits / (this.mediaReadStats.cacheHits + this.mediaReadStats.cacheMisses) : 0,
        seekRequests: this.mediaReadStats.seekRequests,
        firstByteLatencyMs: this._average(this.mediaReadStats.firstByteSamplesMs),
        seekFirstByteLatencyMs: this._average(this.mediaReadStats.seekFirstByteSamplesMs),
        latencySampleCount: this.mediaReadStats.firstByteSamplesMs.length,
        seekLatencySampleCount: this.mediaReadStats.seekFirstByteSamplesMs.length,
        errors: this.mediaReadStats.errors,
      },
      files: files.sort((a, b) => b.remoteBytes - a.remoteBytes).slice(0, 10),
    };
  }

  _recordUploadProgress(task, done) {
    const now = Date.now();
    const delta = Math.max(0, Number(done) - (task.done || 0));
    task.done = Number(done) || 0;
    if (delta) task.rateSamples.push({ at: now, bytes: delta });
    while (task.rateSamples.length && task.rateSamples[0].at < now - 10000) task.rateSamples.shift();
  }

  _recordArchiveReadError(t, error) {
    for (const jobId of (t && t.archiveSessionIds) || []) {
      const session = this.archiveReadSessions.get(jobId);
      if (!session) continue;
      session.errors.push({ at: Date.now(), message: String(error && error.message || error).slice(0, 300) });
      if (session.errors.length > 10) session.errors.shift();
    }
    this.onActivity();
  }

  _untrack(t) {
    this.active.delete(t.id);
    if (t.metricKind && !t.metricsRecorded) {
      t.metricsRecorded = true;
      const metric = t.metricKind === 'read' ? this.requestMetrics.reads : this.requestMetrics.writes;
      if (t.cancelled) metric.cancelled++;
      else if (t.failed) metric.failed++;
      else metric.completed++;
      metric.totalBytes += Number(t.done) || 0;
      metric.latencySamplesMs.push(Math.max(0, Date.now() - t.started));
      if (metric.latencySamplesMs.length > 100) metric.latencySamplesMs.shift();
    }
    if (t.media) {
      this.mediaReadStats.activeRequests = Math.max(0, this.mediaReadStats.activeRequests - 1);
      this.mediaReadStats.responseBytes += t.done || 0;
    }
    const readyOrphans = [];
    for (const part of t.pinnedParts || []) {
      const key = tagMsg(part), remaining = Math.max(0, (this._pinnedMessageCounts.get(key) || 0) - 1);
      if (remaining) this._pinnedMessageCounts.set(key, remaining);
      else {
        this._pinnedMessageCounts.delete(key);
        const pending = this._deferredOrphans.get(key);
        if (pending) { readyOrphans.push(pending); this._deferredOrphans.delete(key); }
      }
    }
    for (const jobId of t.archiveSessionIds || []) {
      const session = this.archiveReadSessions.get(jobId);
      if (session) session.active = Math.max(0, session.active - 1);
    }
    if (readyOrphans.length) this._deleteOrphans(readyOrphans).catch((e) => this.log('Could not delete deferred Telegram messages:', e.message));
    this.onActivity();
  }

  _acquireUpload(task) {
    if (task.cancelled) return Promise.reject(new Error('Upload cancelled'));
    if (this._activeUploads < this.maxConcurrentUploads) {
      this._activeUploads++;
      task.type = 'enviando';
      this.onActivity();
      return Promise.resolve();
    }
    if (this._uploadQueue.length >= 64) throw Object.assign(new Error('Upload queue is full; wait for active transfers and retry.'), { code: 'EBUSY' });
    task.type = 'queued';
    this.onActivity();
    return new Promise((resolve, reject) => {
      const waiter = {
        task,
        resolve: () => { task.cancelWait = null; task.type = 'enviando'; this.onActivity(); resolve(); },
        reject,
      };
      task.cancelWait = () => {
        const i = this._uploadQueue.indexOf(waiter);
        if (i >= 0) this._uploadQueue.splice(i, 1);
        reject(new Error('Upload cancelled'));
      };
      this._uploadQueue.push(waiter);
    });
  }

  _releaseUpload() {
    if (this._activeUploads > 0) this._activeUploads--;
    while (this._activeUploads < this.maxConcurrentUploads && this._uploadQueue.length) {
      const waiter = this._uploadQueue.shift();
      if (waiter.task.cancelled) { waiter.reject(new Error('Upload cancelled')); continue; }
      this._activeUploads++;
      waiter.resolve();
      break;
    }
    this.onActivity();
  }

  pauseUploads() { this.uploadsPaused = true; this.onActivity(); return true; }
  resumeUploads() {
    this.uploadsPaused = false;
    for (const wake of [...this._pauseWaiters]) wake();
    this.onActivity();
    return true;
  }
  cancelUpload(id) {
    const task = this.active.get(String(id));
    if (!task || !['enviando', 'queued'].includes(task.type) || !task.req) return false;
    task.cancelled = true;
    if (task.cancelWait) task.cancelWait();
    if (task.wake) task.wake();
    task.req.destroy();
    this.onActivity();
    return true;
  }
  async _waitUploads(task) {
    while (this.uploadsPaused && !task.cancelled) {
      await new Promise((resolve) => {
        const wake = () => { this._pauseWaiters.delete(wake); task.wake = null; resolve(); };
        task.wake = wake;
        this._pauseWaiters.add(wake);
      });
    }
  }

  _pathOf(req) {
    const u = new URL(req.url, 'http://x');
    let p;
    try { p = decodeURIComponent(u.pathname); } catch { p = u.pathname; }
    return norm(p);
  }

  /** Constant-time compare of two secrets, so a wrong token cannot be discovered byte by byte. */
  _segredoConfere(valor) {
    if (!this.token || valor === null || valor === undefined) return false;
    const a = Buffer.from(String(valor), 'utf8');
    const b = Buffer.from(String(this.token), 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /**
   * Accepts `Bearer <token>` (rclone, our own clients) and `Basic <base64(user:password)>` with the
   * token as the password — Android WebDAV file managers only speak Basic. The user name is ignored.
   */
  _autorizado(req) {
    if (!this.token) return true;
    const auth = String(req.headers.authorization || '');
    const espaco = auth.indexOf(' ');
    if (espaco < 0) return false;
    const esquema = auth.slice(0, espaco).toLowerCase();
    const valor = auth.slice(espaco + 1).trim();
    if (esquema === 'bearer') return this._segredoConfere(valor);
    if (esquema === 'basic') {
      let decodificado;
      try { decodificado = Buffer.from(valor, 'base64').toString('utf8'); } catch { return false; }
      const doisPontos = decodificado.indexOf(':');
      if (doisPontos < 0) return false;
      return this._segredoConfere(decodificado.slice(doisPontos + 1));
    }
    return false;
  }

  async _handle(req, res) {
    const p = this._pathOf(req);
    // Preview URLs are read-only and path-bound: they never unlock writes or other paths.
    const previa = (req.method === 'GET' || req.method === 'HEAD') && this._previewValido(req, p);
    if (this.token && !previa) {
      if (!this._autorizado(req)) {
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Tele2Drive", Bearer' });
        return res.end();
      }
    }
    res.setHeader('DAV', '1,2');
    res.setHeader('MS-Author-Via', 'DAV');
    switch (req.method) {
      case 'OPTIONS':
        res.writeHead(200, { Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, MOVE, COPY, LOCK, UNLOCK' });
        return res.end();
      case 'PROPFIND': return this._propfind(req, res, p);
      case 'PROPPATCH': return this._proppatch(req, res, p);
      case 'GET': case 'HEAD': return this._get(req, res, p);
      case 'PUT': return this._put(req, res, p);
      case 'DELETE': return this._delete(req, res, p);
      case 'MKCOL': return this._mkcol(req, res, p);
      case 'MOVE': case 'COPY': return this._moveCopy(req, res, p);
      case 'LOCK': return this._lock(req, res, p);
      case 'UNLOCK': res.writeHead(204); return res.end();
      default: res.writeHead(405); return res.end();
    }
  }

  _readBody(req) {
    return new Promise((resolve) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => resolve(Buffer.concat(ch).toString('utf8'))); });
  }

  _propXml(node) {
    const isDir = node.type === 'dir';
    const mtime = new Date(nodeMtime(node)).toUTCString();
    const ctime = new Date(nodeCtime(node)).toISOString();
    const name = node.path === '/' ? 'Tele2Drive' : baseOf(node.path);
    let props = `<D:displayname>${esc(name)}</D:displayname><D:getlastmodified>${mtime}</D:getlastmodified><D:creationdate>${ctime}</D:creationdate>`;
    if (isDir) {
      props += '<D:resourcetype><D:collection/></D:resourcetype>';
      if (node.path === '/') {
        const used = this.index.stats().bytes;
        props += `<D:quota-used-bytes>${used}</D:quota-used-bytes><D:quota-available-bytes>${FAKE_TOTAL - used}</D:quota-available-bytes>`;
      }
    } else {
      const ext = path.extname(node.path).toLowerCase();
      props += `<D:resourcetype/><D:getcontentlength>${node.size || 0}</D:getcontentlength><D:getcontenttype>${MIME[ext] || 'application/octet-stream'}</D:getcontenttype><D:getetag>${esc(nodeEtag(node))}</D:getetag>`;
    }
    props += '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>';
    return `<D:response><D:href>${esc(hrefOf(node.path, isDir))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
  }

  async _propfind(req, res, p) {
    await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    const depth = req.headers.depth === '0' ? 0 : 1;
    let xml = '<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">';
    xml += this._propXml(node);
    if (depth > 0 && node.type === 'dir') {
      const filhos = this.index.list(p);
      for (const c of filhos) xml += this._propXml(c);
      if (this.ganchos.aoListar) { try { this.ganchos.aoListar(filhos.filter((c) => c.type === 'file')); } catch {} }
    }
    xml += '</D:multistatus>';
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(xml);
  }

  async _proppatch(req, res, p) {
    const body = await this._readBody(req);
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    // Aceita (e ignora) propriedades do Windows, respondendo OK para cada uma
    const names = [...body.matchAll(/<(?:[\w-]+:)?(Win32\w+|getlastmodified|[\w-]+)\s*(?:xmlns[^>]*)?>/g)].map((m) => m[1]).filter((n) => !['propertyupdate', 'set', 'prop', 'remove'].includes(n));
    const props = [...new Set(names)].map((n) => `<Z:${n} xmlns:Z="urn:schemas-microsoft-com:"/>`).join('');
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>${esc(hrefOf(node.path, node.type === 'dir'))}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`);
  }

  async _get(req, res, p) {
    const node = this.index.get(p);
    if (!node) { res.writeHead(404); return res.end(); }
    if (node.type === 'dir') {
      const items = this.index.list(p).map((c) => `<li><a href="${esc(hrefOf(c.path, c.type === 'dir'))}">${esc(baseOf(c.path))}${c.type === 'dir' ? '/' : ''}</a></li>`).join('');
      const body = `<!doctype html><meta charset="utf-8"><h3>${esc(node.path)}</h3><ul>${items}</ul>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Last-Modified': new Date(nodeMtime(node)).toUTCString() });
      return res.end(req.method === 'HEAD' ? '' : body);
    }
    const size = node.size || 0;
    const mtimeMs = nodeMtime(node);
    const lastModified = new Date(mtimeMs).toUTCString();
    const etag = nodeEtag(node);
    const conditionalHeaders = { ETag: etag, 'Last-Modified': lastModified };
    const ifNoneMatch = req.headers['if-none-match'];
    const hasIfNoneMatch = typeof ifNoneMatch === 'string' && ifNoneMatch.trim() !== '';
    if (hasIfNoneMatch && (ifNoneMatch.split(',').some((tag) => tag.trim() === '*' || etagOpaque(tag.trim()) === etagOpaque(etag)))) {
      res.writeHead(304, conditionalHeaders);
      return res.end();
    }
    if (!hasIfNoneMatch && req.headers['if-modified-since']) {
      const since = Date.parse(req.headers['if-modified-since']);
      if (Number.isFinite(since) && Math.floor(mtimeMs / 1000) * 1000 <= since) { res.writeHead(304, conditionalHeaders); return res.end(); }
    }
    let start = 0, end = size - 1, status = 200;
    const range = req.headers.range;
    let useRange = !!range;
    const ifRange = req.headers['if-range'];
    if (useRange && ifRange) {
      const date = Date.parse(ifRange);
      useRange = (!etag.startsWith('W/') && ifRange.trim() === etag) || (Number.isFinite(date) && Math.floor(mtimeMs / 1000) * 1000 <= date);
    }
    if (useRange && size > 0) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m || (!m[1] && !m[2])) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
      if (m[1] === '') { start = Math.max(size - Number(m[2]), 0); }
      else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end();
      }
      status = 206;
    }
    if ((node.parts || []).some((x) => x.cx) && this.ganchos.podeAbrirCifrado && !this.ganchos.podeAbrirCifrado()) {
      this.log('Encrypted file without the password on this PC:', node.path, '(enter the password in Options > Encryption)');
      res.writeHead(403); return res.end('Encrypted file: the encryption password is missing on this PC');
    }
    const ext = path.extname(node.path).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': size === 0 ? 0 : end - start + 1,
      'Accept-Ranges': 'bytes',
      'Last-Modified': lastModified,
      ETag: etag,
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || size === 0) return res.end();

    const t = this._track('baixando', baseOf(node.path), end - start + 1, req, node.path, { rangeStart: start, rangeEnd: end });
    const controller = new AbortController();
    let aborted = false;
    res.on('close', () => { if (!res.writableEnded) { aborted = true; controller.abort(); } });
    try {
      let partStart = 0;
      for (const part of node.parts) {
        const partEnd = partStart + part.size - 1;
        if (partEnd >= start && partStart <= end) {
          const s = Math.max(start, partStart) - partStart;
          const e = Math.min(end, partEnd) - partStart;
          for await (const buf of this.storage.readRange(part, s, e, {
            signal: controller.signal,
            onRemoteChunk: (bytes) => this._contarLeituraArquivo(t, bytes),
            onCacheEvent: (kind) => this._recordCacheEvent(t, kind),
            onServedChunk: (chunk) => { t.pendingServedChunk = chunk; },
          })) {
            if (aborted) break;
            this._recordMediaFirstByte(t);
            const canContinue = res.write(buf);
            t.done += buf.length;
            if (t.pendingServedChunk) { this._recordServedChunk(t, t.pendingServedChunk); t.pendingServedChunk = null; }
            if (Date.now() - (t.aviso || 0) > 1000) { t.aviso = Date.now(); this.onActivity(); }
            if (!canContinue) await new Promise((r) => { const ok = () => { res.off('drain', ok); res.off('close', ok); r(); }; res.on('drain', ok); res.on('close', ok); });
          }
        }
        if (aborted) break;
        partStart += part.size;
      }
      res.end();
    } catch (e) {
      if (aborted || e.code === 'ABORT_ERR' || e.name === 'AbortError') t.cancelled = true;
      else t.failed = true;
      if (!aborted && e.code !== 'ABORT_ERR' && e.name !== 'AbortError') {
        this._recordArchiveReadError(t, e);
        if (t.media) this.mediaReadStats.errors++;
        this.remoteReadStats.errors++;
        if (t.filePath) this._fileReadMetric(t.filePath).errors++;
        this.log('Failed to read', node.path, e.message);
      }
      if (e && e.code === 'ENOENT' && !aborted && this.index.get(node.path)) {
        try {
          const manter = this.ganchos.antesDeApagar ? this.ganchos.antesDeApagar(node.path) : false;
          const removed = this.index.remove(node.path);
          this.log(`Removed missing file from index (deleted on Telegram): ${node.path}`);
          if (!manter && removed.length > 1) this._deleteOrphans(removed).catch(() => {});
        } catch {}
      }
      if (!aborted && !res.destroyed && e.code !== 'ABORT_ERR' && e.name !== 'AbortError') res.destroy(e);
    } finally { this._untrack(t); }
  }

  async _put(req, res, p) {
    if (p === '/') { res.writeHead(405); return res.end(); }
    let parent = this.index.get(parentOf(p));
    if (!parent || parent.type !== 'dir') {
      // Some clients (rclone in direct mode) can send the file before the folder's MKCOL lands.
      // Create the missing parents instead of failing: a 409 here loses the whole upload.
      try { this.index.mkdirp(parentOf(p)); parent = this.index.get(parentOf(p)); } catch { parent = null; }
      if (parent && parent.type === 'dir') this.log('Created missing folder for upload:', parentOf(p));
    }
    if (!parent || parent.type !== 'dir') { await this._readBody(req); res.writeHead(409); return res.end('Parent folder does not exist'); }
    const existing = this.index.get(p);
    if (existing && existing.type === 'dir') { await this._readBody(req); res.writeHead(405); return res.end(); }

    // Envio direto: o que chega da unidade vai na hora para o Telegram, sem passar por arquivo no disco.
    // Arquivos acima de 1,9 GB viram várias mensagens (limite de 2 GB por arquivo do Telegram).
    const name = baseOf(p);
    const cl = req.headers['content-length'];
    const total = cl !== undefined && /^\d+$/.test(cl) ? Number(cl) : null;
    const nPartes = total !== null ? Math.max(1, Math.ceil(total / PART_SIZE)) : null;
    const chave = this.ganchos.chaveCifra ? this.ganchos.chaveCifra() : null;
    const parts = [];
      const t = this._track('queued', name, total || 0, req);
      t.metricKind = 'write';
      let ref = null, envio = null, noEnvio = 0, enviadoAntes = 0, slot = false;
    const contentHash = crypto.createHash('sha256');
    try {
      if (this.ganchos.uploadStarted) this.ganchos.uploadStarted({ id: t.id, name, size: total });
      await this._acquireUpload(t); slot = true;
      ref = this.ganchos.canalPara ? await this.ganchos.canalPara(p) : null;
      const abrir = () => {
        const i = parts.length;
        const tam = total !== null ? Math.min(PART_SIZE, total - i * PART_SIZE) : null;
        const multi = nPartes === null ? null : nPartes > 1;
        const nomeTg = chave ? `${crypto.randomBytes(8).toString('hex')}.tdc` : (multi || (multi === null && i > 0) ? `${name}.parte${String(i + 1).padStart(3, '0')}` : name);
        envio = this.storage.novoEnvio({ nome: nomeTg, tamanho: tam, ref, cifrar: chave, onProgress: (n) => { this._recordUploadProgress(t, enviadoAntes + n); if (Date.now() - (t.aviso || 0) > 1000) { t.aviso = Date.now(); this.onActivity(); } } });
        noEnvio = 0;
      };
      const fechar = async () => {
        const i = parts.length;
        const caption = chave ? '🔒 Tele2Drive (encrypted file)' : `📁 ${p}${nPartes > 1 || (nPartes === null && i > 0) ? ` (part ${i + 1}${nPartes ? '/' + nPartes : ''})` : ''}`;
        const r = await envio.concluir(caption);
        enviadoAntes += r.size;
        const x = ref ? { msgId: r.msgId, size: r.size, chat: ref, dono: true } : { msgId: r.msgId, size: r.size };
        if (r.cx) x.cx = r.cx;
        if (r.mac) x.mac = r.mac;
        parts.push(x);
        envio = null;
      };
      let fim = false;
      req.on('aborted', () => { fim = true; });
      for await (let chunk of req) {
        contentHash.update(chunk);
        await this._waitUploads(t);
        if (t.cancelled || req.destroyed) throw new Error('Upload cancelled');
        while (chunk.length) {
          await this._waitUploads(t);
          if (t.cancelled || req.destroyed) throw new Error('Upload cancelled');
          if (!envio) abrir();
          const take = Math.min(chunk.length, PART_SIZE - noEnvio);
          await envio.escrever(chunk.subarray(0, take));
          noEnvio += take;
          chunk = chunk.subarray(take);
          if (noEnvio >= PART_SIZE) await fechar();
        }
      }
      if (fim || req.aborted) throw new Error('Upload cancelled');
      if (envio && noEnvio > 0) await fechar();
      const recebido = parts.reduce((a, x) => a + x.size, 0);
      if (total !== null && recebido !== total) throw new Error(`Incomplete upload (${recebido} of ${total} bytes)`);
    } catch (e) {
      t.failed = !t.cancelled && e.message !== 'Upload cancelled';
      if (!t.cancelled && e.message !== 'Upload cancelled') this.uploadFailures++;
      if (envio) envio.cancelar();
      // Remove Telegram parts created by this failed PUT before returning; keep the failure visible if cleanup also fails.
      if (parts.length) {
        const cleanup = Promise.resolve().then(() => this.storage.deleteMessages(parts.map((x) => x.msgId), ref)).then(() => 'done', (cleanupError) => {
          this.uploadCleanupErrors++;
          this.log('Could not clean up partial Telegram upload:', cleanupError.message);
          return 'error';
        });
        let cleanupTimer;
        const cleanupResult = await Promise.race([cleanup, new Promise((resolve) => { cleanupTimer = setTimeout(() => resolve('timeout'), 10000); })]);
        clearTimeout(cleanupTimer);
        if (cleanupResult === 'timeout') {
          this.uploadCleanupErrors++;
          this.log('Partial Telegram upload cleanup is still pending after 10 seconds.');
        }
      }
      if (slot) this._releaseUpload();
      this._untrack(t);
      if (this.ganchos.transferencia) { try { this.ganchos.transferencia({ id: t.id, success: false, cancelled: !!t.cancelled, name, error: e.message }); } catch {} }
      throw e;
    }
    if (slot) this._releaseUpload();
    this._untrack(t);

    // grava no índice e apaga a versão antiga (se ninguém mais usa)
    const size = parts.reduce((a, x) => a + x.size, 0);
    const sha256 = contentHash.digest('hex');

    // Duplicata: o mesmo conteúdo (tamanho + SHA-256) já vive na conta. Aponta para as mensagens que já
    // existem e apaga as que acabaram de ser enviadas — nada é guardado duas vezes.
    let finais = parts, compartilhado = null;
    if (this.ganchos.dedupeHit) {
      try {
        const hit = this.ganchos.dedupeHit({ path: p, sha256, size, parts });
        const iguais = hit && hit.parts ? hit.parts : null;
        if (iguais && iguais.length && require('./dedupe').mesmasPartes(iguais, parts)) {
          finais = iguais;
          compartilhado = hit.path || null;
        }
      } catch (e) { this.log('Duplicate check skipped:', e.message); }
    }

    // Histórico: o conteúdo que está sendo substituído vira uma versão em vez de sumir.
    const atual = this.index.get(p);
    if (atual && atual.type === 'file' && this.ganchos.guardarVersao && atual.parts && atual.parts.length) {
      try { this.ganchos.guardarVersao(atual); } catch (e) { this.log('Could not keep the previous version:', e.message); }
    }

    const old = this.index.putFile(p, { size, parts: finais, sha256 });
    const seg = Math.max((Date.now() - t.started) / 1000, 0.1);
    this.log(compartilhado
      ? `Already in the drive: ${p} (${(size / 1048576).toFixed(1)} MB, identical to ${compartilhado}); the new copy was discarded.`
      : `Sent to Telegram: ${p} (${(size / 1048576).toFixed(1)} MB in ${Math.round(seg)} s${chave ? ', encrypted' : ''})`);
    if (this.ganchos.transferencia) { try { this.ganchos.transferencia({ id: t.id, success: true, name, size }); } catch {} }
    if (compartilhado) await this._deleteOrphans(parts);
    else await this._deleteOrphans(old, this.carenciaApagar);
    res.writeHead(existing ? 204 : 201);
    res.end();
  }

  /** Libera mensagens que deixaram de pertencer a qualquer arquivo, versão ou item da lixeira. */
  async esquecerPartes(parts) {
    if (!Array.isArray(parts) || !parts.length) return false;
    await this._deleteOrphans(parts);
    return true;
  }

  /**
   * Apaga do Telegram as mensagens que nenhum arquivo usa mais. Com 'carencia' (ms), espera antes:
   * se alguém ainda está lendo a versão antiga (ou dois envios do mesmo arquivo se cruzaram), nada quebra.
   */
  async _deleteOrphans(parts, carencia) {
    if (!parts || !parts.length) return;
    if (carencia) { const t = setTimeout(() => this._deleteOrphans(parts).catch(() => {}), carencia); if (t.unref) t.unref(); return; }
    const used = this.index.usedTags();
    // apaga só mensagens dos canais do TeleDisco (principal e pastas); conversas importadas nunca são apagadas
    const grupos = new Map();
    for (const x of parts) {
      if (x.chat && !x.dono) continue;
      const messageTag = tagMsg(x);
      if (used.has(messageTag)) { this._deferredOrphans.delete(messageTag); continue; }
      if (this._pinnedMessageCounts.has(messageTag)) { this._deferredOrphans.set(messageTag, x); continue; }
      const k = x.chat ? JSON.stringify(x.chat) : '';
      if (!grupos.has(k)) grupos.set(k, new Set());
      grupos.get(k).add(x.msgId);
    }
    for (const [k, ids] of grupos) {
      try { await this.storage.deleteMessages([...ids], k ? JSON.parse(k) : null); } catch (e) { this.log('Could not delete old messages', e.message); }
    }
  }

  async _delete(req, res, p) {
    const wasTrashed = this.ganchos.toTrash ? this.ganchos.toTrash(p) : false;
    const manter = this.ganchos.antesDeApagar ? this.ganchos.antesDeApagar(p) : false;
    const removed = this.index.remove(p);
    if (!manter && !wasTrashed) await this._deleteOrphans(removed);
    res.writeHead(204);
    res.end();
  }

  async _mkcol(req, res, p) {
    await this._readBody(req);
    if (this.index.get(p)) { res.writeHead(405); return res.end(); }
    const parent = this.index.get(parentOf(p));
    if (!parent) { res.writeHead(409); return res.end(); }
    this.index.mkdir(p);
    if (this.ganchos.aoCriarPasta) this.ganchos.aoCriarPasta(p);
    res.writeHead(201);
    res.end();
  }

  async _moveCopy(req, res, p) {
    const destHeader = req.headers.destination;
    if (!destHeader) { res.writeHead(400); return res.end('Missing Destination'); }
    let dest;
    try { dest = norm(decodeURIComponent(new URL(destHeader, 'http://x').pathname)); } catch { res.writeHead(400); return res.end(); }
    const overwrite = (req.headers.overwrite || 'T').toUpperCase() !== 'F';
    const existed = !!this.index.get(dest);
    if (existed && overwrite && this.ganchos.toTrash) this.ganchos.toTrash(dest);
    const removed = req.method === 'MOVE' ? this.index.move(p, dest, overwrite) : this.index.copy(p, dest, overwrite);
    await this._deleteOrphans(removed);
    if (this.ganchos.aoMover) this.ganchos.aoMover(p, dest, req.method === 'COPY');
    res.writeHead(existed ? 204 : 201);
    res.end();
  }

  async _lock(req, res, p) {
    await this._readBody(req);
    const token = 'opaquelocktoken:' + crypto.randomUUID();
    if (!this.index.get(p)) {
      // Windows cria arquivo vazio com LOCK antes do PUT
      const parent = this.index.get(parentOf(p));
      if (parent && parent.type === 'dir') this.index.putFile(p, { size: 0, parts: [] });
    }
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Lock-Token': `<${token}>` });
    res.end(`<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:"><D:lockdiscovery><D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-3600</D:timeout><D:locktoken><D:href>${token}</D:href></D:locktoken></D:activelock></D:lockdiscovery></D:prop>`);
  }
}

module.exports = { DriveServer, PART_SIZE };
