'use strict';
// Fuzzy search over the drive index.
//
// The plain "path contains the text" filter misses the two things people actually type: a word
// from the middle of a long file name, or a name with a typo. This module scores every candidate
// on exact / prefix / substring / token matches and falls back to a trigram (Dice) similarity, so
// "documnt" still finds "final_document_v2.pdf". It also understands a few inline filters
// (`ext:pdf`, `type:folder`, `size>5mb`, `after:2024-01-01`) and the dropdown filters used by the
// Drive tab.
const DAY_MS = 24 * 60 * 60 * 1000;
const ONE_MB = 1024 * 1024;
const HUNDRED_MB = 100 * ONE_MB;

const SIZE_RANGES = ['all', 'small', 'medium', 'large'];
const DATE_RANGES = ['all', '7d', '30d', '1y'];
const KINDS = ['all', 'files', 'folders'];
const DEFAULT_LIMIT = 200;

function texto(v) { return typeof v === 'string' ? v : v == null ? '' : String(v); }
function minusculo(v) { return texto(v).toLocaleLowerCase(); }

function trigramas(valor) {
  const preenchido = `  ${valor} `;
  const set = new Set();
  for (let i = 0; i <= preenchido.length - 3; i++) set.add(preenchido.slice(i, i + 3));
  return set;
}

/** Dice coefficient over padded character trigrams (0..1), 0 when there is nothing to compare. */
function similaridade(a, b) {
  if (a.length < 3 || b.length < 3) return 0;
  const sa = trigramas(a);
  const sb = trigramas(b);
  if (!sa.size || !sb.size) return 0;
  let comum = 0;
  for (const t of sa) if (sb.has(t)) comum++;
  if (comum < 2) return 0;
  return (2 * comum) / (sa.size + sb.size);
}

function tokensDoNome(nome) {
  return nome.split(/[\s._\-()[\]]+/).filter((t) => t.length >= 2);
}

/** Score of one query token against one candidate name (0 = no usable match). */
function pontuarToken(token, nome) {
  if (!token) return 0;
  if (nome === token) return 100;
  const tokens = tokensDoNome(nome);
  if (tokens.includes(token)) return 88;
  if (nome.startsWith(token)) return 80;
  if (tokens.some((t) => t.startsWith(token))) return 70;
  if (nome.includes(token)) return 55;
  if (tokens.some((t) => t.length > token.length + 2 && t.includes(token))) return 45;
  // Typo tolerance: compare against the whole name and against each token, keep the best.
  let melhor = similaridade(token, nome);
  for (const t of tokens) {
    const s = similaridade(token, t);
    if (s > melhor) melhor = s;
  }
  if (melhor < 0.45) return 0;
  return Math.round(8 + ((melhor - 0.45) / 0.55) * 32); // 8..40, always below a substring hit
}

const TAMANHO_RE = /(\d+(?:[.,]\d+)?)\s*(b|kb|mb|gb|tb|k|m|g|t)?/i;
function bytesDe(valor) {
  const m = TAMANHO_RE.exec(texto(valor).replace(/\s+/g, ''));
  if (!m) return null;
  const n = Number(String(m[1]).replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  const unidade = (m[2] || 'b').toLowerCase();
  const fator = { b: 1, k: 1024, kb: 1024, m: ONE_MB, mb: ONE_MB, g: 1024 * ONE_MB, gb: 1024 * ONE_MB, t: 1024 * 1024 * ONE_MB, tb: 1024 * 1024 * ONE_MB }[unidade] || 1;
  return Math.round(n * fator);
}

function dataDe(valor) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto(valor).trim());
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(t) ? t : null;
}

/**
 * Splits a raw query into plain words and inline filters. Unknown `word:value` pairs stay as
 * ordinary words so a file called "note:2024" is still searchable.
 */
function parseQuery(raw) {
  const out = { terms: [], ext: '', kind: 'all', minSize: null, maxSize: null, after: null, before: null };
  const palavras = texto(raw).trim().split(/\s+/).filter(Boolean);
  for (const palavra of palavras) {
    const lower = palavra.toLocaleLowerCase();
    let m;
    if ((m = /^ext:\.?([a-z0-9+]{1,16})$/.exec(lower))) { out.ext = m[1].replace(/^\./, ''); continue; }
    if ((m = /^type:(file|files|folder|folders)$/.exec(lower))) { out.kind = /folder/.test(m[1]) ? 'folders' : 'files'; continue; }
    if ((m = /^size([<>])(.+)$/.exec(lower))) {
      const bytes = bytesDe(m[2]);
      if (bytes != null) { if (m[1] === '>') out.minSize = bytes; else out.maxSize = bytes; continue; }
    }
    if ((m = /^after:(\d{4}-\d{2}-\d{2})$/.exec(lower))) { const t = dataDe(m[1]); if (t != null) { out.after = t; continue; } }
    if ((m = /^before:(\d{4}-\d{2}-\d{2})$/.exec(lower))) { const t = dataDe(m[1]); if (t != null) { out.before = t; continue; } }
    out.terms.push(lower);
  }
  return out;
}

function extDoCaminho(path) {
  const base = texto(path).slice(texto(path).lastIndexOf('/') + 1);
  const i = base.lastIndexOf('.');
  return i > 0 ? minusculo(base.slice(i + 1)) : '';
}

function aplicarFiltros(nodes, filtros = {}) {
  const kind = KINDS.includes(filtros.kind) ? filtros.kind : 'all';
  const sizeRange = SIZE_RANGES.includes(filtros.sizeRange) ? filtros.sizeRange : 'all';
  const dateRange = DATE_RANGES.includes(filtros.dateRange) ? filtros.dateRange : 'all';
  const ext = minusculo(filtros.ext);
  const minSize = Number.isFinite(filtros.minSize) ? filtros.minSize : null;
  const maxSize = Number.isFinite(filtros.maxSize) ? filtros.maxSize : null;
  const after = Number.isFinite(filtros.after) ? filtros.after : null;
  const before = Number.isFinite(filtros.before) ? filtros.before : null;
  const agora = Number.isFinite(filtros.now) ? filtros.now : Date.now();
  const desde = dateRange === '7d' ? agora - 7 * DAY_MS : dateRange === '30d' ? agora - 30 * DAY_MS : dateRange === '1y' ? agora - 365 * DAY_MS : null;

  return nodes.filter((n) => {
    const ePasta = n.type !== 'file';
    if (kind === 'files' && ePasta) return false;
    if (kind === 'folders' && !ePasta) return false;
    if (ext && (ePasta || extDoCaminho(n.path) !== ext)) return false;
    const tamanho = Number(n.size) || 0;
    if (ePasta && (sizeRange !== 'all' || minSize != null || maxSize != null)) return false;
    if (sizeRange === 'small' && tamanho >= ONE_MB) return false;
    if (sizeRange === 'medium' && (tamanho < ONE_MB || tamanho > HUNDRED_MB)) return false;
    if (sizeRange === 'large' && tamanho <= HUNDRED_MB) return false;
    if (minSize != null && tamanho < minSize) return false;
    if (maxSize != null && tamanho > maxSize) return false;
    const quando = Number(n.mtime) || 0;
    if (desde != null && quando < desde) return false;
    if (after != null && quando < after) return false;
    if (before != null && quando > before + DAY_MS - 1) return false;
    return true;
  });
}

function pastasDoCaminho(path) {
  const partes = texto(path).split('/').filter(Boolean);
  partes.pop();
  return partes;
}

/** Score of one node. 0 means "does not match"; every positive score means "show it". */
function pontuar(node, termos) {
  if (!termos.length) return 1;
  const path = minusculo(node.path);
  const nome = path.slice(path.lastIndexOf('/') + 1);
  const pastas = pastasDoCaminho(path);
  const palavrasPasta = pastas.flatMap((p) => tokensDoNome(p));
  let total = 0;
  let todosNoNome = true;
  for (const termo of termos) {
    let melhor = pontuarToken(termo, nome);
    if (melhor) {
      if (palavrasPasta.some((p) => p === termo || p.startsWith(termo))) melhor += 6;
    } else {
      // Not in the file name: try the folder names, but strictly. A loose fuzzy match here would
      // pull in unrelated files ("docs" must not match "photos").
      todosNoNome = false;
      if (palavrasPasta.some((p) => p === termo)) melhor = 34;
      else if (palavrasPasta.some((p) => p.startsWith(termo))) melhor = 30;
      else if (path.includes(termo)) melhor = 24;
      else {
        const parecido = palavrasPasta.reduce((m, p) => Math.max(m, similaridade(termo, p)), 0);
        melhor = parecido >= 0.62 ? Math.round(parecido * 24) : 0;
      }
    }
    if (!melhor) return 0; // every token has to match something
    total += melhor;
  }
  if (todosNoNome && termos.length > 1) total += 8;
  if (termos.length === 1 && nome === termos[0]) total += 10;
  return total;
}

/**
 * Ranks index nodes for a query.
 * @param {Iterable<object>} nodes index nodes ({ path, type, size, mtime })
 * @param {object} options { query, kind, sizeRange, dateRange, limit, now }
 * @returns {Array<{ path, size, mtime, type, score }>}
 */
function rankear(nodes, options = {}) {
  const parsed = parseQuery(options.query);
  const filtros = {
    kind: parsed.kind !== 'all' ? parsed.kind : options.kind,
    sizeRange: options.sizeRange,
    dateRange: options.dateRange,
    ext: parsed.ext,
    minSize: parsed.minSize,
    maxSize: parsed.maxSize,
    after: parsed.after,
    before: parsed.before,
    now: options.now,
  };
  const limite = Number.isFinite(options.limit) && options.limit > 0 ? Math.floor(options.limit) : DEFAULT_LIMIT;
  const lista = aplicarFiltros(Array.from(nodes || []), filtros);
  const resultados = [];
  for (const node of lista) {
    if (!node || typeof node.path !== 'string') continue;
    const score = pontuar(node, parsed.terms);
    if (!score) continue;
    resultados.push({ path: node.path, size: Number(node.size) || 0, mtime: Number(node.mtime) || 0, type: node.type === 'file' ? 'file' : 'dir', score });
  }
  resultados.sort((a, b) => (b.score - a.score) || a.path.localeCompare(b.path));
  return { results: resultados.slice(0, limite), total: resultados.length, parsed };
}

module.exports = {
  SIZE_RANGES, DATE_RANGES, KINDS, DEFAULT_LIMIT,
  parseQuery, aplicarFiltros, rankear, similaridade, pontuarToken, pontuar, bytesDe,
};
