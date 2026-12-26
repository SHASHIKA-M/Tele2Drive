'use strict';
// Conexão com o Telegram (MTProto via GramJS, a mesma base do TeleDrive).
// Login com a conta do usuário, canal privado como "disco", envio/leitura por partes.
const fs = require('fs');
const path = require('path');
const bigInt = require('big-integer');
const { TelegramClient, Api } = require('telegram');
const { StringSession } = require('telegram/sessions');
const { CustomFile } = require('telegram/client/uploads');
const { computeCheck } = require('telegram/Password');
const { Previas } = require('./previas');
const { aplicarCTR, novoCifrador } = require('./cifra');
const { UploadRateLimiter } = require('./upload-rate-limit');
const proxyModule = require('./proxy');
const crypto = require('crypto');

const CHANNEL_TITLE = 'Tele2Drive';
const CHANNEL_MARK = '#teledisco-v1';
const INDEX_FILE_NAME = 'teledisco-indice.json';
const CHUNK = 1024 * 1024; // 1 MiB por requisição (máximo do upload.GetFile)
const PARALLEL = 4;
const UP_PARTE = 512 * 1024;            // tamanho de cada pedaço enviado (máximo do Telegram)
const UP_GRANDE = 10 * 1024 * 1024;     // acima disso o Telegram exige o envio "grande"
const UP_PARALELO = 6;                  // pedaços enviados ao mesmo tempo
const RAM_READ_CACHE_MAX = 32 * 1024 * 1024; // bounded hot-range cache, per Telegram account

function abortError() { return Object.assign(new Error('Remote read cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' }); }
function checkAbort(signal) { if (signal && signal.aborted) throw abortError(); }
function delayAbortable(ms, signal) {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => { clearTimeout(timer); if (signal) signal.removeEventListener('abort', onAbort); fn(value); };
    const onAbort = () => finish(reject, abortError());
    const timer = setTimeout(() => finish(resolve), ms);
    if (signal) { signal.addEventListener('abort', onAbort, { once: true }); if (signal.aborted) onAbort(); }
  });
}
function awaitWithSignal(promise, signal) {
  checkAbort(signal);
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => { signal.removeEventListener('abort', onAbort); fn(value); };
    const onAbort = () => finish(reject, abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then((value) => finish(resolve, value), (error) => finish(reject, error));
    if (signal.aborted) onAbort();
  });
}

/** Onde ficam os recursos (ícones) de um .exe/.dll: lê o cabeçalho PE do 1º trecho. */
function regiaoIconesPE(buf) {
  try {
    if (!buf || buf.length < 64 || buf.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = buf.readUInt32LE(0x3c);
    if (pe + 24 > buf.length || buf.readUInt32LE(pe) !== 0x4550) return null;
    const nSec = buf.readUInt16LE(pe + 6), optTam = buf.readUInt16LE(pe + 20), opt = pe + 24;
    const magic = buf.readUInt16LE(opt);
    const dirs = opt + (magic === 0x20b ? 112 : 96);
    if (dirs + 24 > buf.length) return null;
    const rva = buf.readUInt32LE(dirs + 16), tam = buf.readUInt32LE(dirs + 20);
    if (!rva || !tam) return null;
    for (let i = 0, s = opt + optTam; i < nSec && s + 40 <= buf.length; i++, s += 40) {
      const va = buf.readUInt32LE(s + 12), vtam = Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16));
      if (rva >= va && rva < va + vtam) return { inicio: rva - va + buf.readUInt32LE(s + 20), tam };
    }
  } catch {}
  return null;
}

class TelegramStorage {
  constructor({ apiId, apiHash, session, log, cacheDir, uploadLimitKBps = 0, cacheMaxAgeDays = 0, proxy = null }) {
    this.apiId = Number(apiId);
    this.apiHash = String(apiHash);
    this.log = log || (() => {});
    // Connection route: undefined = direct TCP to Telegram, otherwise an MTProto/SOCKS5 proxy.
    // GramJS carries the proxy on the client itself, so a route change needs a new client.
    const gramProxy = proxy ? proxyModule.toGramJs(proxy) : undefined;
    this.proxyLabel = proxyModule.describe(proxy || proxyModule.settingsVazias('direct'));
    if (gramProxy) this.log(`Connecting through ${this.proxyLabel}`);
    this.client = new TelegramClient(new StringSession(session || ''), this.apiId, this.apiHash, {
      connectionRetries: 10,
      autoReconnect: true,
      deviceModel: 'Tele2Drive',
      appVersion: '0.17.0',
      systemVersion: 'Windows',
      ...(gramProxy ? { proxy: gramProxy } : {}),
    });
    this.client.setLogLevel('error');
    this.peer = null; // InputPeerChannel
    this._msgCache = new Map(); // bounded LRU of recently used Telegram message metadata
    this._msgCacheMax = 512;
    this._readChunks = new Map(); // key -> {buf, at}; LRU bounded to RAM_READ_CACHE_MAX
    this._readChunkInflight = new Map(); // exact-offset Telegram reads shared across concurrent WebDAV clients
    this._readChunkBytes = 0;
    this._readActive = 0; this._readForegroundActive = 0; this._readBackgroundActive = 0;
    this._readQueue = []; this._maxReadActive = 8; this._maxReadBackground = 2; this._maxReadQueue = 64;
    this._readQueueSequence = 0;
    this._readStats = { cacheHits: 0, cacheMisses: 0, remoteBytes: 0, remoteErrors: 0, floodWaits: 0, floodWaitUntil: 0, ramEvictions: 0, ramEvictedBytes: 0, deduplicatedRequests: 0, backgroundRemoteBytes: 0, foregroundRemoteBytes: 0, latencySamplesMs: [], samples: [] };
    this._readCacheMax = RAM_READ_CACHE_MAX;
    this._prefetchEnabled = true;
    this._prefetchControllers = new Set();
    this._prefetchStats = { queued: 0, completed: 0, failed: 0, cancelled: 0, dropped: 0, cacheHits: 0, cacheMisses: 0, remoteBytes: 0 };
    this._activeFloodWaits = new Map();
    this._login = null;
    this.previas = cacheDir ? new Previas(cacheDir, undefined, cacheMaxAgeDays) : null;
    this._filaPrev = [];
    this._naFila = new Set();
    this._trabalhando = 0;
    this._regioes = new Map(); // chave -> Set(offsets) de ícones de .exe
    this.chave = null; // chave-mestra da criptografia (Opções), quando ligada/desbloqueada
    this.uploadLimiter = new UploadRateLimiter(Number(uploadLimitKBps) * 1024);
  }

  sessionString() { return this.client.session.save(); }

  readCacheInfo() {
    const stats = this._readStats;
    const now = Date.now();
    while (stats.samples.length && stats.samples[0].at < now - 10000) stats.samples.shift();
    const recentBytes = stats.samples.reduce((sum, sample) => sum + sample.bytes, 0);
    const cacheLookups = stats.cacheHits + stats.cacheMisses;
    return {
      bytes: this._readChunkBytes, limit: this._readCacheMax, chunks: this._readChunks.size,
      messageEntries: this._msgCache.size, messageLimit: this._msgCacheMax,
      ramEvictions: stats.ramEvictions, ramEvictedBytes: stats.ramEvictedBytes,
      prefetch: { ...this._prefetchStats, enabled: this._prefetchEnabled, queued: this._filaPrev.length, active: this._prefetchControllers.size },
      inFlight: this._readChunkInflight.size, frequentlyAccessedChunks: [...this._readChunks.values()].map((item) => item.hits || 0).sort((a, b) => b - a).slice(0, 5), active: this._readActive, queued: this._readQueue.length,
      activeForeground: this._readForegroundActive, activeBackground: this._readBackgroundActive,
      remoteBytes: stats.remoteBytes, remoteBytesPerSecond: recentBytes * 1000 / 10000,
      cacheHits: stats.cacheHits, cacheMisses: stats.cacheMisses,
      cacheHitRatio: cacheLookups ? stats.cacheHits / cacheLookups : 0,
      networkErrors: stats.remoteErrors, floodWaits: stats.floodWaits,
      floodWaitUntil: stats.floodWaitUntil, deduplicatedRequests: stats.deduplicatedRequests,
      foregroundRemoteBytes: stats.foregroundRemoteBytes, backgroundRemoteBytes: stats.backgroundRemoteBytes,
      remoteReadLatencyMs: stats.latencySamplesMs && stats.latencySamplesMs.length ? stats.latencySamplesMs.reduce((a, b) => a + b, 0) / stats.latencySamplesMs.length : null,
      remoteReadLatencySamples: stats.latencySamplesMs ? stats.latencySamplesMs.length : 0,
      prefetchEfficiency: this._prefetchStats && this._prefetchStats.cacheHits + this._prefetchStats.cacheMisses ? this._prefetchStats.cacheHits / (this._prefetchStats.cacheHits + this._prefetchStats.cacheMisses) : 0,
    };
  }

  _recordRemoteRead(bytes) {
    const stats = this._readStats, now = Date.now();
    stats.remoteBytes += bytes;
    stats.samples.push({ at: now, bytes });
    while (stats.samples.length > 512 || (stats.samples.length && stats.samples[0].at < now - 10000)) stats.samples.shift();
  }

  async connect() { await this.client.connect(); }

  /** true = logado; false = sessão encerrada pelo Telegram; lança erro se for problema de rede. */
  async sessaoValida() {
    try { await this.client.invoke(new Api.updates.GetState()); return true; }
    catch (e) {
      if (/AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|SESSION_REVOKED|SESSION_EXPIRED|USER_DEACTIVATED|AUTH_KEY_DUPLICATED/.test(e.errorMessage || '')) return false;
      throw e;
    }
  }

  async isAuthorized() {
    try { return await this.client.checkAuthorization(); } catch { return false; }
  }

  async me() {
    const u = await this.client.getMe();
    return { id: String(u.id), name: [u.firstName, u.lastName].filter(Boolean).join(' '), username: u.username || '', phone: u.phone || '' };
  }

  // ---------- Login em etapas (a interface pede telefone, código, senha 2FA) ----------
  async sendCode(phone) {
    const r = await this.client.sendCode({ apiId: this.apiId, apiHash: this.apiHash }, phone);
    this._login = { phone, hash: r.phoneCodeHash };
    return { viaApp: r.isCodeViaApp };
  }

  async signIn(code) {
    if (!this._login) throw new Error('Request the code first');
    try {
      const r = await this.client.invoke(new Api.auth.SignIn({
        phoneNumber: this._login.phone, phoneCodeHash: this._login.hash, phoneCode: String(code).trim(),
      }));
      if (r instanceof Api.auth.AuthorizationSignUpRequired) throw new Error('This number has no Telegram account. Create the account in the Telegram app first.');
      return { needPassword: false };
    } catch (e) {
      if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true };
      throw e;
    }
  }

  /**
   * Login por QR Code (igual ao Telegram Desktop/TeleDrive). Chama onQr(url, expiraEm) a cada token novo.
   * Resolve {needPassword} quando o usuário escaneia; rejeita se cancelado.
   */
  async qrLogin(onQr, cancel) {
    const creds = { apiId: this.apiId, apiHash: this.apiHash };
    let scanned = false;
    let wake = null;
    const handler = (u) => { if (u instanceof Api.UpdateLoginToken) { scanned = true; if (wake) wake(); } };
    this.client.addEventHandler(handler);
    const exportar = () => this.client.invoke(new Api.auth.ExportLoginToken({ apiId: creds.apiId, apiHash: creds.apiHash, exceptIds: [] }));
    const tratar = async (r) => {
      if (r instanceof Api.auth.LoginTokenMigrateTo) {
        await this.client._switchDC(r.dcId);
        r = await this.client.invoke(new Api.auth.ImportLoginToken({ token: r.token }));
      }
      if (r instanceof Api.auth.LoginTokenSuccess) return { done: true };
      return { done: false, token: r };
    };
    try {
      while (!cancel.cancelled) {
        let r;
        try { r = await exportar(); }
        catch (e) { if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        const t = await tratar(r);
        if (t.done) return { needPassword: false };
        const tok = t.token;
        const url = 'tg://login?token=' + Buffer.from(tok.token).toString('base64url');
        onQr(url, tok.expires * 1000);
        // espera escanear, expirar (renova) ou cancelar
        const ms = Math.max(5000, Math.min(tok.expires * 1000 - Date.now() - 2000, 30000));
        await new Promise((res) => { wake = res; cancel.wake = res; setTimeout(res, ms); });
        wake = null;
        if (scanned) {
          scanned = false;
          try {
            const t2 = await tratar(await exportar());
            if (t2.done) return { needPassword: false };
          } catch (e) { if (e.errorMessage === 'SESSION_PASSWORD_NEEDED') return { needPassword: true }; throw e; }
        }
      }
      throw Object.assign(new Error('QR login cancelled'), { cancelled: true });
    } finally {
      this.client.removeEventHandler(handler);
    }
  }

  async checkPassword(password) {
    const pwd = await this.client.invoke(new Api.account.GetPassword());
    const srp = await computeCheck(pwd, password);
    await this.client.invoke(new Api.auth.CheckPassword({ password: srp }));
    return true;
  }

  async logout() {
    try { await this.client.invoke(new Api.auth.LogOut()); } catch {}
  }

  // ---------- Canal privado ----------
  /** Usa o canal salvo, procura um existente (marcado) ou cria um novo. */
  async ensureChannel(saved) {
    if (saved && saved.id && saved.hash) {
      this.peer = new Api.InputPeerChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) });
      try {
        await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(saved.id), accessHash: bigInt(saved.hash) })] }));
        return { ...saved, created: false };
      } catch (e) { this.log('Saved channel invalid, searching...', e.message); this.peer = null; }
    }
    // procura nos diálogos um canal criado pelo app
    for await (const d of this.client.iterDialogs({ limit: 500 })) {
      const ent = d.entity;
      if (ent instanceof Api.Channel && ent.creator && ent.title === CHANNEL_TITLE) {
        try {
          const full = await this.client.invoke(new Api.channels.GetFullChannel({ channel: ent }));
          if ((full.fullChat.about || '').includes(CHANNEL_MARK)) {
            this.peer = new Api.InputPeerChannel({ channelId: ent.id, accessHash: ent.accessHash });
            return { id: ent.id.toString(), hash: ent.accessHash.toString(), title: ent.title, created: false };
          }
        } catch {}
      }
    }
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: CHANNEL_TITLE,
      about: `Tele2Drive storage. Do not delete the messages here. ${CHANNEL_MARK}`,
      broadcast: true,
    }));
    const ch = res.chats.find((c) => c instanceof Api.Channel);
    this.peer = new Api.InputPeerChannel({ channelId: ch.id, accessHash: ch.accessHash });
    return { id: ch.id.toString(), hash: ch.accessHash.toString(), title: ch.title, created: true };
  }

  _cacheMessage(key, msg) {
    this._msgCache.delete(key);
    this._msgCache.set(key, { msg, at: Date.now() });
    while (this._msgCache.size > this._msgCacheMax) this._msgCache.delete(this._msgCache.keys().next().value);
  }

  // ---------- Envio ----------
  /** Envia um arquivo local como documento. Retorna {msgId, size}. */
  async uploadFile(localPath, displayName, caption, onProgress, ref) {
    const size = fs.statSync(localPath).size;
    const file = new CustomFile(displayName || path.basename(localPath), size, localPath);
    const msg = await this.client.sendFile(ref ? this._peerDe(ref) : this.peer, {
      file,
      caption: (caption || '').slice(0, 1000),
      forceDocument: true,
      workers: 8,
      progressCallback: onProgress ? (p) => onProgress(Number(p)) : undefined,
    });
    this._cacheMessage((ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + msg.id, msg);
    return { msgId: msg.id, size };
  }

  /**
   * Envio direto, sem arquivo temporário: os bytes que chegam da unidade vão sendo mandados ao Telegram
   * em pedaços de 512 KB. 'tamanho' (se conhecido) evita guardar nada; sem ele, guarda até 10 MB na memória.
   * Retorna {escrever(buf), concluir(caption) -> {msgId, size, cx?}, cancelar()}.
   */
  novoEnvio({ nome, tamanho, ref, cifrar, onProgress, retomar, aoParte }) {
    const tg = this;
    // retomar = { fileId, inicio }: continue an interrupted upload, reusing the file id and skipping the
    // parts Telegram already accepted. The skipped bytes are still encrypted and hashed, so the file MAC
    // and the size check cover the whole file, not only the part that is being re-sent.
    const fileId = retomar && retomar.fileId ? bigInt(String(retomar.fileId)) : bigInt.randBetween(bigInt(1), bigInt('9223372036854775807'));
    const cif = cifrar ? novoCifrador(cifrar) : null;
    const conhecido = Number.isFinite(tamanho) && tamanho >= 0;
    const info = () => ({ fileId: fileId.toString(), partes: Math.max(idx, 0) });
    let grande = conhecido ? tamanho > UP_GRANDE : null; // null = ainda não sabe
    const totalConhecido = conhecido ? Math.max(1, Math.ceil(tamanho / UP_PARTE)) : -1;
    const inicioParte = retomar ? Math.max(0, Math.floor(Number(retomar.inicio) || 0)) : 0;
    const pularBytes = inicioParte * UP_PARTE;
    let pend = [], pendTam = 0, idx = inicioParte, recebido = 0, enviado = pularBytes, erro = null, cancelado = false, saltados = 0;
    const voando = new Set();
    const mandar = (i, bytes, total) => {
      const p = (async () => {
        for (let t = 0; ; t++) {
          if (cancelado) throw new Error('Upload cancelled');
          let sender;
          try {
            await tg.uploadLimiter.wait(bytes.length);
            sender = await tg.client.getSender(tg.client.session.dcId);
            await sender.send(grande
              ? new Api.upload.SaveBigFilePart({ fileId, filePart: i, fileTotalParts: total, bytes })
              : new Api.upload.SaveFilePart({ fileId, filePart: i, bytes }));
            enviado += bytes.length;
            if (onProgress) onProgress(enviado);
            if (aoParte) { try { aoParte(i + 1); } catch {} }
            return;
          } catch (e) {
            if (e.seconds) { await new Promise((r) => setTimeout(r, Math.min(e.seconds, 60) * 1000)); continue; }
            if (t < 8) { await new Promise((r) => setTimeout(r, 1000 * (t + 1))); continue; }
            throw e;
          }
        }
      })();
      voando.add(p);
      p.catch((e) => { erro = erro || e; }).finally(() => voando.delete(p));
      return p;
    };
    const juntar = (n) => {
      const out = Buffer.allocUnsafe(n);
      let o = 0;
      while (o < n) {
        const b = pend[0], take = Math.min(b.length, n - o);
        b.copy(out, o, 0, take);
        o += take;
        if (take === b.length) pend.shift(); else pend[0] = b.subarray(take);
      }
      pendTam -= n;
      return out;
    };
    // manda os pedaços completos; no modo "sem tamanho" guarda sempre o último (ele leva o total)
    const despejar = async (fim) => {
      const pronto = () => {
        if (grande === null || pendTam === 0) return false;
        if (conhecido) return pendTam >= UP_PARTE || fim;
        return pendTam > UP_PARTE; // sem tamanho: o último pedaço fica para concluir()
      };
      while (pronto()) {
        while (voando.size >= UP_PARALELO) await Promise.race(voando).catch(() => {});
        if (erro) throw erro;
        mandar(idx++, juntar(Math.min(UP_PARTE, pendTam)), totalConhecido);
      }
    };
    return {
      async escrever(buf) {
        if (erro) throw erro;
        if (!buf.length) return;
        if (cif) buf = cif.cifrar(buf);
        recebido += buf.length;
        if (grande === null && recebido > UP_GRANDE) grande = true;
        // Resuming: drop the bytes that belong to the parts Telegram already has.
        if (pularBytes && saltados < pularBytes) {
          const take = Math.min(buf.length, pularBytes - saltados);
          saltados += take;
          buf = buf.subarray(take);
          if (!buf.length) return;
        }
        pend.push(Buffer.from(buf)); pendTam += buf.length;
        await despejar(false);
      },
      async concluir(caption) {
        if (grande === null) grande = false;
        await despejar(true);
        if (!conhecido && pendTam > 0) { // último pedaço: agora o total é conhecido
          await Promise.all([...voando]).catch(() => {});
          if (erro) throw erro;
          const total = idx + 1;
          await mandar(idx++, juntar(pendTam), grande ? total : -1);
        }
        await Promise.all([...voando]).catch(() => {});
        if (erro) throw erro;
        if (conhecido && recebido !== tamanho) throw new Error(`Incomplete upload (${recebido} of ${tamanho} bytes)`);
        const partes = Math.max(idx, 1);
        if (!recebido) throw new Error('Empty files are not sent to Telegram');
        const arq = grande ? new Api.InputFileBig({ id: fileId, parts: partes, name: nome }) : new Api.InputFile({ id: fileId, parts: partes, name: nome, md5Checksum: '' });
        const ref2 = ref || null;
        const msg = await tg.client.sendFile(ref2 ? tg._peerDe(ref2) : tg.peer, {
          file: arq, caption: (caption || '').slice(0, 1000), forceDocument: true,
          attributes: [new Api.DocumentAttributeFilename({ fileName: nome })],
        });
        tg._cacheMessage((ref2 ? `${ref2.type}${ref2.id || ''}` : 'tdc') + ':' + msg.id, msg);
        const extra = retomar ? { fileId: fileId.toString(), partes: Math.max(idx, 1) } : null;
        const base = cif ? { msgId: msg.id, size: recebido, cx: cif.iv, mac: cif.tag() } : { msgId: msg.id, size: recebido };
        return extra ? { ...base, ...extra } : base;
      },
      cancelar() { cancelado = true; },
      get recebido() { return recebido; },
      get checkpoint() { return info(); },
    };
  }

  /** Decifra (se o arquivo foi enviado com criptografia) um trecho lido no byte 'offset'. */
  _abrir(part, offset, buf) {
    if (!part || typeof part !== 'object' || !part.cx) return buf;
    if (!this.chave) throw Object.assign(new Error('This file is encrypted. Enter the encryption password in Options to open it.'), { code: 'EACCES' });
    return aplicarCTR(this.chave, part.cx, offset, buf);
  }

  async deleteMessages(ids, ref) {
    const list = [...new Set(ids)].filter((x) => Number.isInteger(x));
    if (ref && ref.type !== 'channel') return; // só apaga nos canais do TeleDisco
    const canal = ref ? new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }) : this.peer;
    const pre = ref ? `channel${ref.id}` : 'tdc';
    for (let i = 0; i < list.length; i += 100) {
      const slice = list.slice(i, i + 100);
      await this.client.invoke(new Api.channels.DeleteMessages({ channel: canal, id: slice }));
      slice.forEach((id) => this._msgCache.delete(pre + ':' + id));
    }
  }

  // ---------- Pastas = canais privados ----------
  async criarCanal(titulo) {
    const res = await this.client.invoke(new Api.channels.CreateChannel({
      title: String(titulo).slice(0, 128),
      about: 'Tele2Drive folder. Whatever you send here shows up in the folder on your computer. #teledisco-pasta',
      broadcast: true,
    }));
    const ch = res.chats.find((c) => c instanceof Api.Channel);
    return { type: 'channel', id: ch.id.toString(), hash: ch.accessHash.toString() };
  }

  async renomearCanal(ref, titulo) {
    await this.client.invoke(new Api.channels.EditTitle({ channel: new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) }), title: String(titulo).slice(0, 128) }));
  }

  /** Encaminha mensagens (sem reenviar o arquivo). Retorna os novos ids na mesma ordem. */
  async encaminhar(deRef, ids, paraRef) {
    const r = await this.client.forwardMessages(this._peerDe(paraRef), { messages: ids, fromPeer: deRef ? this._peerDe(deRef) : this.peer, dropAuthor: true, silent: true });
    return ids.map((_, i) => (r[i] && r[i].id) || null);
  }

  /** Para cada id, true se a mensagem ainda existe com arquivo. */
  async mensagensExistem(ref, ids) {
    const msgs = await this.client.getMessages(this._peerDe(ref), { ids });
    return ids.map((_, i) => !!(msgs[i] && msgs[i].media && !(msgs[i] instanceof Api.MessageEmpty)));
  }

  async canalExiste(ref) {
    try {
      const r = await this.client.invoke(new Api.channels.GetChannels({ id: [new Api.InputChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) })] }));
      const c = r.chats && r.chats[0];
      return !!c && !(c instanceof Api.ChannelForbidden) && !c.left;
    } catch (e) {
      const m = e.errorMessage || '';
      if (/CHANNEL_INVALID|CHANNEL_PRIVATE|CHANNEL_PUBLIC_GROUP_NA/.test(m)) return false;
      return true; // erro de rede: na dúvida, não mexe
    }
  }

  /** Canais privados (não grupos) criados por você, menos o canal principal do TeleDisco. */
  async meusCanais() {
    const principal = this.peer && this.peer.channelId ? this.peer.channelId.toString() : null;
    const lista = [];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (!(e instanceof Api.Channel) || !e.broadcast || !e.creator || e.username || e.left) continue;
      if (e.id.toString() === principal) continue;
      lista.push({ id: e.id.toString(), hash: e.accessHash.toString(), title: e.title || 'Channel' });
    }
    return lista;
  }

  /** Id da mensagem mais recente na conversa; útil para avançar cursores mesmo sem anexos. */
  async ultimoId(ref) {
    const [msg] = await this.client.getMessages(this._peerDe(ref), { limit: 1 });
    return Number.isInteger(msg && msg.id) ? msg.id : 0;
  }

  /** Todas as mensagens com arquivo de um canal, com id > minId. Gera {msg, info}. */
  async *varrerCanal(ref, minId, { incluirCurtos = true, maxId } = {}) {
    const options = { minId: minId || 0, waitTime: 1 };
    if (Number.isInteger(maxId) && maxId > 0) options.maxId = maxId;
    for await (const msg of this.client.iterMessages(this._peerDe(ref), options)) {
      if (!msg || !msg.media) continue;
      yield { msg, info: infoMidia(msg, { incluirCurtos }) };
    }
  }

  // ---------- Leitura ----------
  /** InputPeer de uma conversa (ref salvo no índice) ou o canal do TeleDisco. */
  _peerDe(ref) {
    if (!ref) return this.peer;
    if (ref.type === 'self') return new Api.InputPeerSelf();
    if (ref.type === 'channel') return new Api.InputPeerChannel({ channelId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
    if (ref.type === 'chat') return new Api.InputPeerChat({ chatId: bigInt(ref.id) });
    if (ref.type === 'user') return new Api.InputPeerUser({ userId: bigInt(ref.id), accessHash: bigInt(ref.hash || 0) });
    throw new Error('Unknown chat');
  }

  /** Aceita o número da mensagem (canal do TeleDisco) ou a parte do índice {msgId, chat, thumb}. */
  async _message(part, fresh) {
    const ref = typeof part === 'object' ? part.chat : null;
    const msgId = typeof part === 'object' ? part.msgId : part;
    const ck = (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + msgId;
    const c = this._msgCache.get(ck);
    if (!fresh && c && Date.now() - c.at < 30 * 60 * 1000) {
      this._cacheMessage(ck, c.msg); // refresh LRU position and expiry
      return c.msg;
    }
    if (c) this._msgCache.delete(ck);
    const [msg] = await this.client.getMessages(this._peerDe(ref), { ids: [msgId] });
    if (!msg || !msg.media || !(msg.media.document || msg.media.photo)) {
      throw Object.assign(new Error(`Message ${msgId} not found (was it deleted on Telegram?)`), { code: 'ENOENT' });
    }
    this._cacheMessage(ck, msg);
    return msg;
  }

  _localizacao(msg, part) {
    if (msg.media.document) {
      const doc = msg.media.document;
      return { dcId: doc.dcId, loc: new Api.InputDocumentFileLocation({ id: doc.id, accessHash: doc.accessHash, fileReference: doc.fileReference, thumbSize: '' }) };
    }
    const ph = msg.media.photo;
    const thumb = (typeof part === 'object' && part.thumb) || maiorFoto(ph).type;
    return { dcId: ph.dcId, loc: new Api.InputPhotoFileLocation({ id: ph.id, accessHash: ph.accessHash, fileReference: ph.fileReference, thumbSize: thumb }) };
  }

  _transientReadError(error) {
    const code = String(error && error.code || '').toUpperCase();
    if (/^(ECONNRESET|ETIMEDOUT|EPIPE|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|EAI_AGAIN)$/.test(code)) return true;
    const message = String(error && (error.errorMessage || error.message) || '').toUpperCase();
    return /(?:NETWORK|CONNECTION|DISCONNECT|SOCKET|TIMEOUT|TIMED OUT|RPC_CALL_FAIL|INTERNAL|SERVER_ERROR|TEMPORAR|503|502|500)/.test(message);
  }

  async _getChunk(part, offset, state, signal) {
    let attempt = 0, floodWaits = 0;
    while (attempt < 5) {
      checkAbort(signal);
      try {
        const msg = await this._message(part, attempt > 0 && state.refRefresh);
        checkAbort(signal);
        const { dcId: dcDoc, loc } = this._localizacao(msg, part);
        const dcId = state.dcId || dcDoc;
        const sender = await this.client.getSender(dcId);
        checkAbort(signal);
        const r = await this.client.invokeWithSender(new Api.upload.GetFile({
          location: loc,
          offset: bigInt(offset),
          limit: CHUNK,
          precise: false,
          cdnSupported: false,
        }), sender);
        checkAbort(signal);
        return Buffer.from(r.bytes);
      } catch (e) {
        if (signal && signal.aborted || e.code === 'ABORT_ERR') throw abortError();
        const m = e.errorMessage || e.message || '';
        if (e.code === 'ENOENT') throw e;
        if (m.startsWith('FILE_REFERENCE')) { state.refRefresh = true; attempt++; continue; }
        if (e.newDc || m.startsWith('FILE_MIGRATE')) { state.dcId = e.newDc; attempt++; continue; }
        const floodMatch = /FLOOD_WAIT_(\d+)/i.exec(m);
        const waitSeconds = Number(e.seconds ?? (floodMatch && floodMatch[1]));
        if (Number.isFinite(waitSeconds) && waitSeconds > 0) {
          if (++floodWaits > 5) throw e;
          this._readStats.floodWaits++;
          this._activeFloodWaits ||= new Map();
          const waitId = crypto.randomBytes(6).toString('hex');
          this._activeFloodWaits.set(waitId, Date.now() + waitSeconds * 1000);
          this._readStats.floodWaitUntil = Math.max(...this._activeFloodWaits.values());
          try { await delayAbortable(waitSeconds * 1000, signal); }
          finally {
            this._activeFloodWaits.delete(waitId);
            this._readStats.floodWaitUntil = Math.max(0, ...this._activeFloodWaits.values());
          }
          continue;
        }
        if (attempt < 4 && this._transientReadError(e)) {
          const base = Math.min(8000, 400 * (2 ** attempt));
          await delayAbortable(base + Math.random() * base * 0.25, signal);
          attempt++;
          continue;
        }
        throw e;
      }
    }
    throw new Error('Failed to download chunk after retries');
  }

  // ---------- Cache de carregamento (prévias) ----------
  _chavePrev(part) {
    const ref = typeof part === 'object' ? part.chat : null;
    const id = typeof part === 'object' ? part.msgId : part;
    return (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + id + (part && part.thumb ? ':' + part.thumb : '');
  }

  /** O 1º trecho de todo arquivo e o último (se o tamanho é conhecido) ficam guardados em disco. */
  _cacheavel(part, offset) {
    if (!this.previas) return false;
    if (offset === 0) return true;
    const size = typeof part === 'object' ? part.size : 0;
    if (size && offset === Math.floor((size - 1) / CHUNK) * CHUNK) return true;
    const r = this._regioes.get(this._chavePrev(part));
    return !!r && r.has(offset);
  }

  /** Trechos com os ícones de um .exe (até 6 MB), a partir do 1º trecho. */
  _anotarRegiao(part, buf0) {
    const r = regiaoIconesPE(buf0);
    if (!r) return [];
    const size = typeof part === 'object' ? part.size : 0;
    const offs = [];
    for (let o = Math.floor(r.inicio / CHUNK) * CHUNK; o < r.inicio + r.tam && offs.length < 6; o += CHUNK) {
      if (o > 0 && (!size || o < size)) offs.push(o);
    }
    if (offs.length) this._regioes.set(this._chavePrev(part), new Set(offs));
    return offs;
  }

  _lerCacheRAM(key) {
    const item = this._readChunks.get(key);
    if (!item) return null;
    this._readChunks.delete(key);
    item.at = Date.now();
    item.hits = (item.hits || 0) + 1;
    this._readChunks.set(key, item); // LRU touch
    return item.buf;
  }

  setResourceLimits({ readActive, readBackground, ramCacheBytes, messageCacheEntries, prefetchEnabled } = {}) {
    if (Number.isFinite(readActive)) this._maxReadActive = Math.max(2, Math.min(8, Math.floor(readActive)));
    if (Number.isFinite(readBackground)) this._maxReadBackground = Math.max(0, Math.min(2, Math.floor(readBackground)));
    if (Number.isFinite(ramCacheBytes)) this._readCacheMax = Math.max(4 * 1024 * 1024, Math.min(RAM_READ_CACHE_MAX, Math.floor(ramCacheBytes)));
    if (Number.isFinite(messageCacheEntries)) this._msgCacheMax = Math.max(32, Math.min(2048, Math.floor(messageCacheEntries)));
    if (prefetchEnabled !== undefined) this.setPrefetchEnabled(!!prefetchEnabled);
    while (this._msgCache.size > this._msgCacheMax) this._msgCache.delete(this._msgCache.keys().next().value);
    while (this._readChunkBytes > this._readCacheMax && this._readChunks.size) {
      const oldestKey = this._readChunks.keys().next().value;
      const oldest = this._readChunks.get(oldestKey);
      this._readChunks.delete(oldestKey); this._readChunkBytes -= oldest.buf.length;
      this._readStats.ramEvictions = (this._readStats.ramEvictions || 0) + 1; this._readStats.ramEvictedBytes = (this._readStats.ramEvictedBytes || 0) + oldest.buf.length;
    }
    this._drainReadQueue();
  }

  setPrefetchEnabled(enabled) {
    this._prefetchEnabled = !!enabled;
    if (!this._prefetchEnabled) {
      for (const item of this._filaPrev.splice(0)) { this._naFila.delete(item.k); this._prefetchStats.dropped++; }
      for (const controller of this._prefetchControllers) controller.abort();
    }
  }

  _guardarCacheRAM(key, buf) {
    if (!buf || !buf.length || buf.length > this._readCacheMax) return;
    const previous = this._readChunks.get(key);
    if (previous) { this._readChunkBytes -= previous.buf.length; this._readChunks.delete(key); }
    const copy = Buffer.from(buf);
    this._readChunks.set(key, { buf: copy, at: Date.now(), hits: 0 });
    this._readChunkBytes += copy.length;
    while (this._readChunkBytes > this._readCacheMax && this._readChunks.size) {
      const oldestKey = this._readChunks.keys().next().value;
      const oldest = this._readChunks.get(oldestKey);
      this._readChunks.delete(oldestKey);
      this._readChunkBytes -= oldest.buf.length;
      this._readStats.ramEvictions = (this._readStats.ramEvictions || 0) + 1; this._readStats.ramEvictedBytes = (this._readStats.ramEvictedBytes || 0) + oldest.buf.length;
    }
  }

  _canRunRead(priority) {
    return this._readActive < this._maxReadActive && (priority !== 'background' || this._readBackgroundActive < this._maxReadBackground);
  }

  _takeReadSlot(priority) {
    this._readActive++;
    if (priority === 'background') this._readBackgroundActive++;
    else this._readForegroundActive++;
  }

  _adquirirSlotLeitura(signal, priority = 'foreground', entry = null) {
    checkAbort(signal);
    if (this._canRunRead(priority)) { this._takeReadSlot(priority); return Promise.resolve(); }
    if (this._readQueue.length >= this._maxReadQueue) throw Object.assign(new Error('Too many concurrent remote reads; try again shortly.'), { code: 'EBUSY' });
    return new Promise((resolve, reject) => {
      const waiter = {
        signal, priority, entry, sequence: this._readQueueSequence++,
        resolve: () => { signal?.removeEventListener('abort', onAbort); this._takeReadSlot(waiter.priority); resolve(); },
        reject: (error) => { signal?.removeEventListener('abort', onAbort); reject(error); },
      };
      const onAbort = () => {
        const i = this._readQueue.indexOf(waiter);
        if (i >= 0) this._readQueue.splice(i, 1);
        waiter.reject(abortError());
      };
      this._readQueue.push(waiter);
      this._readQueue.sort((a, b) => (a.priority === b.priority ? a.sequence - b.sequence : a.priority === 'foreground' ? -1 : 1));
      if (signal) { signal.addEventListener('abort', onAbort, { once: true }); if (signal.aborted) onAbort(); }
    });
  }

  _drainReadQueue() {
    while (this._readQueue.length) {
      const i = this._readQueue.findIndex((waiter) => waiter.signal?.aborted || this._canRunRead(waiter.priority));
      if (i < 0) return;
      const [waiter] = this._readQueue.splice(i, 1);
      if (waiter.signal?.aborted) { waiter.reject(abortError()); continue; }
      waiter.resolve();
    }
  }

  _liberarSlotLeitura(priority = 'foreground') {
    this._readActive = Math.max(0, this._readActive - 1);
    if (priority === 'background') this._readBackgroundActive = Math.max(0, this._readBackgroundActive - 1);
    else this._readForegroundActive = Math.max(0, this._readForegroundActive - 1);
    this._drainReadQueue();
  }

  _promoteReadEntry(entry) {
    if (entry.priority !== 'background' || entry.slotAcquired) return;
    entry.priority = 'foreground';
    const waiter = this._readQueue.find((item) => item.entry === entry);
    if (waiter) {
      waiter.priority = 'foreground';
      this._readQueue.sort((a, b) => (a.priority === b.priority ? a.sequence - b.sequence : a.priority === 'foreground' ? -1 : 1));
      this._drainReadQueue();
    }
  }

  async _lerChunkCompartilhado(part, offset, state, signal, cacheKey, onRemoteChunk, priority = 'foreground') {
    let entry = this._readChunkInflight.get(cacheKey);
    if (!entry) {
      const controller = new AbortController();
      entry = { controller, waiters: 0, done: false, promise: null, remoteCallbacks: new Set(), priority };
      entry.promise = (async () => {
        await this._adquirirSlotLeitura(controller.signal, entry.priority, entry);
        entry.slotAcquired = true;
        entry.slotPriority = entry.priority;
        entry.remoteAttempted = true;
        const requestStarted = Date.now();
        try { return await this._getChunk(part, offset, state, controller.signal); }
        finally {
          this._readStats.latencySamplesMs ||= [];
          this._readStats.latencySamplesMs.push(Math.max(0, Date.now() - requestStarted));
          if (this._readStats.latencySamplesMs.length > 100) this._readStats.latencySamplesMs.shift();
          this._liberarSlotLeitura(entry.slotPriority);
        }
      })().then((buf) => {
        this._recordRemoteRead(buf.length);
        this._prefetchStats ||= { remoteBytes: 0 };
        if (entry.slotPriority === 'background') { this._readStats.backgroundRemoteBytes = (this._readStats.backgroundRemoteBytes || 0) + buf.length; this._prefetchStats.remoteBytes = (this._prefetchStats.remoteBytes || 0) + buf.length; }
        else this._readStats.foregroundRemoteBytes = (this._readStats.foregroundRemoteBytes || 0) + buf.length;
        // A shared Telegram chunk is one network transfer; attribute its bytes once to the first active reader.
        const remoteCallback = entry.remoteCallbacks.values().next().value;
        if (remoteCallback) { try { remoteCallback(buf.length); } catch {} }
        this._guardarCacheRAM(cacheKey, buf);
        return buf;
      }).catch((error) => {
        if (entry.remoteAttempted && error && error.name !== 'AbortError' && error.code !== 'ABORT_ERR') this._readStats.remoteErrors++;
        throw error;
      }).finally(() => {
        entry.done = true;
        if (this._readChunkInflight.get(cacheKey) === entry) this._readChunkInflight.delete(cacheKey);
      });
      entry.promise.catch(() => {});
      this._readChunkInflight.set(cacheKey, entry);
    } else this._readStats.deduplicatedRequests = (this._readStats.deduplicatedRequests || 0) + 1;
    if (onRemoteChunk) entry.remoteCallbacks.add(onRemoteChunk);
    if (priority === 'foreground') this._promoteReadEntry(entry);
    entry.waiters++;
    try { return await awaitWithSignal(entry.promise, signal); }
    finally { entry.waiters--; if (!entry.waiters && !entry.done) entry.controller.abort(); }
  }

  async _trecho(part, offset, state, signal, onRemoteChunk, onCacheEvent, priority = 'foreground') {
    checkAbort(signal);
    const cacheKey = this._chavePrev(part) + '@' + offset;
    const markSource = (source) => { state.cacheSources ||= new Map(); state.cacheSources.set(offset, source); };
    const ram = this._lerCacheRAM(cacheKey);
    if (ram) { markSource('cache'); this._readStats.cacheHits++; if (priority === 'background') this._prefetchStats.cacheHits++; if (onCacheEvent) onCacheEvent('hit'); return ram; }
    const anotar = (b) => { try { this._anotarRegiao(part, this._abrir(part, 0, b)); } catch {} };
    if (this.previas) {
      const expected = Number.isFinite(part && part.size) && part.size > offset ? Math.min(CHUNK, part.size - offset) : null;
      const b = await this.previas.ler(this._chavePrev(part), offset, expected);
      checkAbort(signal);
      if (b) { markSource('cache'); this._readStats.cacheHits++; if (priority === 'background') this._prefetchStats.cacheHits++; if (onCacheEvent) onCacheEvent('hit'); this._guardarCacheRAM(cacheKey, b); if (offset === 0) anotar(b); return b; }
    }
    markSource('remote');
    this._readStats.cacheMisses++;
    if (priority === 'background') this._prefetchStats.cacheMisses++;
    if (onCacheEvent) onCacheEvent('miss');
    const buf = await this._lerChunkCompartilhado(part, offset, state, signal, cacheKey, onRemoteChunk, priority);
    checkAbort(signal);
    if (offset === 0 && this.previas) anotar(buf);
    if (this._cacheavel(part, offset)) this.previas.gravar(this._chavePrev(part), offset, buf).catch(() => {});
    return buf;
  }

  /**
   * Ao abrir uma pasta: busca de uma vez os dados das mensagens e baixa em segundo plano o começo
   * dos arquivos que o Windows lê para miniaturas/propriedades (fotos, vídeos, músicas, PDF, Office, .exe).
   */
  preaquecer(arquivos) {
    if (!this.previas || !this._prefetchEnabled) return;
    const RE = /\.(jpe?g|png|gif|webp|bmp|heic|tiff?|mp4|mkv|mov|avi|wmv|webm|m4v|3gp|mp3|m4a|flac|wav|ogg|opus|pdf|docx?|xlsx?|pptx?|exe|dll|epub|psd|zip|apk)$/i;
    const FIM = /\.(mp4|mov|m4v|3gp|mkv|webm|avi|pdf|docx|xlsx|pptx|epub|zip|apk)$/i; // índice/sumário no fim do arquivo
    const novos = [];
    for (const f of arquivos.slice(0, 300)) {
      if (!RE.test(f.path) || !f.parts || !f.parts.length) continue;
      const pts = [{ part: f.parts[0], o: 0 }];
      const ult = f.parts[f.parts.length - 1];
      if (FIM.test(f.path) && ult.size > CHUNK) pts.push({ part: ult, o: Math.floor((ult.size - 1) / CHUNK) * CHUNK });
      for (const x of pts) {
        const k = this._chavePrev(x.part) + '@' + x.o;
        if (this._naFila.has(k)) continue;
        this._naFila.add(k);
        novos.push({ ...x, k });
      }
    }
    if (!novos.length) return;
    const merged = novos.concat(this._filaPrev); // current folder is first; stale queued prefetch is discarded below
    this._filaPrev = merged.slice(0, 600);
    for (const dropped of merged.slice(600)) { this._naFila.delete(dropped.k); this._prefetchStats.dropped++; }
    this._prefetchStats.queued += novos.length;
    this._aquecerMensagens(novos.map((x) => x.part)).catch(() => {}).finally(() => this._rodarFila());
  }

  async _aquecerMensagens(partes) {
    const grupos = new Map();
    for (const pt of partes) {
      const ref = pt.chat || null;
      const ck = (ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + pt.msgId;
      const c = this._msgCache.get(ck);
      if (c && Date.now() - c.at < 30 * 60 * 1000) continue;
      const g = JSON.stringify(ref);
      if (!grupos.has(g)) grupos.set(g, { ref, ids: [] });
      grupos.get(g).ids.push(pt.msgId);
    }
    for (const { ref, ids } of grupos.values()) {
      if (!this._prefetchEnabled) return;
      for (let i = 0; i < ids.length; i += 100) {
        if (!this._prefetchEnabled) return;
        const lote = ids.slice(i, i + 100);
        const msgs = await this.client.getMessages(this._peerDe(ref), { ids: lote });
        msgs.forEach((m) => {
          if (m && m.media && (m.media.document || m.media.photo)) this._cacheMessage((ref ? `${ref.type}${ref.id || ''}` : 'tdc') + ':' + m.id, m);
        });
      }
    }
  }

  _rodarFila() {
    while (this._prefetchEnabled && this._trabalhando < 3 && this._filaPrev.length) {
      const x = this._filaPrev.shift();
      const controller = new AbortController();
      this._prefetchControllers.add(controller);
      this._trabalhando++;
      (async () => {
        const buf = await this._trecho(x.part, x.o, {}, controller.signal, undefined, undefined, 'background');
        if (x.o === 0) { // .exe: já busca também o pedaço onde ficam os ícones
          let claro = null; try { claro = this._abrir(x.part, 0, buf); } catch {}
          const extra = this._anotarRegiao(x.part, claro).map((o) => ({ part: x.part, o, k: this._chavePrev(x.part) + '@' + o }))
            .filter((y) => !this._naFila.has(y.k));
          extra.forEach((y) => this._naFila.add(y.k));
          this._filaPrev = extra.concat(this._filaPrev);
        }
      })().then(() => { this._prefetchStats.completed++; }, () => { if (controller.signal.aborted) this._prefetchStats.cancelled++; else this._prefetchStats.failed++; }).finally(() => { this._prefetchControllers.delete(controller); this._trabalhando--; this._naFila.delete(x.k); this._rodarFila(); });
    }
  }

  /** Lê bytes [start, end] (inclusivo). A signal cancela retries e leituras pendentes quando o cliente fecha. */
  async *readRange(part, start, end, { signal, onRemoteChunk, onCacheEvent, onServedChunk, onRawChunk, priority = 'foreground' } = {}) {
    if (end < start) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    let completed = false;
    try {
      checkAbort(controller.signal);
      if (part && part.cx && !this.chave) this._abrir(part, 0, Buffer.alloc(0)); // erro claro: falta a senha
      const first = Math.floor(start / CHUNK) * CHUNK;
      const state = {};
      const pending = [];
      let nextOffset = first;
      const requestedChunks = Math.floor(end / CHUNK) - Math.floor(first / CHUNK) + 1;
      // Keep the first probe serial for shell metadata reads, then adapt the pipeline to the requested span (max 4).
      let paralelo = 1, lidos = 0;
      const launch = () => {
        while (!controller.signal.aborted && pending.length < paralelo && nextOffset <= end) {
          const o = nextOffset;
          nextOffset += CHUNK;
          const p = this._trecho(part, o, state, controller.signal, onRemoteChunk, onCacheEvent, priority);
          p.catch(() => {}); // early consumer cancellation may leave a bounded in-flight request
          pending.push({ o, p });
        }
      };
      launch();
      while (pending.length) {
        checkAbort(controller.signal);
        const { o, p } = pending.shift();
        const raw = await p;
        const chunkFromCache = state.cacheSources?.get(o) === 'cache';
        state.cacheSources?.delete(o);
        checkAbort(controller.signal);
        // onRawChunk recebe o texto cifrado antes de decifrar: é assim que a verificação de integridade
        // confere o MAC do arquivo sem baixar os bytes duas vezes.
        if (onRawChunk) { try { onRawChunk(raw); } catch {} }
        const buf = this._abrir(part, o, raw);
        lidos++;
        if (lidos >= 2) paralelo = Math.min(PARALLEL, Math.max(1, requestedChunks - lidos));
        launch();
        const s = Math.max(start - o, 0);
        const e = Math.min(end - o + 1, buf.length);
        if (s < e) {
          if (onServedChunk) { try { onServedChunk({ offset: o + s, bytes: e - s, fromCache: chunkFromCache }); } catch {} }
          yield buf.subarray(s, e);
        }
        if (buf.length < CHUNK) { controller.abort(); break; } // EOF: cancel any speculative next chunk
      }
      completed = true;
    } finally {
      if (!completed) controller.abort();
      if (signal) signal.removeEventListener('abort', abort);
    }
  }

  // ---------- Sincronização: conversas e mídia ----------
  /** Mensagens Salvas + canais e grupos da conta (menos o canal do próprio TeleDisco). */
  async listarConversas() {
    const meuCanal = this.peer && this.peer.channelId ? this.peer.channelId.toString() : null;
    const lista = [{ key: 'self', title: 'Saved Messages', kind: 'salvas', ref: { type: 'self' }, criador: true }];
    for await (const d of this.client.iterDialogs({ limit: 2000 })) {
      const e = d.entity;
      if (e instanceof Api.Channel) {
        if (e.left || e.id.toString() === meuCanal) continue;
        lista.push({ key: 'c' + e.id, title: e.title || 'Untitled', kind: e.megagroup ? 'grupo' : 'canal', ref: { type: 'channel', id: e.id.toString(), hash: e.accessHash.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: !e.username });
      } else if (e instanceof Api.Chat) {
        if (e.deactivated || e.left || e.migratedTo) continue;
        lista.push({ key: 'g' + e.id, title: e.title || 'Untitled', kind: 'grupo', ref: { type: 'chat', id: e.id.toString() }, criador: !!e.creator, admin: !!e.adminRights, privado: true });
      }
    }
    return lista;
  }

  /** Percorre fotos, vídeos, arquivos e músicas de uma conversa com id > minId. Gera {msg, info}. */
  async *varrerMidia(ref, minId) {
    const peer = ref.type === 'self' ? 'me' : this._peerDe(ref);
    const vistos = new Set();
    const filtros = [new Api.InputMessagesFilterPhotoVideo(), new Api.InputMessagesFilterDocument(), new Api.InputMessagesFilterMusic()];
    for (const filter of filtros) {
      for await (const msg of this.client.iterMessages(peer, { filter, minId: minId || 0, waitTime: 1 })) {
        if (!msg || vistos.has(msg.id)) continue;
        vistos.add(msg.id);
        yield { msg, info: infoMidia(msg) };
      }
    }
  }

  // ---------- Backup do índice dentro do próprio canal ----------
  async backupIndex(json) {
    const buf = Buffer.from(JSON.stringify(json));
    const envio = this.novoEnvio({ nome: INDEX_FILE_NAME, tamanho: buf.length });
    for (let o = 0; o < buf.length; o += UP_PARTE) await envio.escrever(buf.subarray(o, o + UP_PARTE));
    const { msgId } = await envio.concluir(`${CHANNEL_MARK} index rev ${json.rev}`);
    try { await this.client.invoke(new Api.messages.UpdatePinnedMessage({ peer: this.peer, id: msgId, silent: true })); } catch {}
    return msgId;
  }

  /** Procura o backup de índice mais recente no canal. Se for o mesmo ou mais antigo que 'conhecido', não baixa. */
  async findLatestIndex(conhecido) {
    const achar = (msgs) => {
      let best = null;
      for (const m of msgs || []) {
        const name = m.media?.document?.attributes?.find((a) => a.fileName)?.fileName;
        if (name !== INDEX_FILE_NAME) continue;
        if (!best || m.id > best.id) best = m;
      }
      return best;
    };
    // Read recent channel timeline first (avoids Telegram server-side search indexing lag after upload)
    let best = achar(await this.client.getMessages(this.peer, { limit: 30 }));
    if (!best) best = achar(await this.client.getMessages(this.peer, { limit: 30, search: INDEX_FILE_NAME }));
    if (!best) return null;
    if (conhecido && best.id <= conhecido) return { msgId: best.id, igual: true };
    const buf = await this.client.downloadMedia(best, {});
    const data = JSON.parse(Buffer.from(buf).toString('utf8'));
    return { msgId: best.id, data };
  }

  async disconnect() {
    try { await this.client.disconnect(); } catch {}
    if (this.previas) this.previas.close();
    this.setPrefetchEnabled(false);
    for (const entry of this._readChunkInflight.values()) entry.controller.abort();
    this._readChunkInflight.clear();
    this._readChunks.clear(); this._readChunkBytes = 0;
  }
}

function maiorFoto(ph) {
  let melhor = { type: 'x', size: 0 };
  for (const sz of ph.sizes || []) {
    if (sz instanceof Api.PhotoStrippedSize || sz instanceof Api.PhotoPathSize || sz instanceof Api.PhotoCachedSize) continue;
    const tam = sz.sizes ? Math.max(...sz.sizes) : sz.size || 0;
    if (sz.type && tam >= melhor.size) melhor = { type: sz.type, size: tam };
  }
  return melhor;
}

const EXT_MIME = { 'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/x-flac': '.flac', 'audio/flac': '.flac', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf', 'application/zip': '.zip', 'application/vnd.android.package-archive': '.apk' };

function dataNome(msg) {
  const d = new Date((msg.date || 0) * 1000);
  const z = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

/** Nome, tamanho e tipo do arquivo de uma mensagem; null se não for arquivo (figurinha, e voz/GIF/vídeo redondo quando incluirCurtos=false). */
function infoMidia(msg, { incluirCurtos = false } = {}) {
  const m = msg.media;
  if (!m) return null;
  if (m.photo && m.photo.sizes) {
    const f = maiorFoto(m.photo);
    if (!f.size) return null;
    return { name: `foto_${dataNome(msg)}_${msg.id}.jpg`, size: f.size, mime: 'image/jpeg', thumb: f.type };
  }
  const doc = m.document;
  if (!doc || !doc.attributes) return null;
  const at = (cls) => doc.attributes.find((a) => a instanceof cls);
  if (at(Api.DocumentAttributeSticker)) return null;
  const animated = at(Api.DocumentAttributeAnimated);
  if (!incluirCurtos && animated) return null;
  const audio = at(Api.DocumentAttributeAudio);
  if (!incluirCurtos && audio && audio.voice) return null;
  const video = at(Api.DocumentAttributeVideo);
  if (!incluirCurtos && video && video.roundMessage) return null;
  const mime = (doc.mimeType || '').split(';')[0].trim().toLowerCase();
  let name = at(Api.DocumentAttributeFilename)?.fileName;
  if (!name && audio && (audio.performer || audio.title)) name = [audio.performer, audio.title].filter(Boolean).join(' - ') + (EXT_MIME[mime] || '.mp3');
  if (!name) name = `${video ? 'video' : animated ? 'gif' : audio ? 'audio' : 'file'}_${dataNome(msg)}_${msg.id}${EXT_MIME[mime] || ''}`;
  return { name, size: Number(doc.size), mime };
}

/**
 * Checks an app key against Telegram before it gets saved: connects with an empty session and asks
 * for the server config. A bad api_id/api_hash is refused on that first call, so a typo is caught
 * right there instead of leaving the user in front of a QR code that never loads.
 * A connection route can be passed in to prove that a proxy actually reaches Telegram.
 */
async function validarChave(apiId, apiHash, proxy = null) {
  const id = Number(String(apiId || '').trim());
  const hash = String(apiHash || '').trim().toLowerCase();
  if (!Number.isInteger(id) || id <= 0) throw new Error('api_id must be a number.');
  if (!/^[0-9a-f]{32}$/.test(hash)) throw new Error('api_hash must be 32 hexadecimal characters (0-9, a-f).');
  const gramProxy = proxy ? proxyModule.toGramJs(proxy) : undefined;
  const c = new TelegramClient(new StringSession(''), id, hash, {
    connectionRetries: 1, autoReconnect: false, deviceModel: 'Tele2Drive', appVersion: '0.17.0', systemVersion: 'Windows',
    ...(gramProxy ? { proxy: gramProxy } : {}),
  });
  c.setLogLevel('error');
  try {
    await c.connect();
    // auth.exportLoginToken is the one cheap call that really checks the pair: it is what the QR
    // login uses, needs no phone number, and Telegram answers API_ID_INVALID for a wrong key.
    // (help.getConfig and users.getFullUser accept any api_id, so they are useless for this.)
    await c.invoke(new Api.auth.ExportLoginToken({ apiId: id, apiHash: hash, exceptIds: [] }));
    return true;
  } catch (e) {
    const m = String((e && (e.errorMessage || e.message)) || e);
    if (/API_ID/i.test(m)) throw new Error('Telegram refused this app key (API_ID_INVALID). Check api_id and api_hash at my.telegram.org.');
    if (/FLOOD/i.test(m)) throw new Error('Telegram asked to wait a bit. Try again in a few minutes.');
    throw new Error(`Could not reach Telegram${gramProxy ? ' through this connection route' : ''} to check the key: ${m}`);
  } finally {
    try { await c.disconnect(); } catch (e) { /* nothing to do */ }
  }
}

module.exports = { regiaoIconesPE, infoMidia, TelegramStorage, validarChave, CHANNEL_TITLE, INDEX_FILE_NAME };
