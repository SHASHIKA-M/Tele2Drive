'use strict';
// File version history (Drive upgrade, phase 3).
//
// When a file is overwritten through the drive, the Telegram messages that held the previous content
// stay alive for a while instead of being deleted as orphans: the index keeps a small stack of
// previous versions per path, and the user can look at them and roll back.
//
// Design notes (implemented independently from a behavioural description; no reference source used):
//  - Only references are stored (message ids + sizes + checksum), never bytes. Telegram keeps holding
//    the old content, so a version costs no extra upload.
//  - A version is "live" as long as its part tags are listed in IndexStore.usedTags(); that is what
//    stops the orphan cleaner from deleting a version nobody looks at yet.
//  - Retention is bounded twice: a number of versions per file and a total byte budget for the whole
//    account, so an overwritten 4 GB video cannot pin the channel forever.
const { keyOf } = require('./index-store');

const MAX_POR_ARQUIVO = 5;
const ORCAMENTO_BYTES = 8 * 1024 * 1024 * 1024; // 8 GB of old versions across the whole account
const MAX_PATHS = 5000;                          // never let the metadata grow without a bound

function mapa(index) {
  if (!index.meta.versoes || typeof index.meta.versoes !== 'object') index.meta.versoes = {};
  return index.meta.versoes;
}

const bytesDaVersao = (v) => (v && Number.isFinite(v.size) ? v.size : (v && Array.isArray(v.parts) ? v.parts.reduce((a, x) => a + (Number(x.size) || 0), 0) : 0));

function _podar(index, max, orcamento) {
  const m = mapa(index);
  const chaves = Object.keys(m);
  for (const k of chaves) {
    const lista = m[k];
    if (!Array.isArray(lista) || !lista.length) { delete m[k]; continue; }
    if (lista.length > max) m[k] = lista.slice(0, max);
  }
  const restantes = Object.keys(m);
  if (restantes.length > MAX_PATHS) {
    const ordem = restantes.map((k) => ({ k, at: Math.max(...(m[k] || []).map((v) => v.at || 0)) })).sort((a, b) => b.at - a.at);
    for (const { k } of ordem.slice(MAX_PATHS)) delete m[k];
  }
  let total = 0;
  for (const k of Object.keys(m)) for (const v of m[k]) total += bytesDaVersao(v);
  if (total <= orcamento) return { removidas: 0 };
  // Drop the oldest versions first, across all files.
  const todas = [];
  for (const k of Object.keys(m)) m[k].forEach((v, i) => todas.push({ k, i, at: v.at || 0, bytes: bytesDaVersao(v) }));
  todas.sort((a, b) => a.at - b.at);
  let removidas = 0;
  for (const item of todas) {
    if (total <= orcamento) break;
    const lista = m[item.k];
    if (!lista || !lista.length) continue;
    const alvo = lista.find((v) => (v.at || 0) === item.at);
    if (!alvo) continue;
    m[item.k] = lista.filter((v) => v !== alvo);
    if (!m[item.k].length) delete m[item.k];
    total -= item.bytes;
    removidas++;
  }
  return { removidas };
}

/**
 * Saves the current content of 'node' as a version of 'path'.
 * Returns the version that was stored, or null when nothing was stored (no parts, duplicates, off).
 */
function guardar(index, path, node, { max = MAX_POR_ARQUIVO, orcamento = ORCAMENTO_BYTES, now = Date.now } = {}) {
  if (Number(max) <= 0) return null;
  if (!node || node.type !== 'file' || !Array.isArray(node.parts) || !node.parts.length) return null;
  const m = mapa(index);
  const k = keyOf(path);
  const lista = Array.isArray(m[k]) ? m[k] : [];
  const topo = lista[0];
  if (topo && node.sha256 && topo.sha256 === node.sha256) return null; // same bytes: nothing to keep
  const versao = {
    at: now(),
    size: Number(node.size) || node.parts.reduce((a, x) => a + (Number(x.size) || 0), 0),
    sha256: node.sha256 || null,
    mtime: node.mtime || null,
    parts: node.parts.map((x) => ({ ...x })),
  };
  m[k] = [versao, ...lista].slice(0, Number(max));
  _podar(index, Number(max), orcamento);
  index.changed();
  return versao;
}

/** Versions of a path, newest first. */
function listar(index, path) {
  const lista = mapa(index)[keyOf(path)];
  if (!Array.isArray(lista)) return [];
  return lista.map((v) => ({ at: v.at, size: bytesDaVersao(v), sha256: v.sha256 || null, mtime: v.mtime || null, parts: (v.parts || []).length }))
    .sort((a, b) => b.at - a.at);
}

function _achar(index, path, at) {
  const lista = mapa(index)[keyOf(path)] || [];
  return lista.find((v) => v.at === at) || null;
}

/**
 * Restores one version. The content that is current right now becomes a version itself, so a restore
 * can be undone. Returns { restored, parts } — 'parts' are the ones that stopped being used.
 */
function restaurar(index, path, at, { max = MAX_POR_ARQUIVO, now = Date.now } = {}) {
  const v = _achar(index, path, at);
  if (!v) throw Object.assign(new Error('That version is no longer available.'), { code: 'ENOENT' });
  const atual = index.get(path);
  if (!atual || atual.type !== 'file') throw Object.assign(new Error('The file is not in the drive any more.'), { code: 'ENOENT' });
  const removidasAoRestaurar = index.putFile(path, { size: v.size, parts: v.parts.map((x) => ({ ...x })), sha256: v.sha256 || undefined, mtime: now() });
  // keep the just-replaced content as a version (unless it is byte-identical to what we restored)
  const m = mapa(index);
  const k = keyOf(path);
  m[k] = (m[k] || []).filter((x) => x.at !== at);
  if (!(atual.sha256 && v.sha256 && atual.sha256 === v.sha256)) {
    m[k] = [{ at: now(), size: Number(atual.size) || 0, sha256: atual.sha256 || null, mtime: atual.mtime || null, parts: atual.parts.map((x) => ({ ...x })) }, ...m[k]].slice(0, Number(max) || MAX_POR_ARQUIVO);
  }
  if (!m[k].length) delete m[k];
  _podar(index, Number(max) || MAX_POR_ARQUIVO, ORCAMENTO_BYTES);
  index.changed();
  return { restored: true, parts: removidasAoRestaurar };
}

/** Forgets one version; the returned parts may be deleted from Telegram. */
function apagar(index, path, at) {
  const k = keyOf(path);
  const m = mapa(index);
  const lista = m[k] || [];
  const alvo = lista.find((v) => v.at === at);
  if (!alvo) return [];
  m[k] = lista.filter((v) => v !== alvo);
  if (!m[k].length) delete m[k];
  index.changed();
  return (alvo.parts || []).map((x) => ({ ...x }));
}

/** Every stored version, flattened: used by the orphan cleaner and by diagnostics. */
function todasAsPartes(index) {
  const out = [];
  for (const lista of Object.values(mapa(index))) for (const v of lista) for (const p of v.parts || []) out.push(p);
  return out;
}

function resumo(index) {
  const m = mapa(index);
  let caminhos = 0, versoes = 0, bytes = 0, maisAntiga = null;
  for (const lista of Object.values(m)) {
    if (!Array.isArray(lista) || !lista.length) continue;
    caminhos++;
    versoes += lista.length;
    for (const v of lista) {
      bytes += bytesDaVersao(v);
      if (!maisAntiga || (v.at || 0) < maisAntiga) maisAntiga = v.at || 0;
    }
  }
  return { caminhos, versoes, bytes, maisAntiga };
}

module.exports = { guardar, listar, restaurar, apagar, todasAsPartes, resumo, bytesDaVersao, MAX_POR_ARQUIVO, ORCAMENTO_BYTES };
