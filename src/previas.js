'use strict';
// Cache de carregamento ("prévias"): guarda em disco só o 1º trecho (1 MB) de cada arquivo e, em vídeos,
// o último (onde fica o índice do MP4). É o que o Windows lê para miniaturas, ícones, duração e
// propriedades — então abrir uma pasta fica rápido sem baixar os arquivos inteiros.
// Fica em dados\previas, sobrevive a reinícios e se limita sozinho (apaga os mais antigos).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const LIMITE_PADRAO = 1024 * 1024 * 1024; // 1 GB

class Previas {
  constructor(dir, limite, maxAgeDays = 0) {
    this.dir = dir;
    this.limite = limite || LIMITE_PADRAO;
    this.maxAgeDays = Math.max(0, Number(maxAgeDays) || 0);
    this.total = 0;
    this.itens = new Map(); // nome -> {tam, uso, sha256?}
    this._reads = new Map();
    this._writes = new Map();
    this.stats = { hits: 0, misses: 0, corrupt: 0, readErrors: 0, writes: 0, evictions: 0, evictedBytes: 0, expired: 0, expiredBytes: 0 };
    this.pronto = this._carregar();
    this._ageTimer = setInterval(() => { if (this.maxAgeDays > 0) this._removeExpired().catch(() => {}); }, 6 * 3600 * 1000);
    if (this._ageTimer.unref) this._ageTimer.unref();
  }

  async _carregar() {
    try {
      await fsp.mkdir(this.dir, { recursive: true });
      const names = await fsp.readdir(this.dir);
      const nameSet = new Set(names);
      for (const nome of names) {
        if (nome.endsWith('.sha256') && !nameSet.has(nome.slice(0, -7))) await fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {});
      }
      for (const nome of names) {
        if (nome.endsWith('.sha256')) continue;
        if (!nome.endsWith('.bin')) { fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {}); continue; }
        try {
          const arquivo = path.join(this.dir, nome);
          const st = await fsp.stat(arquivo);
          if (this.maxAgeDays > 0 && Date.now() - st.mtimeMs > this.maxAgeDays * 86400000) {
            this.stats.expired++; this.stats.expiredBytes += st.size;
            await Promise.all([
              fsp.rm(arquivo, { force: true }),
              fsp.rm(path.join(this.dir, nome + '.sha256'), { force: true }),
            ]);
            continue;
          }
          const digest = await fsp.readFile(path.join(this.dir, nome + '.sha256'), 'utf8').catch(() => '');
          this.itens.set(nome, { tam: st.size, uso: st.mtimeMs, touchedAt: st.mtimeMs, sha256: /^[a-f0-9]{64}$/i.test(digest.trim()) ? digest.trim().toLowerCase() : null });
          this.total += st.size;
        } catch {}
      }
      if (this.total > this.limite) await this._enxugar();
    } catch {}
  }

  _nome(chave, offset) { return crypto.createHash('sha1').update(chave + '@' + offset).digest('hex') + '.bin'; }

  async ler(chave, offset, expectedLength = null) {
    await this.pronto;
    const nome = this._nome(chave, offset);
    const it = this.itens.get(nome);
    if (!it) { this.stats.misses++; return null; }
    if (Number.isInteger(expectedLength) && expectedLength >= 0 && it.tam !== expectedLength) {
      this.stats.corrupt++;
      await this._invalidar(nome, it);
      return null;
    }
    this.stats.hits++;
    let pending = this._reads.get(nome);
    if (!pending) {
      pending = (async () => {
        const buf = await fsp.readFile(path.join(this.dir, nome));
        const digest = crypto.createHash('sha256').update(buf).digest('hex');
        if (buf.length !== it.tam || (Number.isInteger(expectedLength) && expectedLength >= 0 && buf.length !== expectedLength) || (it.sha256 && digest !== it.sha256)) {
          this.stats.corrupt++;
          await this._invalidar(nome, it);
          return null;
        }
        if (!it.sha256) {
          it.sha256 = digest; // legacy cache files gain integrity checking on their first valid read
          const tmpMeta = path.join(this.dir, `${nome}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
          await fsp.writeFile(tmpMeta, digest).then(() => fsp.rename(tmpMeta, path.join(this.dir, nome + '.sha256'))).catch(() => fsp.rm(tmpMeta, { force: true }).catch(() => {}));
        }
        const now = Date.now();
        it.uso = now;
        if (now - (it.touchedAt || 0) > 60 * 1000) {
          it.touchedAt = now;
          fsp.utimes(path.join(this.dir, nome), new Date(now), new Date(now)).catch(() => {});
        }
        return buf;
      })().catch(async () => { this.stats.readErrors++; await this._invalidar(nome, it); return null; })
        .finally(() => {
          if (this._reads.get(nome) === pending) this._reads.delete(nome);
          if (this.total > this.limite) this._enxugar().catch(() => {});
        });
      this._reads.set(nome, pending);
    }
    return pending;
  }

  async _invalidar(nome, item) {
    if (this.itens.get(nome) === item) {
      this.itens.delete(nome);
      this.total = Math.max(0, this.total - item.tam);
    }
    await Promise.all([
      fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {}),
      fsp.rm(path.join(this.dir, nome + '.sha256'), { force: true }).catch(() => {}),
    ]);
  }

  async gravar(chave, offset, buf) {
    await this.pronto;
    const nome = this._nome(chave, offset);
    if (this.itens.has(nome)) return;
    if (this._writes.has(nome)) return this._writes.get(nome);
    const pending = (async () => {
      const suffix = `${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
      const tmp = path.join(this.dir, `${nome}.${suffix}`);
      const tmpMeta = path.join(this.dir, `${nome}.sha256.${suffix}`);
      const target = path.join(this.dir, nome), targetMeta = path.join(this.dir, nome + '.sha256');
      const digest = crypto.createHash('sha256').update(buf).digest('hex');
      try {
        await fsp.writeFile(tmp, buf);
        await fsp.writeFile(tmpMeta, digest);
        await fsp.rename(tmp, target);
        await fsp.rename(tmpMeta, targetMeta);
        this.itens.set(nome, { tam: buf.length, uso: Date.now(), touchedAt: Date.now(), sha256: digest });
        this.total += buf.length;
        this.stats.writes++;
        if (this.total > this.limite) await this._enxugar();
      } catch {
        await Promise.all([fsp.rm(tmp, { force: true }), fsp.rm(tmpMeta, { force: true })]);
        if (!this.itens.has(nome)) await Promise.all([fsp.rm(target, { force: true }), fsp.rm(targetMeta, { force: true })]);
      }
    })().finally(() => { if (this._writes.get(nome) === pending) this._writes.delete(nome); });
    this._writes.set(nome, pending);
    return pending;
  }

  async _enxugar() {
    const ordem = [...this.itens.entries()].sort((a, b) => a[1].uso - b[1].uso);
    for (const [nome, it] of ordem) {
      if (this.total <= this.limite * 0.85) break;
      if (this._reads.has(nome)) continue; // an active reader pins the cache entry until its read completes
      try { await fsp.rm(path.join(this.dir, nome), { force: true }); } catch { continue; }
      await fsp.rm(path.join(this.dir, nome + '.sha256'), { force: true }).catch(() => {});
      if (this.itens.get(nome) === it) {
        this.itens.delete(nome);
        this.total = Math.max(0, this.total - it.tam);
        this.stats.evictions++; this.stats.evictedBytes += it.tam;
      }
    }
  }

  async setMaxAgeDays(days) {
    await this.pronto;
    this.maxAgeDays = Math.max(0, Number(days) || 0);
    return this._removeExpired();
  }

  async _removeExpired() {
    if (!this.maxAgeDays) return;
    const before = Date.now() - this.maxAgeDays * 86400000;
    for (const [nome, it] of [...this.itens]) {
      if (it.uso < before && !this._reads.has(nome)) {
        try { await fsp.rm(path.join(this.dir, nome), { force: true }); } catch { continue; }
        await fsp.rm(path.join(this.dir, nome + '.sha256'), { force: true }).catch(() => {});
        if (this.itens.get(nome) === it) {
          this.itens.delete(nome);
          this.total = Math.max(0, this.total - it.tam);
          this.stats.expired++; this.stats.expiredBytes += it.tam;
        }
      }
    }
  }

  async limpar() {
    await this.pronto;
    await Promise.all([...this._reads.values(), ...this._writes.values()]);
    for (const nome of this.itens.keys()) {
      await Promise.all([
        fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {}),
        fsp.rm(path.join(this.dir, nome + '.sha256'), { force: true }).catch(() => {}),
      ]);
    }
    this.itens.clear(); this.total = 0;
  }

  close() { clearInterval(this._ageTimer); }

  info() { return { arquivos: this.itens.size, bytes: this.total, limite: this.limite, ...this.stats }; }
}

module.exports = { Previas };
