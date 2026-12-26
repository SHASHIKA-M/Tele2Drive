'use strict';
// Upload checkpoints (Drive upgrade, phase 4).
//
// A large local file is uploaded to Telegram in numbered parts. Telegram keeps the parts it already
// accepted for a file id, so an interrupted transfer (app quit, network drop, sleep) can continue with
// the remaining parts instead of starting over — provided we remember three things: the file id, how
// many parts were accepted, and which source file/hash they belong to.
//
// This store keeps exactly that, one small JSON file per account. It never holds file content, and an
// entry is only ever resumed when the source still has the same size and SHA-256; anything else is
// dropped rather than risking a file stitched from two different contents.
const fs = require('fs');
const path = require('path');

const MAX_ENTRADAS = 200;
const VALIDADE_MS = 7 * 24 * 60 * 60 * 1000;

class Checkpoints {
  constructor(file, { now = Date.now, limite = MAX_ENTRADAS, validade = VALIDADE_MS } = {}) {
    this.file = file;
    this.now = now;
    this.limite = limite;
    this.validade = validade;
    this.entradas = {};
    this.erro = null;
    this._carregar();
  }

  _carregar() {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.entradas = d && typeof d.entradas === 'object' && d.entradas ? d.entradas : {};
    } catch { this.entradas = {}; }
    const antes = Object.keys(this.entradas).length;
    this._podar(false);
    if (Object.keys(this.entradas).length !== antes) this._gravar();
  }

  _gravar() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, updatedAt: this.now(), entradas: this.entradas }));
      fs.renameSync(tmp, this.file);
      this.erro = null;
      return true;
    } catch (e) {
      this.erro = e.message;
      return false;
    }
  }

  _podar(gravar = true) {
    const agora = this.now();
    for (const [k, v] of Object.entries(this.entradas)) {
      if (!v || !v.fileId || agora - (v.updatedAt || 0) > this.validade) delete this.entradas[k];
    }
    const chaves = Object.keys(this.entradas);
    if (chaves.length > this.limite) {
      chaves.sort((a, b) => (this.entradas[a].updatedAt || 0) - (this.entradas[b].updatedAt || 0));
      for (const k of chaves.slice(0, chaves.length - this.limite)) delete this.entradas[k];
    }
    if (gravar) this._gravar();
    return this;
  }

  /** Registers (or refreshes) the checkpoint of an upload. */
  iniciar({ destino, origem, tamanho, sha256, fileId, partes = 0 }) {
    if (!destino || !fileId) throw new Error('A checkpoint needs a destination and a file id.');
    this.entradas[destino] = {
      destino, origem: origem || null, tamanho: Number(tamanho) || 0, sha256: sha256 || null,
      fileId: String(fileId), partes: Math.max(0, Math.floor(Number(partes) || 0)),
      iniciadoEm: (this.entradas[destino] && this.entradas[destino].iniciadoEm) || this.now(), updatedAt: this.now(),
    };
    this._podar();
    return this.entradas[destino];
  }

  atualizar(destino, partes) {
    const e = this.entradas[destino];
    if (!e) return null;
    e.partes = Math.max(e.partes || 0, Math.floor(Number(partes) || 0));
    e.updatedAt = this.now();
    this._gravar();
    return e;
  }

  /** Usable checkpoint for this destination, or null (wrong content, expired, never started). */
  buscar(destino, { tamanho, sha256 } = {}) {
    const e = this.entradas[destino];
    if (!e) return null;
    if (!e.fileId || (e.partes || 0) <= 0) return null;
    if (Number.isFinite(tamanho) && Number(tamanho) !== Number(e.tamanho)) return null;
    if (sha256 && e.sha256 && String(sha256).toLowerCase() !== String(e.sha256).toLowerCase()) return null;
    return { ...e };
  }

  concluir(destino) {
    if (!this.entradas[destino]) return false;
    delete this.entradas[destino];
    this._gravar();
    return true;
  }

  esquecer(destino) { return this.concluir(destino); }

  listar() {
    return Object.values(this.entradas).map((e) => ({ ...e })).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  resumo() {
    const lista = this.listar();
    return { pendentes: lista.length, bytes: lista.reduce((a, e) => a + (Number(e.tamanho) || 0), 0), erro: this.erro };
  }
}

/** How many parts of a file of 'tamanho' bytes are already on Telegram when 'partes' were accepted. */
function bytesJaEnviados(partes, parteBytes) {
  return Math.max(0, Math.floor(Number(partes) || 0)) * Math.max(1, Number(parteBytes) || 1);
}

module.exports = { Checkpoints, bytesJaEnviados, MAX_ENTRADAS, VALIDADE_MS };
