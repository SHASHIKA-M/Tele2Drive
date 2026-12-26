'use strict';
// Folder watcher (Drive upgrade, phase 4).
//
// Watches the backed-up folder and reports "something changed" after the dust settles: editors write a
// file in several steps, extractors create hundreds of entries and sync clients touch metadata, so a
// naive one-event-one-upload watcher would hammer Telegram. Events are therefore coalesced per folder
// with a debounce window, and junk paths are dropped before they reach the queue.
//
// The OS watcher is injectable (fs.watch in production) and optional: when the platform cannot watch
// recursively the watcher simply stays off and the scheduled backup still runs. All decision logic is
// in 'aplicarEvento' so it can be tested without a real filesystem.
const path = require('path');
const { ignorar } = require('./backup');

const ESPERA_MS = 4000;     // coalesce window after the last event
const ESPERA_MAX_MS = 30000; // never postpone a run longer than this
const LIMITE_FILA = 5000;

class Vigia {
  constructor({ espera = ESPERA_MS, esperaMax = ESPERA_MAX_MS, agora = Date.now, aoMudar = () => {}, log = () => {}, fsWatch = null } = {}) {
    this.espera = espera;
    this.esperaMax = esperaMax;
    this.agora = agora;
    this.aoMudar = aoMudar;
    this.log = log;
    this.fsWatch = fsWatch;
    this.raiz = null;
    this.ativo = false;
    this.erro = null;
    this.arquivos = new Set();
    this._timer = null;
    this._primeiro = 0;
    this._watcher = null;
  }

  /** Records one raw event. Returns true when the path is relevant and the run was (re)scheduled. */
  aplicarEvento(tipo, nome) {
    if (!this.raiz || !nome) return false;
    const absoluto = path.resolve(this.raiz, String(nome));
    const rel = path.relative(this.raiz, absoluto).split(path.sep).join('/');
    if (!rel || rel.startsWith('..')) return false;
    if (ignorar(rel)) return false;
    if (this.arquivos.size < LIMITE_FILA) this.arquivos.add(rel);
    this._agendar();
    return true;
  }

  _agendar() {
    const agora = this.agora();
    if (!this._primeiro) this._primeiro = agora;
    clearTimeout(this._timer);
    const restante = Math.max(0, Math.min(this.espera, ESPERA_MAX_MS - (agora - this._primeiro)));
    this._timer = setTimeout(() => this._disparar(), restante);
    if (this._timer.unref) this._timer.unref();
  }

  _disparar() {
    const arquivos = [...this.arquivos];
    this.arquivos.clear();
    this._primeiro = 0;
    this._timer = null;
    if (!arquivos.length) return;
    try { this.aoMudar({ arquivos, raiz: this.raiz, em: this.agora() }); } catch (e) { this.log('Watcher callback failed:', e.message); }
  }

  iniciar(raiz) {
    this.parar();
    if (!this.fsWatch) { this.erro = 'Folder watching is not available on this platform.'; return false; }
    this.raiz = path.resolve(raiz);
    try {
      this._watcher = this.fsWatch(this.raiz, { recursive: true }, (tipo, nome) => this.aplicarEvento(tipo, nome));
      if (this._watcher.on) this._watcher.on('error', (e) => { this.erro = e.message; this.log('Folder watcher stopped:', e.message); this.parar(); });
      this.ativo = true;
      this.erro = null;
      this.log(`Watching ${this.raiz} for changes.`);
      return true;
    } catch (e) {
      this.erro = e.message;
      this.ativo = false;
      this.log('Could not watch the folder:', e.message);
      return false;
    }
  }

  parar() {
    clearTimeout(this._timer);
    this._timer = null;
    this._primeiro = 0;
    this.arquivos.clear();
    if (this._watcher) { try { this._watcher.close(); } catch {} this._watcher = null; }
    this.ativo = false;
  }

  info() {
    return { ativo: this.ativo, raiz: this.raiz, pendentes: this.arquivos.size, erro: this.erro, esperaMs: this.espera };
  }
}

module.exports = { Vigia, ESPERA_MS, ESPERA_MAX_MS };
