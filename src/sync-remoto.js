'use strict';
// Remote (multi-device) synchronisation helpers: when to pull, and how to settle a conflict.
//
// Two computers share one account. Each keeps a local index and uploads a copy to the channel; the
// merge itself lives in sync.js (three-way merge against a saved base). What is missing there — and
// what this module adds — is the decision *when* to look, and a way to finish a conflict without
// hand-editing folders.
//
// Implemented independently; no reference source is used.

const MB = 1024 * 1024;

/**
 * Decides what to do when a remote index snapshot is available.
 * 'localRev' / 'remotoRev' are index revision numbers, 'msgLocal' / 'msgRemoto' the ids of the last
 * index message this computer knows about and of the newest one on the channel.
 */
function decidir({ remoto, msgLocal = 0, revLocal = 0, ultimaBusca = 0, intervaloMs = 5 * 60 * 1000, agora = Date.now } = {}) {
  if (!remoto) return { acao: 'nada', motivo: 'no-remote-index' };
  const idRemoto = Number(remoto.msgId) || 0;
  if (!idRemoto) return { acao: 'nada', motivo: 'no-remote-index' };
  if (remoto.igual) return { acao: 'nada', motivo: 'up-to-date' };
  if (msgLocal && idRemoto <= msgLocal) return { acao: 'nada', motivo: 'older-than-known' };
  if (ultimaBusca && agora - ultimaBusca < intervaloMs) return { acao: 'adiar', motivo: 'too-soon', esperarMs: intervaloMs - (agora - ultimaBusca) };
  const revRemoto = Number(remoto.data && remoto.data.rev) || 0;
  return { acao: 'puxar', motivo: revRemoto > revLocal ? 'remote-newer-revision' : 'remote-new-snapshot', revRemoto };
}

/** Conflicts currently known by the index (the copies the merge kept beside the original). */
function conflitos(index) {
  const lista = index.meta.syncConflicts;
  return Array.isArray(lista) ? lista.map((c) => ({ ...c, existeCopia: !!index.get(c.copy), existeOriginal: !!index.get(c.original) })) : [];
}

/**
 * Settles one conflict.
 *  'manter-original' → the copy is deleted (its messages are released by the caller)
 *  'usar-copia'      → the copy's content replaces the original and the copy disappears; the replaced
 *                      content is kept as a version, so this is reversible
 *  'manter-ambos'    → both files stay, the conflict entry is only forgotten
 * Returns { escolha, apagadas: [nodes], restaurado }.
 */
function resolver(index, conflito, escolha, { guardarVersao = null, agora = Date.now } = {}) {
  if (!conflito || !conflito.original || !conflito.copy) throw new Error('Unknown sync conflict.');
  const original = index.get(conflito.original);
  const copia = index.get(conflito.copy);
  if (!copia) { _esquecer(index, conflito); throw Object.assign(new Error('The conflicting copy is gone.'), { code: 'ENOENT' }); }
  const removerEntrada = () => _esquecer(index, conflito);
  if (escolha === 'manter-ambos') {
    removerEntrada();
    return { escolha, apagadas: [], restaurado: false };
  }
  if (escolha === 'manter-original') {
    const apagadas = index.remove(conflito.copy);
    removerEntrada();
    return { escolha, apagadas, restaurado: false };
  }
  if (escolha === 'usar-copia') {
    if (!original || original.type !== 'file') throw new Error('The original file is gone; keep the copy instead.');
    if (guardarVersao) guardarVersao(original);
    index.putFile(original.path, { size: copia.size, parts: copia.parts.map((p) => ({ ...p })), sha256: copia.sha256, mtime: Math.max(Number(copia.mtime) || 0, agora()) });
    index.remove(conflito.copy); // the copy's messages are now used by the original
    removerEntrada();
    return { escolha, apagadas: [], restaurado: true };
  }
  throw new Error('Unknown conflict resolution.');
}

function _esquecer(index, conflito) {
  const lista = Array.isArray(index.meta.syncConflicts) ? index.meta.syncConflicts : [];
  const restante = lista.filter((c) => c && !(c.copy === conflito.copy && c.original === conflito.original));
  if (restante.length) index.meta.syncConflicts = restante;
  else delete index.meta.syncConflicts;
  index.changed();
}

function resumo(index) {
  const lista = conflitos(index);
  return { total: lista.length, comCopia: lista.filter((c) => c.existeCopia).length, semOriginal: lista.filter((c) => !c.existeOriginal).length };
}

/** Rough byte accounting for the backup/status card. */
function formatarBytes(b) {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0, n = Number(b) || 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

module.exports = { decidir, conflitos, resolver, resumo, formatarBytes, MB };
