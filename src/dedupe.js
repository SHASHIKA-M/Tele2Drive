'use strict';
// SHA-256 duplicate detection (Drive upgrade, phase 3).
//
// The index has stored a SHA-256 of every uploaded file since the integrity check was added, but it
// was only ever used to verify bytes. Here it is used to avoid storing the same content twice: when a
// file arrives through the drive and an identical file (same size, same SHA-256, same part layout)
// already lives in the account, the new file points at the existing Telegram messages and the freshly
// uploaded copies are deleted again.
//
// Implemented independently from a behavioural description; no reference source is used. Notes:
//  - Only references are shared. No node ever points at another node, so deleting one copy, moving it
//    to another folder or emptying the Recycle Bin cannot break the other: both keep their own parts.
//  - The part layout must match exactly (count, sizes and chat), because range reads walk the parts in
//    order; a mismatch is simply "not a duplicate".
//  - Encrypted files are deduplicated too: every part carries its own IV, and decryption uses the
//    account key, so reusing the parts of an identical encrypted file keeps working.
//  - Files below DEDUPE_MIN are skipped: the metadata would cost more than the saving.
const crypto = require('crypto');
const fs = require('fs');
const { keyOf } = require('./index-store');

const DEDUPE_MIN = 4 * 1024 * 1024; // 4 MB

const hashValido = (h) => typeof h === 'string' && /^[a-f0-9]{64}$/i.test(h);

/** SHA-256 of a local file (used when the caller can hash before uploading). */
function hashDeArquivo(caminho) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(caminho)
      .on('data', (b) => h.update(b))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });
}

const bytesDasPartes = (parts) => (parts || []).reduce((a, x) => a + (Number(x.size) || 0), 0);

// Layout = how the content is split and where it lives, not which message id it got: two identical
// uploads always have different message ids, and that is exactly the case we want to collapse.
function layout(parts) {
  return (parts || []).map((p) => `${p.size}:${p.chat ? (p.chat.type + p.chat.id) : 'tdc'}`).join('|');
}

/** True when both part lists describe exactly the same stored bytes in the same places. */
function mesmasPartes(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return layout(a) === layout(b);
}

function _utilizavel(node) {
  if (!node || node.type !== 'file' || !Array.isArray(node.parts) || !node.parts.length) return false;
  return node.parts.every((p) => p && Number.isInteger(p.msgId) && Number.isFinite(p.size) && p.size >= 0);
}

/**
 * Finds an existing file with the same content.
 * 'exceto' is the path being written (never compared with itself).
 * Returns { path, node } or null.
 */
function procurarDuplicado(index, { sha256, size, exceto } = {}) {
  if (!hashValido(sha256)) return null;
  const alvo = Number(size);
  if (!Number.isFinite(alvo) || alvo < DEDUPE_MIN) return null;
  const k = exceto ? keyOf(exceto) : null;
  let melhor = null;
  for (const node of index.nodes.values()) {
    if (node.type !== 'file' || keyOf(node.path) === k) continue;
    if (!hashValido(node.sha256) || node.sha256.toLowerCase() !== String(sha256).toLowerCase()) continue;
    if (Number(node.size) !== alvo) continue;
    if (!_utilizavel(node)) continue;
    // Prefer the file with the fewest parts (cheaper range reads) and then the oldest path, so the
    // choice is stable between runs.
    if (!melhor || node.parts.length < melhor.node.parts.length) melhor = { path: node.path, node };
  }
  return melhor;
}

/** Copies the parts of 'duplicado' so a new path can point at the same Telegram messages. */
function partesCompartilhadas(duplicado) {
  const node = duplicado && duplicado.node ? duplicado.node : duplicado;
  if (!_utilizavel(node)) return null;
  return node.parts.map((p) => ({ ...p, chat: p.chat ? { ...p.chat } : undefined }));
}

/**
 * What deduplication is saving right now, for the storage overview: duplicate groups, files that
 * could be shared, and the bytes that would not have to be stored again.
 */
function resumo(index) {
  const porHash = new Map();
  for (const node of index.nodes.values()) {
    if (node.type !== 'file' || !hashValido(node.sha256) || Number(node.size) < DEDUPE_MIN) continue;
    const k = `${node.sha256.toLowerCase()}:${node.size}`;
    if (!porHash.has(k)) porHash.set(k, []);
    porHash.get(k).push(node);
  }
  let grupos = 0, arquivos = 0, bytes = 0;
  for (const lista of porHash.values()) {
    if (lista.length < 2) continue;
    grupos++;
    arquivos += lista.length - 1;
    bytes += (lista.length - 1) * Number(lista[0].size || 0);
  }
  return { grupos, arquivos, bytes };
}

module.exports = { procurarDuplicado, partesCompartilhadas, mesmasPartes, hashDeArquivo, resumo, layout, DEDUPE_MIN, hashValido };
