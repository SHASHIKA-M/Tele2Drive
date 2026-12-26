'use strict';
// Folder backup: keep a local folder mirrored into a folder of the drive.
//
// The unit of work is a *snapshot*: walk the folder, compare what is there with the manifest of the
// last successful run, and produce a plan (add / update / remove). The plan is pure data — the engine
// executes it — so the rules are testable without touching the disk or Telegram.
//
// Rules that matter (learned from how backup tools fail, not copied from any source):
//  - A file is compared by size + mtime first and by SHA-256 when the size matches but mtime moved;
//    a file that did not change is never re-read.
//  - Deletions are never applied silently: the plan lists them and the caller decides (default is to
//    leave the drive untouched, the UI offers "also delete removed files").
//  - Junk is ignored: temporary and lock files, OS metadata, our own cache folder, files inside
//    .git/node_modules, and anything larger than the configured limit.
//  - The manifest stores only relative paths, size, mtime and hash — never content.
const path = require('path');

const IGNORAR_PASTAS = new Set(['.git', '.svn', '.hg', 'node_modules', 'System Volume Information', '$RECYCLE.BIN', '.cache', '__pycache__', 'Tele2Drive-cache']);
const IGNORAR_NOMES = /^(thumbs\.db|desktop\.ini|\.ds_store|ehthumbs\.db|iconcache\.db)$/i;
const IGNORAR_SUFIXOS = /(~|\.tmp|\.temp|\.crdownload|\.partial|\.part|\.download|\.swp|\.lock)$/i;

const MB = 1024 * 1024;

/** Relative, forward-slash path of a file below 'raiz' (empty string when it is the root itself). */
function relativo(raiz, absoluto) {
  const r = path.relative(path.resolve(raiz), path.resolve(absoluto));
  if (!r || r === '.') return '';
  return r.split(path.sep).join('/');
}

function ignorar(rel, { tamanho = 0, limitePorArquivo = 2 * 1024 * MB } = {}) {
  if (!rel) return false;
  const partes = rel.split('/');
  if (partes.some((p) => IGNORAR_PASTAS.has(p))) return true;
  const nome = partes[partes.length - 1];
  if (IGNORAR_NOMES.test(nome) || IGNORAR_SUFIXOS.test(nome)) return true;
  if (nome.startsWith('~$')) return true;
  if (Number(tamanho) > limitePorArquivo) return true;
  return false;
}

/** Walks a folder and returns [{ rel, size, mtime }] ready for comparison. */
async function lerPasta(raiz, { fs = require('fs/promises'), limitePorArquivo = 2 * 1024 * MB, seguirLinks = false, maxArquivos = 500000 } = {}) {
  const out = [];
  const pilha = [''];
  while (pilha.length) {
    const dir = pilha.pop();
    const absoluto = dir ? path.join(raiz, dir) : raiz;
    let entradas;
    try { entradas = await fs.readdir(absoluto, { withFileTypes: true }); } catch { continue; }
    for (const e of entradas) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (IGNORAR_PASTAS.has(e.name)) continue;
        pilha.push(rel);
        continue;
      }
      if (!e.isFile() && !(seguirLinks && e.isSymbolicLink())) continue;
      let st;
      try { st = await fs.stat(path.join(raiz, rel)); } catch { continue; }
      if (!st.isFile()) continue;
      if (ignorar(rel, { tamanho: st.size, limitePorArquivo })) continue;
      out.push({ rel, size: st.size, mtime: Math.floor(st.mtimeMs) });
      if (out.length >= maxArquivos) return out;
    }
  }
  out.sort((a, b) => a.rel.localeCompare(b.rel));
  return out;
}

/**
 * Compares a folder listing with the manifest of the previous snapshot.
 * Returns { inserir, atualizar, apagar, iguais } where every item is { rel, size, mtime, destino }.
 */
function plano(manifesto, arquivos, { destinoRaiz = '' } = {}) {
  const m = manifesto && manifesto.arquivos ? manifesto.arquivos : {};
  const vistos = new Set();
  const inserir = [], atualizar = [], iguais = [];
  const destino = (rel) => `${destinoRaiz}/${rel}`.replace(/\/+/g, '/');
  for (const a of arquivos || []) {
    const antigo = m[a.rel];
    vistos.add(a.rel);
    const item = { rel: a.rel, size: a.size, mtime: a.mtime, destino: destino(a.rel) };
    if (!antigo) { inserir.push(item); continue; }
    if (Number(antigo.size) === Number(a.size) && Number(antigo.mtime) === Number(a.mtime)) { iguais.push(item); continue; }
    if (Number(antigo.size) === Number(a.size) && antigo.sha256 && a.sha256 && antigo.sha256 === a.sha256) { iguais.push(item); continue; }
    atualizar.push(item);
  }
  const apagar = Object.keys(m).filter((rel) => !vistos.has(rel)).map((rel) => ({ rel, ...m[rel], destino: destino(rel) }));
  return { inserir, atualizar, apagar, iguais };
}

/** Files that exist in the drive but not in the folder any more (restore preview). */
function planoRestauro(manifesto, nodes, { destinoRaiz = '' } = {}) {
  const prefixo = `${destinoRaiz}/`.replace(/\/+/g, '/');
  const noDrive = new Map();
  for (const n of nodes || []) {
    if (n.type !== 'file') continue;
    if (!n.path.startsWith(prefixo)) continue;
    noDrive.set(n.path.slice(prefixo.length), { size: n.size, mtime: n.mtime });
  }
  const faltando = [], diferentes = [];
  for (const [rel, info] of noDrive) {
    if (!manifesto || !manifesto.arquivos || !manifesto.arquivos[rel]) faltando.push({ rel, ...info });
    else if (Number(manifesto.arquivos[rel].size) !== Number(info.size)) diferentes.push({ rel, ...info });
  }
  return { faltando, diferentes };
}

function novoManifesto({ raiz, destinoRaiz, arquivos, anterior, agora = Date.now, hashes = {} }) {
  const mapa = {};
  for (const a of arquivos || []) {
    const antigo = anterior && anterior.arquivos ? anterior.arquivos[a.rel] : null;
    const mesmo = antigo && Number(antigo.size) === Number(a.size) && Number(antigo.mtime) === Number(a.mtime);
    mapa[a.rel] = {
      size: a.size, mtime: a.mtime,
      sha256: (mesmo && antigo.sha256) || hashes[a.rel] || (antigo && antigo.sha256 && a.sha256) || null,
    };
  }
  return { raiz, destinoRaiz, atualizadoEm: typeof agora === 'function' ? agora() : (Number(agora) || Date.now()), arquivos: mapa };
}

function resumo(p) {
  const bytes = (lista) => lista.reduce((a, x) => a + (Number(x.size) || 0), 0);
  return {
    novos: p.inserir.length, alterados: p.atualizar.length, removidos: p.apagar.length, iguais: p.iguais.length,
    bytesNovos: bytes(p.inserir) + bytes(p.atualizar),
  };
}

module.exports = { relativo, ignorar, lerPasta, plano, planoRestauro, novoManifesto, resumo, IGNORAR_PASTAS };
