'use strict';
// Liga tudo: Telegram + índice + servidor local + montagem da unidade.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const { IndexStore, keyOf, norm } = require('./index-store');
const recycleBin = require('./recycle-bin');
const { TelegramStorage, validarChave } = require('./telegram');
const { DriveServer } = require('./webdav');
const { Mounter, winfspInstalled, freeLetters, limparCacheAntigo } = require('./mount');
const { lerChaveEmbutida } = require('./chave-api');
const QRCode = require('qrcode');
const { importarConversas, importarCanalPrincipal, mesclarIndices, migrarCategorias, reconciliarMensagensPrincipal } = require('./sync');
const { Pastas } = require('./pastas');
const { Miniaturas } = require('./miniaturas');
const archivesMod = require('./archives');
const { catalog: archiveCatalog, ExtractionJobs, findExtractor } = archivesMod;
const cifra = require('./cifra');
const { OperationJournal } = require('./operation-journal');
const { reconnectDelayMs, isPermanentReconnectError } = require('./recovery-policy');
const { getPerformanceMonitor } = require('./performance-monitor');
const proxyModule = require('./proxy');
const busca = require('./busca');
const dedupe = require('./dedupe');
const versoes = require('./versoes');
const backupMod = require('./backup');
const { Vigia } = require('./vigia');
const { Checkpoints } = require('./checkpoints');
const { enviarArquivoLocal } = require('./envio-local');
const syncRemoto = require('./sync-remoto');
const PORTA_LAN = 8484;   // fixed default so a phone can keep the same address between sessions
const previaConteudo = require('./previas-conteudo');

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2); // 00xx -> +xx
  if (d.length < 8) throw new Error('Incomplete number. Include the country code, e.g. +1 555 000 0000');
  return '+' + d;
}

const comTempo = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))]);
const redigirLog = (text) => String(text)
  .replace(/\b[0-9a-f]{32}\b/gi, '[redacted-secret]')
  .replace(/\b[A-Za-z0-9_-]{80,}\b/g, '[redacted-token]')
  .replace(/\+?\d[\d ()-]{7,}\d/g, '[redacted-phone]');
const categoriaLog = (text) => /telegram|session|sign.?in|reconnect|FloodWait/i.test(text) ? 'account'
  : /upload|transfer|telegram parts/i.test(text) ? 'transfer'
    : /index|sync|folder|channel/i.test(text) ? 'sync'
      : /mount|drive|WebDAV|rclone|WinFsp/i.test(text) ? 'drive' : 'application';

class Engine {
  /**
   * @param {object} o
   * @param {string} o.dataDir  pasta de dados (índice, cache, temporários)
   * @param {string} o.rclonePath
   * @param {(cfg:object)=>void} o.saveConfig  persiste config (segredos já cifrados pelo main)
   * @param {object} o.config   config atual {apiId, apiHash, session, channel, letter, cacheSizeGB, lastBackupMsgId}
   */
  constructor({ dataDir, rclonePath, config, saveConfig, log, onState, onTransfer }) {
    this.dataDir = dataDir;
    this.config = config || {};
    this.saveConfig = saveConfig || (() => {});
    this.logLines = [];
    this.logEvents = [];
    this.log = (...a) => {
      const at = Date.now();
      const message = redigirLog(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')).slice(0, 2000);
      const event = { at, level: 'info', category: categoriaLog(message), message };
      const line = `[${new Date(at).toLocaleTimeString('en-US')}] ${message}`;
      this.logEvents.push(event); this.logLines.push(line);
      if (this.logEvents.length > 300) this.logEvents.shift();
      if (this.logLines.length > 300) this.logLines.shift();
      if (log) log(line);
      this._emit();
    };
    this.onState = onState || (() => {});
    this.onTransfer = onTransfer || (() => {});
    this.tg = null;
    this.index = new IndexStore(path.join(dataDir, 'indice.json'));
    this.operationJournal = new OperationJournal(path.join(dataDir, 'operations-journal.json'));
    this.checkpoints = new Checkpoints(path.join(dataDir, 'checkpoints.json'));
    this.backupRodando = false;
    this.backupErro = null;
    this._backupTimer = null;
    this.vigia = new Vigia({ fsWatch: process.platform === 'win32' ? require('fs').watch : null, log: this.log, aoMudar: () => this._agendarBackupDeVigia() });
    this._health = { lastTelegramSuccessAt: null, lastTelegramErrorAt: null, lastTelegramError: null, reconnectAttempts: 0 };
    this.performanceMonitor = getPerformanceMonitor();
    this._performanceHistory = [];
    this._resourcePressure = 'normal';
    this._pressureRelaxCount = 0;
    this._performanceTimer = setInterval(() => this._samplePerformance(), 5000);
    if (this._performanceTimer.unref) this._performanceTimer.unref();
    this.server = null;
    this.mounter = new Mounter({ rclonePath, cacheDir: path.join(this._pastaCache(), 'cache'), log: this.log });
    this.mounter.onUnexpectedExit = () => { this.miniaturas.parar(); this.log('The drive was unmounted unexpectedly.'); this._emit(); };
    this.miniaturas = new Miniaturas({ dir: dataDir, index: this.index, letra: () => (this.mounter.mode === 'rclone' ? this.mounter.letter : null), log: this.log, onChange: () => this._emit() });
    this.user = null;
    // reconectando | desconectado | aguardando-qr | aguardando-codigo | aguardando-senha | conectado | montado
    this.status = this.config.session && this._api() ? 'reconectando' : 'desconectado';
    this._backupTimer = null;
    this._backingUp = false;
    this._integrityCheck = null;
    this._integrityBusy = false;
    this.index.onChange = () => { this._archiveCatalogRev = -1; this._scheduleBackup(); this._emit(); };
    this.pastas = new Pastas(this);
    this.archiveJobs = new ExtractionJobs({ onChange: () => this._emit() });
    this._archiveCatalogRev = -1;
    this._archiveCatalogCache = [];
  }

  /** Onde ficam os caches (padrão: pasta de dados; a pessoa pode escolher outro disco em Opções). */
  _pastaCache() { return this.config.pastaCache || this.dataDir; }
  _limitePrevias() { const mb = this.config.cachePreviasMB; return mb === undefined || mb === null ? 1024 : Math.max(0, Number(mb) || 0); }
  _limiteUploadKBps() { const kbps = Number(this.config.uploadLimitKBps); return Number.isFinite(kbps) ? Math.max(0, Math.min(10240, kbps)) : 0; }
  _cacheMaxAgeDays() { const days = Number(this.config.cacheMaxAgeDays); return Number.isFinite(days) ? Math.max(0, Math.min(365, days)) : 0; }
  /** Duplicate detection is on unless the user turned it off in Options. */
  _dedupeAtivo() { return this.config.dedupe !== false; }
  /** How many previous versions of each file to keep (0 = off). */
  _versoesMax() { const n = Number(this.config.versoesMax); return Number.isFinite(n) ? Math.max(0, Math.min(20, Math.floor(n))) : versoes.MAX_POR_ARQUIVO; }

  async refreshLetters() { this._letters = await freeLetters(this.mounter.letter); this._emit(); return this._letters; }

  _resourceProfile() {
    return ['performance', 'balanced', 'data-saver', 'low-memory', 'custom'].includes(this.config.resourceProfile) ? this.config.resourceProfile : 'balanced';
  }

  _applyResourcePolicy(system = this.performanceMonitor.snapshot()) {
    if (!this.tg || typeof this.tg.setResourceLimits !== 'function') return;
    const rss = system.rssBytes || 0, free = system.systemMemoryFreeBytes || 0;
    const appCpu = Number.isFinite(system.appCpuPercent) ? system.appCpuPercent : 0;
    const systemCpu = Number.isFinite(system.systemCpuPercent) ? system.systemCpuPercent : 0;
    const high = appCpu >= 88 || systemCpu >= 90 || rss >= 1536 * 1024 * 1024 || (free > 0 && free < 512 * 1024 * 1024);
    const elevated = !high && (appCpu >= 72 || systemCpu >= 75 || rss >= 1024 * 1024 * 1024 || (free > 0 && free < 1024 * 1024 * 1024));
    const observedMode = high ? 'high' : elevated ? 'elevated' : 'normal';
    const rank = { normal: 0, elevated: 1, high: 2 };
    if (rank[observedMode] > rank[this._resourcePressure]) { this._resourcePressure = observedMode; this._pressureRelaxCount = 0; }
    else if (rank[observedMode] < rank[this._resourcePressure]) {
      if (++this._pressureRelaxCount >= 3) { this._resourcePressure = observedMode; this._pressureRelaxCount = 0; }
    } else this._pressureRelaxCount = 0;
    const mode = this._resourcePressure;
    const profile = this._resourceProfile();
    const lowMemory = profile === 'low-memory';
    const background = profile === 'data-saver' || lowMemory ? 0 : (profile === 'performance' || profile === 'custom') ? 2 : 1;
    const limits = high ? { readActive: 4, readBackground: 0, ramCacheBytes: 8 * 1024 * 1024, messageCacheEntries: 128 }
      : elevated ? { readActive: 6, readBackground: Math.min(1, background), ramCacheBytes: 16 * 1024 * 1024, messageCacheEntries: 256 }
        : { readActive: 8, readBackground: background, ramCacheBytes: 32 * 1024 * 1024, messageCacheEntries: 512 };
    if (lowMemory) Object.assign(limits, { readActive: 2, readBackground: 0, ramCacheBytes: 4 * 1024 * 1024, messageCacheEntries: 64 });
    limits.prefetchEnabled = profile !== 'data-saver' && !lowMemory && !high;
    this.tg.setResourceLimits(limits);
    this._syncThumbnailPolicy();
    if (this.server) this.server.maxConcurrentUploads = lowMemory || high || elevated ? 1 : 2;
  }

  _samplePerformance() {
    const system = this.performanceMonitor.snapshot();
    this._applyResourcePolicy(system);
    const webdav = this.server ? this.server.readPerformanceStats() : null;
    const reads = this.tg && this.tg.readCacheInfo ? this.tg.readCacheInfo() : null;
    const sample = {
      at: system.at, appCpuPercent: system.appCpuPercent, systemCpuPercent: system.systemCpuPercent,
      rssBytes: system.rssBytes, heapUsedBytes: system.heapUsedBytes,
      uploadBytesPerSecond: webdav ? webdav.uploadBytesPerSecond : 0,
      remoteReadBytesPerSecond: webdav ? webdav.remoteBytesPerSecond : (reads ? reads.remoteBytesPerSecond : 0),
      activeReadRequests: webdav ? webdav.activeReadRequests : 0,
      activeUploads: webdav ? webdav.activeUploads : 0,
      queuedUploads: webdav ? webdav.queuedUploads : 0,
      activeTelegramReads: reads ? reads.active : 0, queuedTelegramReads: reads ? reads.queued : 0,
      ramCacheBytes: reads ? reads.bytes : 0, diskPreviewCacheBytes: this.tg && this.tg.previas ? this.tg.previas.total : 0,
      prefetchActive: this.tg ? this.tg._trabalhando || 0 : 0,
      archiveJobs: this.archiveJobs ? [...this.archiveJobs.jobs.values()].filter((job) => ['running', 'testing', 'validating'].includes(job.status)).length : 0,
      syncActive: !!this._sync, resourcePressure: this._resourcePressure,
    };
    this._performanceHistory.push(sample);
    if (this._performanceHistory.length > 120) this._performanceHistory.shift();
    this._emit();
  }

  setResourceProfile(profile) {
    this.config.resourceProfile = ['performance', 'balanced', 'data-saver', 'low-memory', 'custom'].includes(profile) ? profile : 'balanced';
    this._applyResourcePolicy();
    this.saveConfig(this.config);
    this._emit();
    return this.config.resourceProfile;
  }

  _syncThumbnailPolicy() {
    if (!this.miniaturas || !this.mounter) return;
    const shouldRun = this.mounter.mode === 'rclone' && this.config.miniaturas !== false && this._resourceProfile() !== 'low-memory' && this._resourcePressure === 'normal';
    if (shouldRun && !this.miniaturas.ativo) this.miniaturas.iniciar(2000);
    else if (!shouldRun && this.miniaturas.ativo) this.miniaturas.parar();
  }

  _emit() { clearTimeout(this._emitT); this._emitT = setTimeout(() => this.onState(this.state()), 100); }

  _archiveCatalog() {
    if (this._archiveCatalogRev !== this.index.rev) {
      this._archiveCatalogCache = archiveCatalog([...this.index.nodes.values()].filter((n) => n.type === 'file'));
      this._archiveCatalogRev = this.index.rev;
    }
    return this._archiveCatalogCache;
  }

  _archiveJobsState() {
    return [...this.archiveJobs.jobs.values()].map((job) => ({
      ...job,
      readStats: this.server && typeof this.server.archiveReadStats === 'function' ? this.server.archiveReadStats(job.id) : null,
    }));
  }

  state() {
    const s = this.index.stats();
    const files = [...this.index.nodes.values()].filter((n) => n.type === 'file');
    const topFive = (compare) => {
      const top = [];
      for (const n of files) {
        let i = top.findIndex((x) => compare(n, x) < 0);
        if (i < 0) i = top.length;
        if (i < 5) { top.splice(i, 0, n); if (top.length > 5) top.pop(); }
      }
      return top.map((n) => ({ path: n.path, size: n.size || 0, mtime: n.mtime || 0 }));
    };
    return {
      status: this.status,
      connection: this.conexaoInfo(),
      theme: this.config.theme === 'light' ? 'light' : 'dark',
      language: this.config.language === 'si' ? 'si' : 'en',
      glass: ['low', 'balanced', 'high', 'off'].includes(this.config.glass) ? this.config.glass : 'balanced',
      semRede: !!this._semRede,
      user: this.user,
      hasApi: !!this._api(),
      apiKey: this.apiKeySource(),
      phone: this._phone || '',
      qr: this.qr,
      channel: this.config.channel ? { title: this.config.channel.title } : null,
      mounted: this.mounter.letter ? { letter: this.mounter.letter, mode: this.mounter.mode } : null,
      letter: this.config.letter || 'T',
      cacheSizeGB: this.config.cacheSizeGB || 10,
      modoEnvio: this.config.modoEnvio === 'cache' ? 'cache' : 'direto',
      uploadLimitKBps: this._limiteUploadKBps(),
      pastaCache: this._pastaCache(),
      cachePreviasMB: this._limitePrevias(),
      cacheMaxAgeDays: this._cacheMaxAgeDays(),
      resourceProfile: this._resourceProfile(),
      dedupe: { ativo: this._dedupeAtivo(), ...dedupe.resumo(this.index) },
      backup: this.backupInfo(),
      lan: this.lanInfo(),
      versoes: { max: this._versoesMax(), ...versoes.resumo(this.index) },
      cifra: this._cifraInfo(),
      freeLetters: this._letters || [],
      winfsp: winfspInstalled(),
      rclone: this.mounter.hasRclone(),
      stats: s,
      largestFiles: topFive((a, b) => (b.size || 0) - (a.size || 0)),
      recentFiles: topFive((a, b) => (b.mtime || 0) - (a.mtime || 0)),
      activity: this._atividadeVisivel(),
      uploadsPaused: !!(this.server && this.server.uploadsPaused),
      recycleBin: recycleBin.list(this.index),
      syncConflicts: this.index.meta.syncConflicts || [],
      integrityCheck: this._integrityCheck,
      diagnostics: this.diagnostics(),
      log: this.logLines.slice(-80),
      logEvents: this.logEvents.slice(-80),
      dataDir: this.dataDir,
      sync: this._syncInfo(),
      previas: this.tg && this.tg.previas ? this.tg.previas.info() : null,
      miniaturas: { ...this.miniaturas.info(), ligado: this.config.miniaturas !== false, pausadoPorPerfil: this.config.miniaturas !== false && this._resourceProfile() === 'low-memory', pausadoPorRecursos: this.config.miniaturas !== false && this._resourceProfile() !== 'low-memory' && this._resourcePressure !== 'normal' },
      archives: this._archiveCatalog(),
      archiveJobs: this._archiveJobsState(),
      rangeCache: this.tg && typeof this.tg.readCacheInfo === 'function' ? this.tg.readCacheInfo() : null,
      performance: {
        telegramReads: this.tg && typeof this.tg.readCacheInfo === 'function' ? this.tg.readCacheInfo() : null,
        previewCache: this.tg && this.tg.previas ? this.tg.previas.info() : null,
        webdav: this.server && typeof this.server.readPerformanceStats === 'function' ? this.server.readPerformanceStats() : null,
        mountedDrive: this.mounter.letter ? { mounted: true, letter: this.mounter.letter, mode: this.mounter.mode, rcloneProcessAlive: this.mounter.mode === 'rclone' ? !!(this.mounter.proc && this.mounter.proc.exitCode === null) : null } : { mounted: false },
        system: this.performanceMonitor.snapshot(), accountHistory: this._performanceHistory.slice(),
        resourcePolicy: { profile: this._resourceProfile(), pressure: this._resourcePressure, maxTelegramReads: this.tg ? this.tg._maxReadActive : null, maxBackgroundReads: this.tg ? this.tg._maxReadBackground : null, maxConcurrentUploads: this.server ? this.server.maxConcurrentUploads : null },
      },
    };
  }

  /**
   * Transferências mostradas na tela. Leituras pequenas (o Windows montando ícones/miniaturas e o
   * pré-carregador) ficam ocultas: só aparece download de verdade (cópia, abrir arquivo grande).
   */
  _atividadeVisivel() {
    if (!this.server) return [];
    const mini = this.miniaturas.atual ? this.miniaturas.atual.split('/').pop() : null;
    return [...this.server.active.values()]
      .filter((a) => a.type !== 'baixando' || (a.name !== mini && a.done >= 8 * 1024 * 1024))
      .map((a) => ({ id: a.id, type: a.type, name: a.name, done: a.done, total: a.total, paused: a.type === 'enviando' && this.server.uploadsPaused }));
  }

  _newClient(session) {
    if (this.tg) this.tg.disconnect();
    const k = this._api();
    if (!k) throw new Error('App key not configured.');
    const lim = this._limitePrevias();
    this.tg = new TelegramStorage({ apiId: k.apiId, apiHash: k.apiHash, session: session === undefined ? this.config.session : session, log: this.log, cacheDir: lim > 0 ? path.join(this._pastaCache(), 'previas') : null, uploadLimitKBps: this._limiteUploadKBps(), cacheMaxAgeDays: this._cacheMaxAgeDays(), proxy: proxyModule.fromConfig(this.config) });
    if (this.tg.previas) this.tg.previas.limite = lim * 1024 * 1024;
    this._carregarChave();
    this._applyResourcePolicy();
  }

  // ---------- Connection route (proxy) ----------
  /** Renderer-safe view of the saved route. Never carries the secret or the proxy password. */
  conexaoInfo() {
    const info = proxyModule.publicSettings(this.config);
    return {
      ...info,
      active: !!(this.tg && this.tg.client && this.tg.client.connected),
      inUse: (this.tg && this.tg.proxyLabel) || null,
    };
  }

  /**
   * Saves a new connection route and reconnects through it when nothing depends on the current
   * Telegram client. A mounted drive keeps its current route until it is mounted again, because the
   * local WebDAV server holds the client it was created with.
   */
  async aplicarConexao(settings) {
    const s = proxyModule.toConfig(this.config, this._comSegredosSalvos(settings));
    this.saveConfig(this.config);
    const label = proxyModule.describe(s);
    this.log(`Connection route set to ${label}.`);
    let applied = 'next-sign-in';
    if (this.config.session) {
      if (this.mounter.letter) applied = 'next-connect';
      else if (this.status === 'conectado' || this.status === 'reconectando') { this._reiniciarRota(); applied = 'now'; }
    } else if (this.status === 'aguardando-qr') {
      // A QR code already on screen was produced through the old route: start it again so the new
      // route is what the phone actually talks to.
      this.cancelQr();
      this.startQr().catch((e) => this.log('Could not restart the QR code on the new route:', e.message));
      applied = 'restarted-qr';
    } else if (this.status === 'aguardando-codigo' || this.status === 'aguardando-senha') {
      applied = 'after-sign-in';
    }
    this._emit();
    return { applied, label, connection: this.conexaoInfo() };
  }

  /**
   * The form never echoes a saved secret back to the window, so an empty secret/password field means
   * "keep the one already stored" while the route type and host stay the same.
   */
  _comSegredosSalvos(settings) {
    const entrada = settings && typeof settings === 'object' ? { ...settings } : {};
    const atual = proxyModule.fromConfig(this.config);
    if (entrada.type === 'mtproxy' && !String(entrada.secret || '').trim() && atual.secret) entrada.secret = atual.secret;
    if (entrada.type === 'socks5' && !entrada.password && atual.password && String(entrada.username || '') === atual.username) entrada.password = atual.password;
    return entrada;
  }

  _reiniciarRota() {
    if (this.status === 'reconectando') this.pararReconexao();
    if (this.tg) this.tg.disconnect().catch(() => {});
    this.status = 'reconectando';
    this.log('Reconnecting through the new connection route...');
    this._emit();
    this.resume().catch((e) => this.log('Reconnect through the new route failed:', e.message));
  }

  /**
   * Verifies a candidate route before it is saved: TCP reachability first, then a real Telegram
   * handshake when this copy has an app key. It never changes the saved route.
   */
  async testarConexao(settings) {
    const s = proxyModule.normalizeSettings(this._comSegredosSalvos(settings));
    const tcp = await proxyModule.probeRoute(s);
    if (!tcp.ok) return { ...tcp, ok: false, telegram: null };
    const k = this._api();
    if (!k) return { ...tcp, telegram: null, message: `${tcp.message} Telegram itself was not contacted because this copy has no app key.` };
    try {
      await validarChave(k.apiId, k.apiHash, s);
      return { ...tcp, ok: true, telegram: true, message: `${tcp.message} Telegram answered through this route.` };
    } catch (e) {
      return { ...tcp, ok: false, telegram: false, message: `${tcp.message} But Telegram could not be reached through it: ${e.message}` };
    }
  }

  // ---------- Criptografia opcional dos arquivos ----------
  _carregarChave() {
    if (!this.tg) return;
    this.tg.chave = null;
    if (!this.config.chaveCifra) return;
    try {
      const k = Buffer.from(this.config.chaveCifra, 'base64');
      const cofre = this.index.meta.cifra;
      if (k.length === 32 && (!cofre || !cofre.id || cofre.id === cifra.idChave(k))) this.tg.chave = k;
    } catch {}
  }

  _cifraInfo() {
    const cofre = this.index.meta.cifra;
    const temChave = !!(this.tg && this.tg.chave);
    return { ligado: !!this.config.cifrar && temChave, existe: !!cofre, desbloqueada: temChave, precisaSenha: !!cofre && !temChave, id: (cofre && cofre.id) || null };
  }

  _guardarChave(k) {
    this.config.chaveCifra = k.toString('base64');
    if (this.tg) this.tg.chave = k;
  }

  /** Liga a criptografia dos próximos envios. 1ª vez cria a chave; depois só confere a senha. */
  async ligarCifra(senha) {
    if (!this.tg) throw new Error('Sign in to Telegram first.');
    await this.buscarMudancas().catch(() => {}); // outro PC pode já ter criado a chave
    let k;
    if (this.index.meta.cifra && this.tg.chave && !senha) k = this.tg.chave; // já desbloqueada neste PC
    else if (this.index.meta.cifra) k = cifra.abrirCofre(this.index.meta.cifra, senha);
    else {
      const r = cifra.criarCofre(senha);
      k = r.chave;
      this.index.meta.cifra = r.cofre;
      this.index.changed();
      this.log('Encryption key created. Keep the password: without it nobody can open the encrypted files.');
    }
    this._guardarChave(k);
    this.config.cifrar = true;
    this.saveConfig(this.config);
    this.log('Encryption on: the next uploaded files are encrypted.');
    this._emit();
    return this._cifraInfo();
  }

  desligarCifra() {
    this.config.cifrar = false;
    this.saveConfig(this.config);
    this.log('Encryption off for the next uploads (files already encrypted still open).');
    this._emit();
    return this._cifraInfo();
  }

  /** Outro computador: digita a senha para abrir os arquivos cifrados. */
  desbloquearCifra(senha) {
    if (!this.index.meta.cifra) throw new Error('No encrypted files in this account.');
    this._guardarChave(cifra.abrirCofre(this.index.meta.cifra, senha));
    this.saveConfig(this.config);
    this.log('Encryption password accepted: the encrypted files open on this computer now.');
    this._emit();
    return this._cifraInfo();
  }

  trocarSenhaCifra(atual, nova) {
    if (!this.index.meta.cifra) throw new Error('Encryption is not turned on yet.');
    const k = cifra.abrirCofre(this.index.meta.cifra, atual);
    this.index.meta.cifra = cifra.embrulhar(k, nova);
    this.index.changed();
    this._guardarChave(k);
    this.saveConfig(this.config);
    this.log('Encryption password changed.');
    this._emit();
    return this._cifraInfo();
  }

  /**
   * Kit de recuperação: o cofre (chave-mestra embrulhada com a senha) num arquivo local.
   * Serve para quando o índice do canal se perde mas a senha continua com a pessoa.
   * Nunca contém a chave em claro — restaurar ainda exige a senha.
   */
  recoveryKit() {
    const cofre = this.index.meta.cifra;
    if (!cofre) return null;
    return {
      app: 'Tele2Drive',
      kind: 'encryption-recovery-kit',
      version: 1,
      keyId: cofre.id || null,
      wrappedKey: cofre,
      createdAt: new Date().toISOString(),
      note: 'This file holds the encryption key wrapped with your password. It is useless without the password. Keep both, in different places.',
    };
  }

  /** Chave própria (avançado) tem prioridade; senão usa a embutida no app. */
  _api() {
    if (this.config.apiId && this.config.apiHash) return { apiId: this.config.apiId, apiHash: this.config.apiHash };
    return lerChaveEmbutida();
  }

  /** Which app key this install uses: one the user typed in, or the one embedded in the build. */
  apiKeySource() {
    if (this.config.apiId && this.config.apiHash) return { source: 'user', apiId: String(this.config.apiId) };
    const k = lerChaveEmbutida();
    return k ? { source: 'builtin', apiId: String(k.apiId) } : { source: 'none', apiId: null };
  }

  /**
   * Saves a user-supplied Telegram app key. The existing session was created with the old
   * key, so it is dropped: the next login uses the new one. Returns { apiId }.
   */
  async setApiKey(apiId, apiHash) {
    const id = String(apiId || '').trim();
    const hash = String(apiHash || '').trim().toLowerCase();
    if (!/^\d{5,12}$/.test(id)) throw new Error('api_id must be 5 to 12 digits.');
    if (!/^[0-9a-f]{32}$/.test(hash)) throw new Error('api_hash must be 32 hexadecimal characters (0-9, a-f).');
    const mudou = String(this.config.apiId || '') !== id || String(this.config.apiHash || '') !== hash;
    this.config.apiId = id;
    this.config.apiHash = hash;
    if (mudou && this.config.session) await this.logout();
    else { this.saveConfig(this.config); this._emit(); }
    return { apiId: id };
  }

  /** Goes back to the key embedded in this build (if any). Drops the session when it changes. */
  async clearApiKey() {
    if (!this.config.apiId && !this.config.apiHash) return true;
    delete this.config.apiId;
    delete this.config.apiHash;
    if (this.config.session) await this.logout();
    else { this.saveConfig(this.config); this._emit(); }
    return true;
  }

  // ---------- Login por QR Code ----------
  async startQr() {
    if (this._qrCancel) return; // já rodando
    if (this.status === 'reconectando') return; // ainda entrando com o login salvo
    const cancel = { cancelled: false };
    this._qrCancel = cancel;
    try {
      this._newClient('');
      await this.tg.connect();
      this.status = 'aguardando-qr';
      this._emit();
      const r = await this.tg.qrLogin(async (url, expires) => {
        if (cancel.cancelled) return;
        const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 320, color: { dark: '#04121a', light: '#ffffff' } });
        this.qr = { dataUrl, expires };
        this._emit();
      }, cancel);
      this.qr = null;
      if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
      await this._afterLogin();
      return r;
    } catch (e) {
      this.qr = null;
      if (e.cancelled) return { cancelled: true };
      if (this.status === 'aguardando-qr') this.status = 'desconectado';
      this._emit();
      throw e;
    } finally {
      if (this._qrCancel === cancel) this._qrCancel = null;
    }
  }

  cancelQr() {
    const c = this._qrCancel;
    if (!c) return;
    c.cancelled = true;
    if (c.wake) c.wake();
    this._qrCancel = null;
    this.qr = null;
    if (this.status === 'aguardando-qr') this.status = 'desconectado';
    this._emit();
  }

  /**
   * Ao abrir o app: entra com o login salvo. Sem internet (PC acabou de ligar), tenta de novo sozinho
   * até conseguir. Só pede login de novo se o Telegram disser que a sessão foi encerrada.
   */
  async resume() {
    if (!this._api() || !this.config.session) { this.log(`No saved login (key: ${this._api() ? 'ok' : 'missing'}, session: ${this.config.session ? 'ok' : 'empty'}). Showing login.`); this.status = 'desconectado'; this._emit(); return false; }
    this.log('Signing in with the saved login...');
    this.status = 'reconectando';
    this._emit();
    for (let t = 0; this.status === 'reconectando'; t++) {
      try {
        this._newClient();
        await comTempo(this.tg.connect(), 25000);
        const r = await comTempo(this.tg.sessaoValida(), 25000);
        if (r === false) {
          this.log('Telegram ended this session (removed under Devices?). Sign in again.');
          this.config.session = ''; this.saveConfig(this.config);
          this.status = 'desconectado'; this._emit();
          return false;
        }
        if (this.status !== 'reconectando') return false;
        await this._afterLogin();
        return true;
      } catch (e) {
        if (this.status !== 'reconectando') return false;
        const detail = String(e.errorMessage || e.message || 'connection error').slice(0, 240);
        this._health.lastTelegramErrorAt = Date.now(); this._health.lastTelegramError = detail;
        // Credential/configuration failures won't heal through retries. Preserve saved credentials and let the user decide.
        if (isPermanentReconnectError(detail)) {
          this.status = 'desconectado'; this._semRede = false;
          this.log(`Telegram reported a non-retryable account/configuration error (${detail}). Saved login was preserved; review the account settings.`);
          this._emit(); return false;
        }
        const delayMs = reconnectDelayMs(t);
        const seg = Math.max(1, Math.round(delayMs / 1000));
        this._health.reconnectAttempts = t + 1;
        this._semRede = true;
        this.log(`No connection to Telegram (${detail}). Retrying in about ${seg}s (attempt ${t + 1}; capped backoff with jitter).`);
        this._emit();
        await new Promise((res) => { this._acordar = res; setTimeout(res, delayMs); });
      } finally { this._semRede = this.status === 'reconectando' && this._semRede; }
    }
    return false;
  }

  /** "Entrar com outra conta" enquanto reconecta. */
  pararReconexao() {
    if (this.status !== 'reconectando') return;
    this.status = 'desconectado';
    if (this._acordar) this._acordar();
    if (this.tg) this.tg.disconnect();
    this._emit();
  }

  async sendCode(phone) {
    phone = normalizaTelefone(phone);
    this.cancelQr();
    this._newClient('');
    await this.tg.connect();
    const r = await this.tg.sendCode(phone);
    this.status = 'aguardando-codigo';
    this.log('Code sent to', phone, r.viaApp ? '(in the Telegram app)' : '(by SMS)');
    this._emit();
    return r;
  }

  async signIn(code) {
    const r = await this.tg.signIn(code);
    if (r.needPassword) { this.status = 'aguardando-senha'; this._emit(); return r; }
    await this._afterLogin();
    return r;
  }

  async checkPassword(pw) {
    await this.tg.checkPassword(pw);
    await this._afterLogin();
    return { ok: true };
  }

  async _afterLogin() {
    this.qr = null;
    this.config.session = this.tg.sessionString();
    // com tempo limite: se o Telegram não responder (ex.: app fechado à força há pouco), tenta de novo
    this.user = await comTempo(this.tg.me(), 30000);
    this.log('Signed in as', this.user.name || this.user.phone);
    this._health.lastTelegramSuccessAt = Date.now(); this._health.lastTelegramError = null;
    this._health.reconnectAttempts = 0;
    const ch = await comTempo(this.tg.ensureChannel(this.config.channel), 60000);
    if (ch.created) this.log('Private channel created:', ch.title);
    else this.log('Using channel:', ch.title || this.config.channel?.title);
    this.config.channel = { id: ch.id, hash: ch.hash, title: ch.title || this.config.channel?.title || 'Tele2Drive' };
    this.saveConfig(this.config);
    await this._loadIndex(ch.created);
    this._carregarChave();
    if (this.index.meta.cifra && !this.tg.chave) this.log('This account has encrypted files: enter the password in Options > Encryption to open them on this computer.');
    this.status = 'conectado';
    await this._startServer();
    this._iniciarTimers();
    this._emit();
    if (this.onLoggedIn) this.onLoggedIn();
  }

  async _loadIndex(fresh) {
    const hasLocal = this.index.load();
    if (fresh) { if (!hasLocal) this.index.saveNow(); return; }
    try {
      const remoto = await this.tg.findLatestIndex(hasLocal ? this.config.lastBackupMsgId : null);
      if (remoto && !remoto.igual) {
        if (!hasLocal) {
          this.index.fromJSON(remoto.data);
          this.index.saveNow();
          this._gravarBase(remoto.data);
          this.config.lastBackupMsgId = remoto.msgId;
          this.saveConfig(this.config);
          this.log(`Index restored from Telegram (${this.index.stats().files} files).`);
        } else this._aplicarRemoto(remoto);
      }
    } catch (e) { this.log('Could not read the index from the channel:', e.message); }
    migrarCategorias(this.index, this.log);
    this.log(`Index: ${this.index.stats().files} files, ${this.index.stats().dirs} folders.`);
  }

  // ---------- Vários computadores: o índice no canal é mesclado com o local ----------
  _arqBase() { return path.join(this.dataDir, 'indice-base.json'); }
  _lerBase() { try { return JSON.parse(fs.readFileSync(this._arqBase(), 'utf8')); } catch { return null; } }
  _gravarBase(json) { try { fs.writeFileSync(this._arqBase(), JSON.stringify(json)); } catch {} }

  /** Junta o índice que outro computador salvou no canal com o deste computador. */
  _aplicarRemoto(remoto) {
    if (this.config.lastBackupMsgId && remoto.msgId <= this.config.lastBackupMsgId) return;
    const prevParts = [];
    for (const n of this.index.nodes.values()) {
      if (n.type === 'file') for (const pt of n.parts || []) if (!pt.chat || pt.dono) prevParts.push(pt);
    }
    const { json, igualAoRemoto } = mesclarIndices(this._lerBase(), this.index.toJSON(), remoto.data);
    const antes = this.index.stats().files;
    this.index.fromJSON(json);
    this.index.saveNow();
    this._gravarBase(remoto.data);
    this.config.lastBackupMsgId = remoto.msgId;
    this.saveConfig(this.config);
    if (!igualAoRemoto) this.index.changed(); // envia a versão juntada
    if (prevParts.length) this.apagarOrfas(prevParts).catch(() => {});
    this._carregarChave();
    const depois = this.index.stats().files;
    this.log(`Changes from another computer applied (${depois - antes >= 0 ? '+' : ''}${depois - antes} files).`);
    this._emit();
  }

  _serial(fn) {
    const r = (this._fila || Promise.resolve()).then(fn, fn);
    this._fila = r.catch(() => {});
    return r;
  }

  /** Procura no canal um índice mais novo salvo por outro computador. */
  buscarMudancas() {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return false;
      const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
      this._ultimaBusca = Date.now();
      if (!remoto || remoto.igual) { this._emit(); return false; }
      this._aplicarRemoto(remoto);
      return true;
    });
  }

  // ---------- Sincronização com as conversas do Telegram ----------
  _syncInfo() {
    const sy = this.index.meta.sync || {};
    const chats = Object.values(sy.chats || {});
    return {
      rodando: !!this._sync, progresso: this._syncProg || null, ultimo: sy.ultimo || null,
      marcadas: chats.filter((c) => c.on).length, auto: this.config.syncAuto !== false, ultimaBusca: this._ultimaBusca || null,
      modo: this.config.syncModo === 'horario' ? 'horario' : 'intervalo', intervaloMin: this._intervaloSync(), horario: this.config.syncHorario || '03:00',
      proxima: this._proximaSync(),
      filter: this.config.syncFilter || { categories: ['Photos', 'Videos', 'Music', 'Documents', 'Programs', 'Archives', 'Other'], maxSizeMB: 0 },
      pastas: this.pastas.lista(),
      conflitos: syncRemoto.conflitos(this.index),
      remoto: { auto: this.config.syncRemotoAuto !== false, intervaloMin: Math.max(1, Math.min(24 * 60, Number(this.config.syncRemotoMin) || 5)), ...syncRemoto.resumo(this.index) },
    };
  }

  async listarConversas() {
    if (!this.tg) throw new Error('Sign in to Telegram first.');
    const pastaIds = new Set(Object.values(this.index.meta.pastas || {}).map((e) => String(e.ref.id)));
    const lista = (await this.tg.listarConversas()).filter((c) => !(c.ref.type === 'channel' && (pastaIds.has(String(c.ref.id)) || (c.kind === 'canal' && c.criador && c.privado))));
    const salvas = this.index.meta.sync?.chats;
    for (const c of lista) {
      const s = salvas?.[c.key];
      c.on = s ? !!s.on : (!salvas && (c.kind === 'salvas' || c.criador)); // 1ª vez: Mensagens Salvas + o que é seu
      c.jaSincronizada = !!(s && s.lastId);
    }
    return lista;
  }

  _intervaloSync() { return Math.max(5, Math.min(24 * 60, Number(this.config.syncIntervaloMin) || 15)); }

  /** Quando será a próxima sincronização automática (ms), ou null se desligada. */
  _proximaSync() {
    if (this.config.syncAuto === false) return null;
    const ultimo = this._ultimaAuto || this.index.meta.sync?.ultimo || 0;
    if (this.config.syncModo === 'horario') {
      const [h, m] = String(this.config.syncHorario || '03:00').split(':').map(Number);
      const hoje = new Date(); hoje.setHours(h || 0, m || 0, 0, 0);
      let alvo = hoje.getTime();
      if (ultimo >= alvo || Date.now() - alvo > 6 * 3600 * 1000) alvo += 24 * 3600 * 1000; // já feita hoje (ou muito atrasada: amanhã)
      return alvo;
    }
    return Math.max(ultimo + this._intervaloSync() * 60 * 1000, this._inicioTimers ? this._inicioTimers + 20 * 1000 : 0);
  }

  salvarSync({ conversas, auto, modo, intervaloMin, horario, filter }) {
    if (modo !== undefined) this.config.syncModo = modo === 'horario' ? 'horario' : 'intervalo';
    if (intervaloMin !== undefined) this.config.syncIntervaloMin = Math.max(5, Math.min(24 * 60, Number(intervaloMin) || 15));
    if (horario !== undefined && /^\d{1,2}:\d{2}$/.test(String(horario))) this.config.syncHorario = String(horario).padStart(5, '0');
    if (filter !== undefined) {
      const valid = ['Photos', 'Videos', 'Music', 'Documents', 'Programs', 'Archives', 'Other'];
      this.config.syncFilter = { categories: [...new Set((filter.categories || []).filter((x) => valid.includes(x)))], maxSizeMB: Math.max(0, Math.min(2000, Number(filter.maxSizeMB) || 0)) };
      this.saveConfig(this.config);
    }
    if (modo !== undefined || intervaloMin !== undefined || horario !== undefined) this.saveConfig(this.config);
    const meta = this.index.meta;
    meta.sync = meta.sync || {};
    meta.sync.chats = meta.sync.chats || {};
    for (const c of conversas || []) {
      const old = meta.sync.chats[c.key];
      if (old && !!old.on === !!c.on && old.title === c.title) continue;
      if (!old && !c.on) continue;
      meta.sync.chats[c.key] = { ...(old || {}), key: c.key, title: c.title, kind: c.kind, ref: c.ref, on: !!c.on, at: Date.now() };
    }
    if (auto !== undefined) { this.config.syncAuto = !!auto; this.saveConfig(this.config); }
    this.index.changed();
    return this._syncInfo();
  }

  /** Traz para a unidade os arquivos novos das conversas marcadas. */
  sincronizar() {
    if (this._sync) return this._sync;
    this._sync = (async () => {
      try {
        await this.buscarMudancas().catch((e) => this.log('Could not check for changes:', e.message));
        await this.cicloPastas(true).catch((e) => this.log('Folders:', e.errorMessage || e.message));
        const chats = Object.values(this.index.meta.sync?.chats || {}).filter((c) => c.on);
        if (!chats.length) { this.index.meta.sync = this.index.meta.sync || {}; this.index.meta.sync.ultimo = Date.now(); this.index.changed(); return 0; }
        this.log(`Sincronizando ${chats.length} conversa(s)...`);
        this._emit();
        const n = await importarConversas(this.tg, this.index, chats, {
          log: this.log,
          progresso: (pr) => { this._syncProg = pr; this._emit(); },
          cancelado: () => this._parando,
          filter: this.config.syncFilter || { categories: ['Photos', 'Videos', 'Music', 'Documents', 'Programs', 'Archives', 'Other'], maxSizeMB: 0 },
        });
        this.index.meta.sync.ultimo = Date.now();
        this.index.changed();
        this.log(`Sync finished: ${n} new file(s) in the drive (Telegram folder).`);
        return n;
      } catch (e) {
        this.log('Sync failed:', e.errorMessage || e.message);
        throw e;
      } finally { this._sync = null; this._syncProg = null; this._emit(); }
    })();
    return this._sync;
  }

  _iniciarTimers() {
    this._pararTimers();
    this._parando = false;
    this._tBusca = setInterval(() => { if (!this._sync) this.buscarMudancas().catch((e) => this.log('Change check failed:', e.message)); }, 60 * 1000);
    // Multi-device: pull another computer's index on its own schedule, not only when asked.
    this._tRemoto = setInterval(() => {
      const ativo = this.config.syncRemotoAuto !== false;
      if (!ativo || this._sync || !this.tg || !this.tg.peer) return;
      const intervalo = Math.max(1, Math.min(24 * 60, Number(this.config.syncRemotoMin) || 5)) * 60 * 1000;
      if (this._ultimaBusca && Date.now() - this._ultimaBusca < intervalo) return;
      this.buscarMudancas().catch((e) => this.log('Remote index check failed:', e.message));
    }, 60 * 1000);
    if (this._tRemoto.unref) this._tRemoto.unref();
    // sincronização automática: a cada X minutos ou todo dia num horário (Sincronizar > agenda)
    this._inicioTimers = Date.now();
    const auto = () => {
      const prox = this._proximaSync();
      if (prox === null || Date.now() < prox || this._sync || !this._syncInfo().marcadas) return;
      this._ultimaAuto = Date.now();
      this.sincronizar().catch(() => {});
    };
    this._tSync = setInterval(auto, 30 * 1000);
    this._tSync1 = setTimeout(auto, 21 * 1000);
    const pastas = () => { if (!this._sync) this.cicloPastas(false).catch((e) => this.log('Folders:', e.errorMessage || e.message)); };
    this._tPastas = setInterval(pastas, 2 * 60 * 1000);
    this._tPastas1 = setTimeout(pastas, 10 * 1000);
    this._ligarBackup();
  }

  /** Pastas = canais: cria canais de pastas novas, detecta canais novos, traz o que chegou nos canais. */
  cicloPastas(completo) {
    return this._serial(async () => {
      if (!this.tg || !this.tg.peer) return;
      const meta = this.index.meta;
      if (!meta.pastasMigradas) { // versões antigas: as pastas que já existiam também ganham canal
        for (const n of this.index.list('/')) if (n.type === 'dir') { const t = this.pastas.topo(n.path); if (t) this.pastas.pendentes.add(t); }
        meta.pastasMigradas = true;
        this.index.changed();
      }
      await this.pastas.processarPendentes();
      await this.pastas.detectar();
      await this.pastas.importar();
      await importarCanalPrincipal(this.tg, this.index, this.log);
      const deviaReconciliar = completo || !this._ultimaReconciliacao || (Date.now() - this._ultimaReconciliacao >= 5 * 60 * 1000);
      if (deviaReconciliar) {
        this._ultimaReconciliacao = Date.now();
        await this.pastas.verificarApagados();
        await reconciliarMensagensPrincipal(this.tg, this.index, this.log, (p) => this.apagarOrfas(p));
      }
      this._emit();
    });
  }

  esquecerPasta(chave) {
    const r = this.pastas.esquecer(chave);
    this._emit();
    return this._syncInfo();
  }

  reativarPasta(chave) {
    const e = this.pastas.reativar(chave);
    this.log(`Folder ${e.path} back in the drive (channel "${e.title}").`);
    this.cicloPastas(false).catch(() => {});
    return this._syncInfo();
  }

  /** Apaga do Telegram as mensagens que nenhum arquivo usa mais (só nos canais do TeleDisco). */
  async apagarOrfas(partes) { if (this.server && partes && partes.length) await this.server._deleteOrphans(partes); }

  _pararTimers() {
    this._parando = true;
    clearInterval(this._tBusca); clearInterval(this._tRemoto); clearInterval(this._tSync); clearTimeout(this._tSync1); clearInterval(this._tPastas); clearTimeout(this._tPastas1);
    if (this._backupTimer) { clearInterval(this._backupTimer); this._backupTimer = null; }
    if (this.vigia) this.vigia.parar();
  }

  async _startServer() {
    if (this.server) return;
    this.token = crypto.randomBytes(24).toString('hex');
    const pa = this.pastas;
    this.server = new DriveServer({
      index: this.index, storage: this.tg, token: this.token, log: this.log, onActivity: () => this._emit(),
      ganchos: { chaveCifra: () => (this.config.cifrar && this.tg && this.tg.chave) || null, dedupeHit: (info) => { if (!this._dedupeAtivo()) return null; const hit = dedupe.procurarDuplicado(this.index, info); if (!hit) return null; const partes = dedupe.partesCompartilhadas(hit); return partes ? { path: hit.path, parts: partes } : null; }, guardarVersao: (node) => { const max = this._versoesMax(); if (max <= 0) return null; return versoes.guardar(this.index, node.path, node, { max }); }, podeAbrirCifrado: () => !!(this.tg && this.tg.chave), canalPara: (p) => pa.canalPara(p), aoCriarPasta: (p) => pa.aoCriarPasta(p), aoMover: (a, b, c) => pa.aoMover(a, b, c), antesDeApagar: (p) => pa.antesDeApagar(p), toTrash: (p) => { const top = this.pastas.topo(p); const e = this.pastas.entrada(top); const preserve = !!(e && !e.off && norm(p) === norm(top)); return !!recycleBin.capture(this.index, p, { preserve }); }, uploadStarted: (info) => this.operationJournal.beginUpload(info), transferencia: (info) => { this.operationJournal.finish(info.id, !!info.success, { cancelled: !!info.cancelled }); this.onTransfer(info); }, aoListar: (arqs) => { if (this.tg) this.tg.preaquecer(arqs); this.miniaturas.priorizar(arqs); } },

    });
    const lan = this._lanConfig();
    await this.server.listen(lan.ativo ? lan.porta : 0, lan.ativo ? '0.0.0.0' : '127.0.0.1')
      .catch(async (e) => {
        this.log(`LAN listener on port ${lan.porta} failed (${e.message}); staying on loopback.`);
        this.config.webdavLan = { ativo: false, porta: lan.porta };
        this.saveConfig(this.config);
        await this.server.listen(0, '127.0.0.1');
      });
    await this.purgeTrash().catch((e) => this.log('Recycle Bin cleanup failed:', e.message));
    this.log('Local server ready on port', this.server.port);
  }

  async mount(letter) {
    if (!this.server) throw new Error('Sign in to Telegram first.');
    if (this.mounter.letter) return this.state();
    if (letter) { this.config.letter = letter; this.saveConfig(this.config); }
    else {
      // automático: usa a letra salva (padrão T) ou a primeira livre a partir do fim
      const livres = await freeLetters();
      const pref = this.config.letter || 'T';
      if (!livres.includes(pref) && livres.length) { this.config.letter = livres.includes('T') ? 'T' : livres[livres.length - 1]; this.saveConfig(this.config); }
    }
    const r = await this.mounter.mount({ letter: this.config.letter || 'T', port: this.server.port, token: this.token, label: 'Tele2Drive', cacheSizeGB: this.config.cacheSizeGB, comCache: this.config.modoEnvio === 'cache' });
    this.status = 'montado';
    this._syncThumbnailPolicy();
    this._limparDisco(r.mode === 'rclone' && this.config.modoEnvio === 'cache');
    this.log(`Drive ${r.letter}: mounted (${r.mode === 'rclone' ? 'full mode' : 'native mode'}).`);
    this._emit();
    return this.state();
  }

  /** Libera espaço: caches antigos do rclone e arquivos temporários de versões anteriores. */
  async _limparDisco(emUso) {
    try {
      // no modo com cache, a pasta da montagem atual é a mais nova: mantém só ela
      let manter = null;
      if (emUso) {
        const d = path.join(this.mounter.cacheDir, 'vfs');
        const ps = await fs.promises.readdir(d).catch(() => []);
        let maior = 0;
        for (const p of ps) { const st = await fs.promises.stat(path.join(d, p)).catch(() => null); if (st && st.mtimeMs > maior) { maior = st.mtimeMs; manter = p; } }
      }
      const dirs = new Set([path.join(this.mounter.cacheDir), path.join(this.dataDir, 'cache')]);
      let total = { apagados: 0, bytes: 0, mantidas: 0 };
      for (const d of dirs) { const r = await limparCacheAntigo(d, manter); total.apagados += r.apagados; total.bytes += r.bytes; total.mantidas += r.mantidas; }
      if (total.apagados) this.log(`Disk space freed: ${(total.bytes / 1073741824).toFixed(1)} GB of old cache deleted.`);
      if (total.mantidas) this.log(`${total.mantidas} old cache folder(s) have unfinished uploads; kept on disk.`);
      await fs.promises.rm(path.join(this.dataDir, 'temp'), { recursive: true, force: true }).catch(() => {});
    } catch (e) { this.log('Could not clean the old cache:', e.message); }
  }

  async unmount() {
    this.miniaturas.parar();
    await this.mounter.unmount();
    if (this.status === 'montado') this.status = 'conectado';
    this.log('Drive unmounted.');
    this._emit();
  }

  async limparPrevias() {
    if (this.tg && this.tg.previas) await this.tg.previas.limpar();
    this.log('Read cache cleared.');
    this._emit();
  }

  pauseUploads() { if (!this.server) throw new Error('Sign in and mount the drive first.'); return this.server.pauseUploads(); }
  resumeUploads() { if (!this.server) throw new Error('Sign in and mount the drive first.'); return this.server.resumeUploads(); }
  cancelUpload(id) { if (!this.server || !this.server.cancelUpload(id)) throw new Error('That upload is no longer active.'); return true; }

  diagnostics() {
    const files = [...this.index.nodes.values()].filter((n) => n.type === 'file');
    const transfers = this.server ? [...this.server.active.values()] : [];
    return {
      version: require('../package.json').version,
      connectionState: this.status,
      connectionRoute: proxyModule.describe(proxyModule.fromConfig(this.config)),
      hasSavedSession: !!this.config.session,
      apiKeySource: this.apiKeySource().source,
      mounted: this.mounter.letter ? `${this.mounter.letter}: (${this.mounter.mode})` : 'No',
      winfsp: winfspInstalled(),
      rclone: this.mounter.hasRclone(),
      encryptionEnabled: !!this.config.cifrar,
      encryptionUnlocked: !!(this.tg && this.tg.chave),
      files: files.length,
      bytes: this.index.stats().bytes,
      integrityCoverage: { verified: files.filter((n) => /^[a-f0-9]{64}$/i.test(n.sha256 || '')).length, legacy: files.filter((n) => !/^[a-f0-9]{64}$/i.test(n.sha256 || '')).length },
      syncConflicts: (this.index.meta.syncConflicts || []).length,
      lastSync: this.index.meta.sync?.ultimo || null,
      transfers: { active: transfers.filter((x) => x.type === 'enviando').length, queued: transfers.filter((x) => x.type === 'queued').length },
      performance: {
        telegramReads: this.tg && typeof this.tg.readCacheInfo === 'function' ? this.tg.readCacheInfo() : null,
        previewCache: this.tg && this.tg.previas ? this.tg.previas.info() : null,
        webdav: this.server && typeof this.server.readPerformanceStats === 'function' ? this.server.readPerformanceStats() : null,
        mountedDrive: this.mounter.letter ? { mounted: true, letter: this.mounter.letter, mode: this.mounter.mode, rcloneProcessAlive: this.mounter.mode === 'rclone' ? !!(this.mounter.proc && this.mounter.proc.exitCode === null) : null } : { mounted: false },
        system: this.performanceMonitor.snapshot(), accountHistory: this._performanceHistory.slice(),
        resourcePolicy: { profile: this._resourceProfile(), pressure: this._resourcePressure, maxTelegramReads: this.tg ? this.tg._maxReadActive : null, maxBackgroundReads: this.tg ? this.tg._maxReadBackground : null, maxConcurrentUploads: this.server ? this.server.maxConcurrentUploads : null },
      },
      integrityCheck: this._integrityCheck,
      recentLog: this.logLines.slice(-30),
      health: {
        account: this.status === 'conectado' || this.status === 'montado' ? 'connected' : (this.status === 'reconectando' ? 'recovering' : 'disconnected'),
        telegramTransport: this.tg ? (this.tg.client && this.tg.client.connected ? 'connected' : 'not connected') : 'not initialized',
        lastTelegramSuccessAt: this._health.lastTelegramSuccessAt,
        lastTelegramErrorAt: this._health.lastTelegramErrorAt,
        lastTelegramError: this._health.lastTelegramError,
        reconnectAttempts: this._health.reconnectAttempts,
        webdav: this.server ? (this.server.server && this.server.server.listening ? 'listening' : 'not listening') : 'not started',
        driveMount: this.mounter.letter ? { configuredLetter: this.mounter.letter, mode: this.mounter.mode, processAlive: this.mounter.mode === 'rclone' ? !!(this.mounter.proc && this.mounter.proc.exitCode === null) : null, osAccessibility: 'not probed' } : { configuredLetter: null, osAccessibility: 'not mounted' },
        index: fs.existsSync(this.index.file) ? 'file present' : 'not yet persisted',
      },
      operationJournal: this.operationJournal.summary(),
    };
  }

  async verifyIntegrity() {
    if (!this.tg) throw new Error('Sign in to Telegram first.');
    if (this._integrityBusy) throw new Error('An integrity check is already running.');
    this._integrityBusy = true;
    const files = [...this.index.nodes.values()].filter((n) => n.type === 'file');
    const report = { startedAt: Date.now(), total: files.length, checked: 0, verified: 0, legacy: 0, missing: 0, mismatched: 0, errors: 0, authenticated: 0, unauthenticated: 0, tampered: 0, issues: [], currentPath: '' };
    this._integrityCheck = report;
    this._emit();
    try {
      for (const node of files) {
        report.currentPath = node.path;
        if (!/^[a-f0-9]{64}$/i.test(node.sha256 || '')) { report.legacy++; report.checked++; this._emit(); continue; }
        const hash = crypto.createHash('sha256');
        let size = 0;
        let tampered = false, semMac = false;
        try {
          for (const part of node.parts || []) {
            if (!Number.isFinite(part.size) || part.size < 0) throw new Error('Invalid part size in index.');
            // Cifrado: autentica o texto cifrado (encrypt-then-MAC) na mesma passagem que confere o SHA-256
            // do texto claro, sem baixar o arquivo duas vezes.
            const mac = part.cx && part.mac && this.tg.chave ? cifra.criarMac(this.tg.chave) : null;
            if (part.cx && !part.mac) semMac = true;
            const onRawChunk = mac ? (raw) => mac.update(raw) : undefined;
            for await (const chunk of this.tg.readRange(part, 0, part.size - 1, { onRawChunk })) { hash.update(chunk); size += chunk.length; }
            if (mac && !cifra.macConfere(part.mac, mac.tag())) tampered = true;
          }
          if (tampered) { report.tampered++; if (report.issues.length < 1000) report.issues.push({ path: node.path, status: 'authentication mismatch' }); }
          if (semMac) report.unauthenticated++;
          else if (!tampered) report.authenticated++;
          if (size !== Number(node.size)) { report.mismatched++; if (report.issues.length < 1000) report.issues.push({ path: node.path, status: 'size mismatch' }); }
          else if (tampered) { /* já contabilizado acima */ }
          else if (hash.digest('hex') !== node.sha256.toLowerCase()) { report.mismatched++; if (report.issues.length < 1000) report.issues.push({ path: node.path, status: 'checksum mismatch' }); }
          else report.verified++;
        } catch (e) {
          if (/MESSAGE_ID_INVALID|MESSAGE_EMPTY|not found|deleted/i.test(e.errorMessage || e.message || '')) { report.missing++; if (report.issues.length < 1000) report.issues.push({ path: node.path, status: 'missing from Telegram' }); }
          else { report.errors++; if (report.issues.length < 1000) report.issues.push({ path: node.path, status: 'read error' }); this.log(`Integrity check error for ${node.path}:`, e.message); }
        }
        report.checked++;
        this._emit();
      }
      report.finishedAt = Date.now();
      this.log(`Integrity check complete: ${report.verified} verified, ${report.authenticated} authenticated, ${report.unauthenticated} without a MAC, ${report.tampered} tampered, ${report.legacy} legacy/unverifiable, ${report.missing} missing, ${report.mismatched} mismatch, ${report.errors} error(s).`);
      return { ...report };
    } finally {
      this._integrityBusy = false;
      report.currentPath = '';
      this._emit();
    }
  }

  // ---------- folder backup + watcher (phase 4) ----------
  /** Normalised backup settings; the manifest lives in the index so another computer can restore too. */
  _backupConfig() {
    const b = this.config.backup && typeof this.config.backup === 'object' ? this.config.backup : {};
    const origem = typeof b.origem === 'string' ? b.origem : '';
    let destino = typeof b.destino === 'string' && b.destino.trim() ? norm(b.destino) : '';
    if (!destino) destino = origem ? `/Backup/${path.basename(origem)}` : '/Backup';
    return {
      ativo: !!b.ativo && !!origem,
      origem,
      destino,
      apagarRemovidos: b.apagarRemovidos === true,
      intervaloMin: Math.max(0, Math.min(24 * 60, Number(b.intervaloMin) || 0)),
      vigiar: b.vigiar !== false,
      ultimo: b.ultimo || null,
    };
  }

  backupInfo() {
    const cfg = this._backupConfig();
    const manifesto = this.index.meta.backup && this.index.meta.backup.manifesto ? this.index.meta.backup.manifesto : null;
    return {
      ...cfg,
      rodando: this.backupRodando,
      erro: this.backupErro,
      arquivosNoManifesto: manifesto && manifesto.arquivos ? Object.keys(manifesto.arquivos).length : 0,
      manifestoEm: manifesto ? manifesto.atualizadoEm || null : null,
      vigia: this.vigia ? this.vigia.info() : null,
      checkpoints: this.checkpoints.resumo(),
      ultimoResultado: this._backupUltimo || null,
    };
  }

  salvarBackup(cfg = {}) {
    const atual = this._backupConfig();
    const origem = 'origem' in cfg ? String(cfg.origem || '') : atual.origem;
    const destino = 'destino' in cfg ? norm(String(cfg.destino || '')) : atual.destino;
    if (origem) {
      const abs = path.resolve(origem);
      if (this.mounter.letter && abs.toUpperCase().startsWith(`${this.mounter.letter}:`)) throw new Error('The backed-up folder cannot be inside the Tele2Drive drive itself.');
      try { if (!fs.statSync(abs).isDirectory()) throw new Error('not a folder'); } catch { throw new Error('That folder does not exist.'); }
    }
    this.config.backup = {
      ativo: 'ativo' in cfg ? !!cfg.ativo : !!origem,
      origem,
      destino,
      apagarRemovidos: 'apagarRemovidos' in cfg ? !!cfg.apagarRemovidos : atual.apagarRemovidos,
      intervaloMin: 'intervaloMin' in cfg ? Math.max(0, Math.min(24 * 60, Number(cfg.intervaloMin) || 0)) : atual.intervaloMin,
      vigiar: 'vigiar' in cfg ? !!cfg.vigiar : atual.vigiar,
      ultimo: atual.ultimo,
    };
    this.saveConfig(this.config);
    this._ligarBackup();
    this._emit();
    return this.backupInfo();
  }

  _ligarBackup() {
    const cfg = this._backupConfig();
    if (this._backupTimer) { clearInterval(this._backupTimer); this._backupTimer = null; }
    if (this.vigia) this.vigia.parar();
    if (!cfg.ativo || !cfg.origem) return;
    if (cfg.vigiar && this.vigia) this.vigia.iniciar(cfg.origem);
    if (cfg.intervaloMin > 0) {
      this._backupTimer = setInterval(() => { this.executarBackup({ motivo: 'agendado' }).catch(() => {}); }, cfg.intervaloMin * 60 * 1000);
      if (this._backupTimer.unref) this._backupTimer.unref();
    }
  }

  _agendarBackupDeVigia() {
    clearTimeout(this._backupVigiaT);
    this._backupVigiaT = setTimeout(() => { this.executarBackup({ motivo: 'vigia' }).catch(() => {}); }, 1500);
    if (this._backupVigiaT.unref) this._backupVigiaT.unref();
  }

  /** Runs one backup: plan from the folder, upload what changed, optionally delete what is gone. */
  async executarBackup({ motivo = 'manual' } = {}) {
    const cfg = this._backupConfig();
    if (!cfg.origem) throw new Error('Choose the folder to back up first.');
    if (!this.tg || !this.tg.peer) throw new Error('Sign in to Telegram first.');
    if (this.backupRodando) return this.backupInfo();
    this.backupRodando = true;
    this.backupErro = null;
    this._emit();
    const resultado = { motivo, iniciadoEm: Date.now(), novos: 0, alterados: 0, duplicados: 0, iguais: 0, removidos: 0, falhas: 0, bytes: 0 };
    try {
      const arquivos = await backupMod.lerPasta(cfg.origem);
      const manifestoAnterior = (this.index.meta.backup && this.index.meta.backup.manifesto) || null;
      this.index.mkdirp(cfg.destino);
      const planejado = backupMod.plano(manifestoAnterior, arquivos, { destinoRaiz: cfg.destino });
      // Uma segunda passada confirma por hash os arquivos cujo tamanho bateu mas o mtime mudou.
      for (const item of planejado.atualizar) {
        try { item.sha256 = await require('./envio-local').hashArquivo(path.join(cfg.origem, item.rel)); } catch {}
      }
      for (const item of [...planejado.inserir, ...planejado.atualizar]) {
        const origem = path.join(cfg.origem, item.rel);
        try {
          const r = await enviarArquivoLocal({
            origem, destino: item.destino, index: this.index, storage: this.tg, chave: (this.config.cifrar && this.tg.chave) || null,
            pontos: this.checkpoints,
            ganchos: {
              dedupeHit: (info) => this._dedupeHit(info),
              guardarVersao: (node) => this._guardarVersao(node),
              onProgress: () => { if (!this._backupProgressAt || Date.now() - this._backupProgressAt > 1500) { this._backupProgressAt = Date.now(); this._emit(); } },
            },
          });
          if (r.estado === 'duplicado') resultado.duplicados++;
          else if (r.estado === 'igual') resultado.iguais++;
          else if (planejado.inserir.includes(item)) resultado.novos++;
          else resultado.alterados++;
          resultado.bytes += Number(r.size) || 0;
          if (item.sha256 === undefined) item.sha256 = r.sha256;
        } catch (e) {
          resultado.falhas++;
          this.log(`Backup failed for ${item.rel}:`, e.message);
        }
      }
      if (cfg.apagarRemovidos) {
        for (const item of planejado.apagar) {
          try {
            if (!this.index.get(item.destino)) continue;
            const manter = recycleBin.capture(this.index, item.destino, { preserve: true });
            resultado.removidos++;
            if (!manter) this.log(`Backup: ${item.destino} was removed locally and moved to the Recycle Bin.`);
          } catch (e) { this.log(`Backup could not remove ${item.destino}:`, e.message); }
        }
      }
      const hashes = {};
      for (const item of [...planejado.inserir, ...planejado.atualizar]) if (item.sha256) hashes[item.rel] = item.sha256;
      const manifesto = backupMod.novoManifesto({ raiz: cfg.origem, destinoRaiz: cfg.destino, arquivos, anterior: manifestoAnterior, hashes });
      if (!this.index.meta.backup) this.index.meta.backup = {};
      this.index.meta.backup.manifesto = manifesto;
      this.index.changed();
      resultado.concluidoEm = Date.now();
      this.config.backup = { ...(this.config.backup || {}), ultimo: resultado.concluidoEm };
      this.saveConfig(this.config);
      this._backupUltimo = resultado;
      this.log(`Backup (${motivo}): ${resultado.novos} new, ${resultado.alterados} changed, ${resultado.duplicados} already stored, ${resultado.removidos} removed, ${resultado.falhas} failure(s).`);
      return { ...this.backupInfo(), ultimoResultado: resultado };
    } catch (e) {
      this.backupErro = e.message;
      this.log('Backup failed:', e.message);
      throw e;
    } finally {
      this.backupRodando = false;
      this._emit();
    }
  }

  _dedupeHit(info) {
    if (!this._dedupeAtivo()) return null;
    const hit = dedupe.procurarDuplicado(this.index, info);
    if (!hit) return null;
    const partes = dedupe.partesCompartilhadas(hit);
    return partes ? { path: hit.path, parts: partes } : null;
  }

  _guardarVersao(node) {
    const max = this._versoesMax();
    if (max <= 0) return null;
    return versoes.guardar(this.index, node.path, node, { max });
  }

  // ---------- multi-device sync: conflicts (phase 4) ----------
  async resolverConflito(copy, escolha) {
    const conflito = syncRemoto.conflitos(this.index).find((c) => c.copy === copy);
    if (!conflito) throw new Error('That conflict is no longer listed.');
    const r = syncRemoto.resolver(this.index, { original: conflito.original, copy: conflito.copy }, escolha, { guardarVersao: (n) => this._guardarVersao(n) });
    if (r.apagadas && r.apagadas.length) {
      try { await this.esquecerPartes(r.apagadas); } catch (e) { this.log('Could not release the conflicting copy:', e.message); }
    }
    this.log(`Sync conflict settled: ${escolha} for ${conflito.original}.`);
    this._emit();
    return this._syncInfo();
  }

  async esquecerPartes(partes) { if (this.server && partes && partes.length) await this.server.esquecerPartes(partes); }

  // ---------- file versions (phase 3) ----------
  versions(path) {
    const node = this.index.get(path);
    if (!node || node.type !== 'file') throw new Error('That file is not in the drive.');
    return { path: node.path, current: { size: node.size, mtime: node.mtime, sha256: node.sha256 || null }, versions: versoes.listar(this.index, node.path), max: this._versoesMax() };
  }

  async restoreVersion(path, at) {
    const r = versoes.restaurar(this.index, path, at, { max: this._versoesMax() || versoes.MAX_POR_ARQUIVO });
    this.log(`Restored an earlier version of ${path}.`);
    // The content that was current became a version, so nothing is lost by restoring.
    if (this.server && r && r.parts && r.parts.length) {
      try { await this.server.esquecerPartes(r.parts); } catch (e) { this.log('Could not release the replaced messages:', e.message); }
    }
    this._emit();
    return this.versions(path);
  }

  async deleteVersion(path, at) {
    const partes = versoes.apagar(this.index, path, at);
    if (partes.length && this.server) {
      try { await this.server.esquecerPartes(partes); } catch (e) { this.log('Could not release the version messages:', e.message); }
    }
    this.log(`Dropped one stored version of ${path}.`);
    this._emit();
    return this.versions(path);
  }

  setDedupe(on) { this.config.dedupe = !!on; this.saveConfig(this.config); this._emit(); return this._dedupeAtivo(); }

  setVersoesMax(n) {
    this.config.versoesMax = Math.max(0, Math.min(20, Math.floor(Number(n) || 0)));
    if (this.config.versoesMax === 0) {
      // Turning history off drops what is stored, releasing the messages.
      const partes = versoes.todasAsPartes(this.index);
      if (this.index.meta.versoes) delete this.index.meta.versoes;
      this.index.changed();
      if (partes.length && this.server) this.server.esquecerPartes(partes).catch(() => {});
    }
    this.saveConfig(this.config);
    this._emit();
    return this._versoesMax();
  }

  importIndexBackup(data) {
    if (!data || data.app !== 'xerife-teledisco' || data.version !== 1 || !Array.isArray(data.nodes)) throw new Error('This is not a supported Tele2Drive index backup.');
    if (data.nodes.length > 250000) throw new Error('Index backup is too large to import safely.');
    for (const node of data.nodes) {
      if (!node || typeof node.path !== 'string' || !node.path.startsWith('/') || node.path.includes('\0') || node.path.split(/[\\/]/).includes('..') || norm(node.path) !== node.path || (node.path === '/' && node.type !== 'dir') || !['file', 'dir'].includes(node.type)) throw new Error('Index backup contains an invalid entry.');
      if (node.type === 'file') {
        if (!Array.isArray(node.parts) || !Number.isFinite(Number(node.size)) || Number(node.size) < 0) throw new Error(`Invalid file entry in index backup: ${node.path}`);
        if (node.parts.some((part) => !part || !Number.isInteger(part.msgId) || part.msgId < 1 || !Number.isFinite(Number(part.size)) || Number(part.size) < 0)) throw new Error(`Invalid Telegram part in index backup: ${node.path}`);
      }
    }
    const before = this.index.stats().files;
    const { json } = mesclarIndices(null, this.index.toJSON(), data);
    this.index.fromJSON(json);
    this.index.saveNow();
    this._gravarBase(json);
    this.index.changed();
    const added = this.index.stats().files - before;
    this.log(`Merged local index backup: ${added} net file(s) added; conflicting versions are preserved under conflict filenames.`);
    this._emit();
    return { files: this.index.stats().files, added, conflicts: (this.index.meta.syncConflicts || []).length };
  }

  /**
   * Fuzzy search over the index (typo tolerant, token aware) with the optional filters used by the
   * Drive tab. Favorites always float to the top of an equal-scoring result set.
   */
  searchFiles({ query = '', favoritesOnly = false, kind = 'all', sizeRange = 'all', dateRange = 'all', limit = busca.DEFAULT_LIMIT } = {}) {
    const favorites = new Set((this.config.favoritePaths || []).map(keyOf));
    const nodes = [...this.index.nodes.values()]
      .filter((n) => n.path !== '/')
      .filter((n) => !favoritesOnly || favorites.has(keyOf(n.path)));
    const { results, total } = busca.rankear(nodes, { query, kind: favoritesOnly && kind === 'all' ? 'all' : kind, sizeRange, dateRange, limit });
    results.sort((a, b) => (favorites.has(keyOf(b.path)) - favorites.has(keyOf(a.path))) || (b.score - a.score) || a.path.localeCompare(b.path));
    return results.map((r) => ({ path: r.path, size: r.size, mtime: r.mtime, type: r.type, score: r.score, favorite: favorites.has(keyOf(r.path)), total }));
  }

  setFavorite(p, favorite) {
    const node = this.index.get(norm(p));
    if (!node || node.type !== 'file') throw new Error('File not found.');
    const paths = new Map((this.config.favoritePaths || []).map((x) => [keyOf(x), x]));
    if (favorite) paths.set(keyOf(node.path), node.path); else paths.delete(keyOf(node.path));
    this.config.favoritePaths = [...paths.values()];
    this.saveConfig(this.config);
    return true;
  }

  // ---------- previews and in-app file browser (phase 5) ----------
  /** Everything the preview overlay needs to decide what to render. */
  async previewInfo(p) {
    const node = this.index.get(norm(p));
    if (!node || node.type !== 'file') throw new Error('File not found.');
    const info = previaConteudo.info(node.path, node);
    let url = null;
    if (['imagem', 'video', 'audio', 'pdf'].includes(info.previa)) {
      // The local server normally runs already; a signed preview URL needs its port, not a mount.
      if (!this.server && this.tg) await this._startServer();
      if (!this.server) throw new Error('Sign in to Telegram first.');
      url = this.server.previewUrl(node.path, { ttlMs: 10 * 60 * 1000 }).url;
    }
    return { ...info, url, nodes: this.index.list(node.path).length, parts: (node.parts || []).length };
  }

  /** Bounded text/Markdown/source read for the preview pane. */
  async previewText(p, { limite = previaConteudo.LIMITE_TEXTO } = {}) {
    const node = this.index.get(norm(p));
    if (!node || node.type !== 'file') throw new Error('File not found.');
    if (!this.tg) throw new Error('Sign in to Telegram first.');
    const info = previaConteudo.info(node.path, node);
    if (!['texto', 'codigo', 'markdown'].includes(info.previa)) throw new Error('This file type is not previewed as text.');
    const r = await previaConteudo.lerTexto(node.parts || [], (part, from, to) => this.tg.readRange(part, from, to), { limite });
    if (r.binario) return { binario: true, texto: '', html: '', info };
    const html = info.previa === 'markdown' ? previaConteudo.markdownParaHtml(r.texto, limite) : previaConteudo.realcarCodigo(r.texto, limite);
    return { binario: false, texto: r.texto, html, truncado: r.truncado, lido: r.lido, info };
  }

  /** One level of the index, for the in-app browser. */
  listFolder(p = '/') {
    const node = this.index.get(norm(p));
    if (!node || node.type !== 'dir') throw new Error('Folder not found.');
    const favorites = new Set((this.config.favoritePaths || []).map(keyOf));
    const filhos = this.index.list(node.path)
      .map((n) => ({
        path: n.path, name: n.path.slice(n.path.lastIndexOf('/') + 1), type: n.type,
        size: n.size || 0, mtime: n.mtime || 0, favorite: favorites.has(keyOf(n.path)),
        previa: n.type === 'file' ? previaConteudo.classificar(n.path, { tamanho: n.size }).previa : 'pasta',
      }))
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
    const partes = node.path === '/' ? [] : node.path.split('/').filter(Boolean).map(( nome, i, arr) => ({ name: nome, path: '/' + arr.slice(0, i + 1).join('/') }));
    return { path: node.path, breadcrumb: [{ name: 'Drive', path: '/' }, ...partes], entries: filhos, total: filhos.length };
  }

  /** Member list of one archive, without extracting anything. */
  async archiveMembers(indexPath) {
    const grupo = this._archiveCatalog().find((a) => a.entryPath === norm(indexPath) || (a.parts || []).some((x) => x.path === norm(indexPath)));
    if (!grupo) throw new Error('That archive is not in the catalog.');
    const extractor = await findExtractor();
    if (!extractor) throw new Error('Install 7-Zip or WinRAR to look inside archives.');
    const arquivo = this.driveFilePath(grupo.entryPath || indexPath);
    const indice = grupo.parts.findIndex((x) => x.primary) >= 0 ? grupo.parts.findIndex((x) => x.primary) : 0;
    const caminho = grupo.parts[indice] ? this.driveFilePath(grupo.parts[indice].path) : arquivo;
    const detalhes = await archivesMod.listMembers(extractor, caminho);
    return {
      archive: grupo.name, extractor: extractor.kind, members: detalhes.members.slice(0, 2000),
      memberCount: detalhes.members.length, unpackedBytes: detalhes.unpackedBytes, encrypted: detalhes.encrypted,
      missingVolumes: grupo.missingVolumes || [],
    };
  }

  // ---------- LAN access for Android and other devices (phase 9) ----------
  /**
   * Reads the opt-in LAN setting. Off unless the user turned it on: the local server otherwise answers
   * on loopback only, which is the whole point of it being local.
   */
  _lanConfig() {
    const raw = this.config.webdavLan && typeof this.config.webdavLan === 'object' ? this.config.webdavLan : {};
    const porta = Number(raw.porta);
    return { ativo: raw.ativo === true, porta: Number.isInteger(porta) && porta >= 1024 && porta <= 65535 ? porta : PORTA_LAN };
  }

  /** First private IPv4 address of this machine, or null (no network / only loopback). */
  _ipLan() {
    const redes = os.networkInterfaces();
    for (const nome of Object.keys(redes)) {
      for (const endereco of redes[nome] || []) {
        if (endereco.family !== 'IPv4' || endereco.internal) continue;
        if (/^169\.254\./.test(endereco.address)) continue;   // link-local, no DHCP
        return endereco.address;
      }
    }
    return null;
  }

  /** What the window is allowed to know: the address, never the token. */
  lanInfo() {
    const l = this._lanConfig();
    const host = this.server ? this.server.host : '127.0.0.1';
    const porta = this.server && host !== '127.0.0.1' ? this.server.port : l.porta;
    const ip = this._ipLan();
    return {
      ativo: l.ativo, ligado: !!(this.server && host !== '127.0.0.1'), porta, host, ip,
      url: ip ? `http://${ip}:${porta}/` : null, utilizador: 'tele2drive',
      ligadoATelegram: !!this.tg, temToken: !!this.token,
    };
  }

  /** Turns the LAN listener on or off (and moves it to another port) without touching the index. */
  async salvarLan({ ativo, porta } = {}) {
    if (!this.tg) throw new Error('Sign in to Telegram first.');
    const alvo = {
      ativo: ativo === true,
      porta: Number.isInteger(Number(porta)) && Number(porta) >= 1024 && Number(porta) <= 65535 ? Number(porta) : this._lanConfig().porta,
    };
    const anterior = this._lanConfig();
    this.config.webdavLan = alvo;
    try {
      if (this.server) {
        const host = alvo.ativo ? '0.0.0.0' : '127.0.0.1';
        const port = alvo.ativo ? alvo.porta : 0;
        await this.server.rebind(port, host);
        this.log(alvo.ativo ? `Android/LAN access on: port ${this.server.port} (token required).` : 'Android/LAN access off: the local server is back on loopback only.');
      }
      this.saveConfig(this.config);
    } catch (e) {
      this.config.webdavLan = anterior;
      this.saveConfig(this.config);
      if (this.server) await this.server.rebind(0, '127.0.0.1').catch(() => {});
      throw new Error(`The LAN listener could not start on port ${alvo.porta}: ${e.message}. Choose another port or turn it off.`);
    }
    this._emit();
    return this.lanInfo();
  }

  /**
   * The credentials a phone has to type once. They stay in the main process: the caller copies them to
   * the clipboard or shows them, the renderer never receives the token.
   */
  credenciaisLan() {
    if (!this.token) throw new Error('Sign in to Telegram first.');
    const info = this.lanInfo();
    if (!info.ip) throw new Error('This computer has no network address right now.');
    return { url: info.url, utilizador: info.utilizador, palavraPasse: this.token };
  }

  driveFilePath(p) {
    const node = this.index.get(norm(p));
    if (!node || node.type !== 'file') throw new Error('File not found.');
    if (!this.mounter.letter) throw new Error('Mount the drive before opening a file.');
    return `${this.mounter.letter}:\\${node.path.slice(1).replace(/\//g, '\\')}`;
  }

  async archiveCenter() {
    return { extractor: await findExtractor(), archives: this._archiveCatalog(), jobs: this._archiveJobsState() };
  }

  async _archiveGroupForPath(indexPath) {
    if (typeof indexPath !== 'string' || !indexPath.startsWith('/') || norm(indexPath) !== indexPath) throw new Error('Archive path is invalid.');
    const group = this._archiveCatalog().find((g) => g.parts.some((part) => part.path === indexPath));
    if (!group) throw new Error('That archive is no longer in the indexed drive.');
    if (!this.mounter.letter) throw new Error('Mount the drive before using Archive Center.');
    return group;
  }

  _archiveReadSessionOptions(group) {
    return { onCreated: (job) => this.server && this.server.beginArchiveReadSession(job.id, group.parts.map((part) => part.path)) };
  }

  async extractArchive(indexPath, destination) {
    const group = await this._archiveGroupForPath(indexPath);
    if (!group.complete) {
      if (group.missingVolumes.length) throw new Error(`The archive set has missing volume(s): ${group.missingVolumes.join(', ')}.`);
      if (group.ambiguous) throw new Error('The archive set has duplicate or conflicting volume names and cannot be selected safely.');
      const issue = group.sourceIssues && group.sourceIssues[0];
      throw new Error(issue ? `The indexed source for ${issue.path} is invalid: ${issue.reason}` : 'The archive set could not be verified from the current index.');
    }
    if (typeof destination !== 'string' || !destination.trim()) throw new Error('Choose a valid local destination folder.');
    const target = path.resolve(destination);
    if (!path.isAbsolute(target)) throw new Error('Choose a valid local destination folder.');
    const st = await fs.promises.stat(target).catch(() => null);
    if (!st || !st.isDirectory()) throw new Error('The extraction destination must be an existing folder.');
    if (process.platform === 'win32' && target.slice(0, 2).toUpperCase() === `${this.mounter.letter}:`.toUpperCase()) throw new Error('Choose a local destination outside the Tele2Drive mounted volume.');
    const extractor = await findExtractor();
    if (!extractor) throw new Error('Install 7-Zip or WinRAR before starting an extraction.');
    return this.archiveJobs.start(this.driveFilePath(indexPath), target, extractor, this._archiveReadSessionOptions(group));
  }

  async testArchive(indexPath) {
    const group = await this._archiveGroupForPath(indexPath);
    const extractor = await findExtractor();
    if (!extractor) throw new Error('Install 7-Zip or WinRAR before testing an archive.');
    return this.archiveJobs.start(this.driveFilePath(group.entryPath), null, extractor, { operation: 'test', missingVolumes: group.missingVolumes, ...this._archiveReadSessionOptions(group) });
  }

  pauseArchiveJob(id) {
    return this.archiveJobs.pause(String(id)).then((paused) => {
      if (!paused) throw new Error('That extraction cannot be paused right now.');
      return true;
    });
  }

  resumeArchiveJob(id) {
    return this.archiveJobs.resume(String(id)).then((resumed) => {
      if (!resumed) throw new Error('That extraction cannot be resumed right now.');
      return true;
    });
  }

  cancelArchiveJob(id) {
    const key = String(id);
    return this.archiveJobs.cancel(key).then((cancelled) => {
      if (!cancelled) throw new Error('That extraction is no longer running.');
      const job = this.archiveJobs.jobs.get(key);
      return { cancelled: true, cleanupError: job && job.cleanupError, outputDirectory: job && job.outputDirectory };
    });
  }

  async restoreTrash(id) {
    const p = recycleBin.restore(this.index, id);
    const linked = this.pastas.entrada(p);
    if (linked && linked.off && keyOf(linked.path) === keyOf(p)) {
      linked.off = false; linked.lastId = 0; linked.at = Date.now();
      this.index.changed();
      this.cicloPastas(false).catch((e) => this.log('Could not resync restored folder:', e.message));
    }
    this.log(`Restored ${p} from the Recycle Bin.`);
    this._emit();
    return p;
  }

  async emptyTrash(id) {
    const removed = recycleBin.empty(this.index, id);
    if (this.server) await this.server._deleteOrphans(removed);
    this.log(`Permanently deleted ${removed.length} stored part(s) from the Recycle Bin.`);
    this._emit();
    return true;
  }

  async purgeTrash() {
    const days = Math.max(1, Math.min(365, Number(this.config.recycleBinDays) || 30));
    const removed = recycleBin.purgeExpired(this.index, days);
    if (removed.length && this.server) await this.server._deleteOrphans(removed);
    if (removed.length) this.log(`Recycle Bin cleanup removed ${removed.length} expired stored part(s).`);
    return removed.length;
  }

  /** Liga/desliga o pré-carregamento de ícones e miniaturas. */
  setMiniaturas(ligado) {
    this.config.miniaturas = !!ligado;
    this.saveConfig(this.config);
    this._syncThumbnailPolicy();
    this._emit();
  }

  setCacheSize(gb) {
    this.config.cacheSizeGB = Math.max(1, Math.min(500, Number(gb) || 10));
    this.saveConfig(this.config);
    this._emit();
  }

  setUploadLimit(kbps) {
    const n = Number(kbps);
    this.config.uploadLimitKBps = Number.isFinite(n) ? Math.max(0, Math.min(10240, Math.round(n))) : 0;
    if (this.tg && this.tg.uploadLimiter) this.tg.uploadLimiter.setRate(this.config.uploadLimitKBps * 1024);
    this.saveConfig(this.config);
    this._emit();
  }

  setCacheMaxAgeDays(days) {
    const n = Number(days);
    this.config.cacheMaxAgeDays = Number.isFinite(n) ? Math.max(0, Math.min(365, Math.round(n))) : 0;
    if (this.tg && this.tg.previas) this.tg.previas.setMaxAgeDays(this.config.cacheMaxAgeDays).catch((e) => this.log('Cache cleanup failed:', e.message));
    this.saveConfig(this.config);
    this._emit();
  }

  /**
   * Opções de cache/envio. Devolve true se a unidade precisa ser remontada para valer.
   * modoEnvio: 'direto' (padrão, nada no disco) | 'cache' (cópia rápida, guarda no disco).
   */
  setOpcoesCache({ modoEnvio, cachePreviasMB, pastaCache }) {
    let remontar = false;
    if (modoEnvio !== undefined) {
      const m = modoEnvio === 'cache' ? 'cache' : 'direto';
      if ((this.config.modoEnvio === 'cache' ? 'cache' : 'direto') !== m) remontar = true;
      this.config.modoEnvio = m;
    }
    if (pastaCache !== undefined) {
      const nova = pastaCache ? String(pastaCache) : '';
      if ((this.config.pastaCache || '') !== nova) {
        if (nova) fs.mkdirSync(nova, { recursive: true });
        this.config.pastaCache = nova || undefined;
        this.mounter.cacheDir = path.join(this._pastaCache(), 'cache');
        if (this.tg && this.tg.previas) { this.tg.previas.limpar().catch(() => {}); }
        remontar = remontar || this.config.modoEnvio === 'cache';
        this._trocarPrevias = true;
      }
    }
    if (cachePreviasMB !== undefined) {
      this.config.cachePreviasMB = Math.max(0, Math.min(100 * 1024, Math.round(Number(cachePreviasMB) || 0)));
      this._trocarPrevias = true;
    }
    this.saveConfig(this.config);
    if (this._trocarPrevias && this.tg) {
      this._trocarPrevias = false;
      const { Previas } = require('./previas');
      const lim = this._limitePrevias();
      if (lim <= 0) {
        if (this.tg.previas) { this.tg.previas.limpar().catch(() => {}); this.tg.previas.close(); }
        this.tg.previas = null;
      } else {
        const dir = path.join(this._pastaCache(), 'previas');
        if (!this.tg.previas || this.tg.previas.dir !== dir) {
          if (this.tg.previas) this.tg.previas.close();
          this.tg.previas = new Previas(dir, lim * 1024 * 1024, this._cacheMaxAgeDays());
        } else {
          this.tg.previas.limite = lim * 1024 * 1024;
          this.tg.previas.setMaxAgeDays(this._cacheMaxAgeDays()).catch(() => {});
          this.tg.previas.pronto.then(() => this.tg.previas.total > this.tg.previas.limite && this.tg.previas._enxugar()).catch(() => {});
        }
      }
    }
    this._emit();
    return remontar && !!this.mounter.letter;
  }

  _scheduleBackup() {
    clearTimeout(this._backupTimer);
    this._backupTimer = setTimeout(() => this.backupNow().catch((e) => this.log('Index backup failed:', e.message)), 30000);
  }

  backupNow() {
    if (!this.tg || !this.tg.peer || this._backingUp) return Promise.resolve();
    this._backingUp = true;
    return this._serial(async () => {
      // antes de salvar, junta o que outro computador tenha mudado (para não apagar o trabalho dele)
      try {
        const remoto = await this.tg.findLatestIndex(this.config.lastBackupMsgId);
        if (remoto && !remoto.igual) this._aplicarRemoto(remoto);
      } catch (e) { this.log('Could not check the channel index:', e.message); }
      const old = this.config.lastBackupMsgId;
      const json = this.index.toJSON();
      const id = await this.tg.backupIndex(json);
      clearTimeout(this._backupTimer); this._backupTimer = null;
      this.config.lastBackupMsgId = id;
      this.saveConfig(this.config);
      this._gravarBase(json);
      if (old && old !== id) await this.tg.deleteMessages([old]).catch(() => {});
      this.log('Index saved to Telegram (rev', this.index.rev + ').');
    }).finally(() => { this._backingUp = false; });
  }

  async logout() {
    await this.shutdown();
    if (this.tg) { await this.tg.connect().catch(() => {}); await this.tg.logout(); await this.tg.disconnect(); }
    this.config.session = ''; this.config.channel = null; this.config.lastBackupMsgId = null; this.config.chaveCifra = ''; this.config.cifrar = false;
    if (this.tg) this.tg.chave = null;
    this.saveConfig(this.config);
    try { fs.rmSync(path.join(this.dataDir, 'indice.json'), { force: true }); } catch {}
    try { fs.rmSync(this._arqBase(), { force: true }); } catch {}
    this.index._reset();
    this.user = null; this.status = 'desconectado';
    this._emit();
  }

  async shutdown() {
    clearInterval(this._performanceTimer);
    this._pararTimers();
    await this.archiveJobs.close();
    this.miniaturas.parar();
    await this.mounter.unmount().catch(() => {});
    if (this.index.rev && this._backupTimer) { clearTimeout(this._backupTimer); this._backupTimer = null; await this.backupNow().catch(() => {}); }
    try { this.index.saveNow(); } catch {}
    if (this.server) { await this.server.close(); this.server = null; }
    if (this.status === 'montado') this.status = 'conectado';
  }
}

module.exports = { Engine, normalizaTelefone, redigirLog, categoriaLog };
