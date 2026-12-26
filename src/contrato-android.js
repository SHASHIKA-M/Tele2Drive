'use strict';
// Android contract (phase 7).
//
// Tele2Drive has no Android client today. This module is the machine-readable half of
// docs/ANDROID-API.md: it states what another client must be able to read and write so that a phone
// can use the same account, the same channels and the same index without a conversion step, and it
// validates a snapshot against those rules. Keeping it in code means the document cannot drift from
// the storage format the desktop actually writes — test/test-contrato-android.js fails if it does.
//
// Implemented independently from a behavioural description; no reference (GPL) source was used.
const { keyOf, norm } = require('./index-store');
const dedupe = require('./dedupe');
const cifra = require('./cifra');

const VERSAO_CONTRATO = 1;
const APP_ID = 'xerife-teledisco';       // what IndexStore.toJSON writes today
const VERSAO_INDICE = 1;
const ARQUIVO_INDICE = 'teledisco-indice.json';
const SUFIXO_CONFLITO = / \(sync conflict [0-9a-f]{8}( \d+)?\)(\.[^/]*)?$/;
const TAMANHO_PEDACO = 512 * 1024;        // Telegram upload part (see telegram.js UP_PARTE)
const LIMITE_ARQUIVO_TELEGRAM = 2 * 1024 * 1024 * 1024; // 2 GB per message
const META_CHAVES = ['pastas', 'sync', 'syncConflicts', 'tombstones', 'versoes', 'recycleBin', 'cifra', 'backup'];

/** The contract itself: everything a second client has to honour. */
function descrever() {
  return {
    contrato: VERSAO_CONTRATO,
    app: APP_ID,
    versaoIndice: VERSAO_INDICE,
    documento: 'docs/ANDROID-API.md',
    transporte: {
      telegram: {
        biblioteca: 'GramJS (MTProto) — an Android client may use TDLib instead as long as the message layout below is respected',
        // Parts are ordinary Telegram messages in the account's own channel; the index names them.
        mensagemPorParte: true,
        pedacoMaximoBytes: TAMANHO_PEDACO,
        arquivoMaximoBytes: LIMITE_ARQUIVO_TELEGRAM,
        legendaArquivoNormal: '📁 <caminho> (part N/M)',
        legendaArquivoCifrado: '🔒 Tele2Drive (encrypted file)',
      },
      webdav: {
        papel: 'desktop serves the mounted drive; a phone on the same network may use it read/write with the per-session token',
        autenticacao: 'Authorization: Bearer <token>',
        escopo: '127.0.0.1 only on the desktop; exposing it on a LAN needs a deliberate change and TLS',
        range: true,
      },
    },
    indice: {
      arquivo: ARQUIVO_INDICE,
      forma: { app: APP_ID, version: VERSAO_INDICE, rev: 'number (monotonic per device)', savedAt: 'epoch ms', nodes: 'array of node', meta: 'object' },
      mensagem: 'the newest message in the account channel whose file name is ' + ARQUIVO_INDICE + '; it is pinned and its caption is "💾 index rev <rev>"',
      publicacao: 'upload a new snapshot and pin it; never edit an old one',
      node: {
        dir: { path: 'absolute /a/b', type: 'dir', mtime: 'epoch ms' },
        file: { path: 'absolute /a/b.txt', type: 'file', size: 'bytes', mtime: 'epoch ms', ctime: 'epoch ms (optional)', sha256: 'hex (optional but required for dedupe/strong ETag)', parts: 'array of part' },
      },
      part: { msgId: 'Telegram message id', size: 'bytes', chat: '{type,id?} when the part lives outside the account channel', cx: 'present when the part is encrypted', mac: 'HMAC-SHA256 of that part (base64url), present when encrypted' },
      metaChaves: META_CHAVES,
      metaNotas: {
        pastas: 'folder ↔ private channel map; a folder created on the drive becomes a channel and vice-versa',
        sync: 'import sources, schedule and last pull per device',
        syncConflicts: '{original, copy, detectedAt} — see conflicts below',
        tombstones: 'deletions that must not come back when an older snapshot arrives',
        versoes: 'bounded version history, each version only references messages',
        recycleBin: 'deleted entries with their original path and removal time',
        cifra: 'wrapped master key (AES-256-GCM, scrypt), key id and creation time; never the raw key',
        backup: 'last folder-backup manifest (size/mtime/sha256 per path)',
      },
    },
    dedupe: {
      regra: 'a file may point at the parts of another file when size, sha256 and part layout match',
      minimoBytes: dedupe.DEDUPE_MIN,
      hash: 'sha256 hex, lower case, 64 characters',
      layout: 'size:chat per part, joined with "|" (see dedupe.layout)',
      obrigacao: 'never delete a message that another node still references',
    },
    cifra: {
      esquema: 'AES-256-CTR (per part, 16-byte IV) + HMAC-SHA256 over the ciphertext',
      chave: '32 random bytes; stored wrapped by the user password (scrypt + AES-256-GCM) in meta.cifra',
      idChave: 'short fingerprint displayed in Options (cifra.idChave)',
      envelope: { iv: 'base64 in the Telegram file header', tag: 'per part, in node.parts[].mac' },
      obrigacao: 'a client that cannot decrypt must say so instead of serving ciphertext as content',
      legado: 'files uploaded before 0.17.0 have no mac and must be reported as unauthenticated, not as verified',
    },
    conflitos: {
      nome: '<stem> (sync conflict <8 hex>)[ <n>]<ext>',
      meta: 'meta.syncConflicts[] = {original, copy, detectedAt}',
      acoes: ['manter-original', 'usar-copia', 'manter-ambos'],
      obrigacao: 'never overwrite one side silently; the replaced content becomes a version when versoes are on',
    },
    capacidades: {
      obrigatorias: ['read node list', 'download a part by msgId', 'upload a part of at most 512 KiB', 'read and publish the index snapshot'],
      opcionais: ['sha256 (enables dedupe and strong ETags)', 'encryption', 'versions', 'conflicts', 'backup manifests', 'previews'],
      proibidas: ['changing the meaning of an existing index key', 'writing a node without parts', 'publishing an index without rev'],
    },
    limites: {
      nomePasta: 'no "/" or NUL; 1..255 characters after normalisation',
      profundidade: 'unbounded but each level costs one index entry',
      clientesSimultaneos: 'any number; last writer publishes the highest rev and the merge keeps conflicts',
    },
  };
}

/**
 * Validates a parsed index snapshot (the JSON found in teledisco-indice.json) against the contract.
 * Returns { ok, problemas: [{caminho, motivo}] } — never throws.
 */
function validar(snapshot) {
  const problemas = [];
  const add = (caminho, motivo) => problemas.push({ caminho, motivo });
  if (!snapshot || typeof snapshot !== 'object') return { ok: false, problemas: [{ caminho: '', motivo: 'not an object' }] };
  if (snapshot.app !== APP_ID) add('app', `expected "${APP_ID}"`);
  if (Number(snapshot.version) !== VERSAO_INDICE) add('version', `expected ${VERSAO_INDICE}`);
  if (!Number.isFinite(Number(snapshot.rev)) || Number(snapshot.rev) < 0) add('rev', 'missing or not a number');
  if (snapshot.meta !== undefined && (typeof snapshot.meta !== 'object' || snapshot.meta === null)) add('meta', 'not an object');
  const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : null;
  if (!nodes) add('nodes', 'not an array');
  const vistos = new Set();
  for (const n of nodes || []) {
    const p = n && typeof n.path === 'string' ? n.path : '';
    if (!p || !p.startsWith('/')) { add('nodes[].path', 'must be an absolute path'); continue; }
    if (norm(p) !== p) add(p, 'path is not normalised');
    if (vistos.has(keyOf(p))) add(p, 'duplicate path');
    vistos.add(keyOf(p));
    if (n.type === 'dir') continue;
    if (n.type !== 'file') { add(p, 'unknown node type'); continue; }
    if (!Number.isFinite(Number(n.size)) || Number(n.size) < 0) add(p, 'size must be a byte count');
    if (n.sha256 && !dedupe.hashValido(n.sha256)) add(p, 'sha256 is not 64 hex characters');
    if (!Array.isArray(n.parts) || !n.parts.length) { add(p, 'file without parts'); continue; }
    let soma = 0;
    for (const parte of n.parts) {
      if (!parte || !Number.isFinite(Number(parte.msgId)) || Number(parte.msgId) <= 0) add(p, 'part without msgId');
      if (!Number.isFinite(Number(parte.size)) || Number(parte.size) <= 0) add(p, 'part without size');
      if (Number(parte.size) > LIMITE_ARQUIVO_TELEGRAM) add(p, 'part larger than the Telegram file limit');
      if (parte.cx && !parte.mac) add(p, 'encrypted part without MAC (legacy) is allowed but must be reported as unauthenticated');
      if (parte.mac && !/^[A-Za-z0-9_-]{43}$/.test(String(parte.mac)) && Buffer.from(String(parte.mac), 'base64url').length !== 32) add(p, 'mac is not 32 bytes of base64url');
      soma += Number(parte.size) || 0;
    }
    if (Number.isFinite(Number(n.size)) && soma !== Number(n.size)) add(p, 'part sizes do not add up to size');
  }
  if (!vistos.has('/')) add('nodes', 'missing the root folder');
  return { ok: problemas.length === 0, problemas };
}

/** Short text for the Diagnostics/Options screen. */
function resumo() {
  return {
    contrato: VERSAO_CONTRATO,
    documento: 'docs/ANDROID-API.md',
    app: APP_ID,
    versaoIndice: VERSAO_INDICE,
    arquivoIndice: ARQUIVO_INDICE,
    dedupeMinimoBytes: dedupe.DEDUPE_MIN,
    cifra: 'AES-256-CTR + HMAC-SHA256',
    pedacoMaximoBytes: TAMANHO_PEDACO,
    nota: 'No Android client ships yet. This contract is what one would have to implement; the desktop is the reference implementation.',
  };
}

module.exports = {
  VERSAO_CONTRATO, APP_ID, VERSAO_INDICE, ARQUIVO_INDICE, TAMANHO_PEDACO, LIMITE_ARQUIVO_TELEGRAM,
  SUFIXO_CONFLITO, META_CHAVES, descrever, validar, resumo, idChave: cifra.idChave,
};
