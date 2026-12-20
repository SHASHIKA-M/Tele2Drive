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
    this.itens = new Map(); // nome -> {tam, uso}
    this.pronto = this._carregar();
    this._ageTimer = setInterval(() => { if (this.maxAgeDays > 0) this._removeExpired().catch(() => {}); }, 6 * 3600 * 1000);
    if (this._ageTimer.unref) this._ageTimer.unref();
  }

  async _carregar() {
    try {
      await fsp.mkdir(this.dir, { recursive: true });
      for (const nome of await fsp.readdir(this.dir)) {
        if (!nome.endsWith('.bin')) { fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {}); continue; }
        try {
          const arquivo = path.join(this.dir, nome);
          const st = await fsp.stat(arquivo);
          if (this.maxAgeDays > 0 && Date.now() - st.mtimeMs > this.maxAgeDays * 86400000) {
            await fsp.rm(arquivo, { force: true });
            continue;
          }
          this.itens.set(nome, { tam: st.size, uso: st.mtimeMs });
          this.total += st.size;
        } catch {}
      }
    } catch {}
  }

  _nome(chave, offset) { return crypto.createHash('sha1').update(chave + '@' + offset).digest('hex') + '.bin'; }

  async ler(chave, offset) {
    await this.pronto;
    const nome = this._nome(chave, offset);
    const it = this.itens.get(nome);
    if (!it) return null;
    try {
      const buf = await fsp.readFile(path.join(this.dir, nome));
      it.uso = Date.now();
      return buf;
    } catch { this.itens.delete(nome); this.total -= it.tam; return null; }
  }

  async gravar(chave, offset, buf) {
    await this.pronto;
    const nome = this._nome(chave, offset);
    if (this.itens.has(nome)) return;
    const tmp = path.join(this.dir, nome + '.tmp');
    try {
      await fsp.writeFile(tmp, buf);
      await fsp.rename(tmp, path.join(this.dir, nome));
      this.itens.set(nome, { tam: buf.length, uso: Date.now() });
      this.total += buf.length;
      if (this.total > this.limite) await this._enxugar();
    } catch { fsp.rm(tmp, { force: true }).catch(() => {}); }
  }

  async _enxugar() {
    const ordem = [...this.itens.entries()].sort((a, b) => a[1].uso - b[1].uso);
    for (const [nome, it] of ordem) {
      if (this.total <= this.limite * 0.85) break;
      this.itens.delete(nome);
      this.total -= it.tam;
      await fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {});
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
      if (it.uso < before) {
        this.itens.delete(nome);
        this.total -= it.tam;
        await fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {});
      }
    }
  }

  async limpar() {
    await this.pronto;
    for (const nome of this.itens.keys()) await fsp.rm(path.join(this.dir, nome), { force: true }).catch(() => {});
    this.itens.clear(); this.total = 0;
  }

  close() { clearInterval(this._ageTimer); }

  info() { return { arquivos: this.itens.size, bytes: this.total, limite: this.limite }; }
}

module.exports = { Previas };
