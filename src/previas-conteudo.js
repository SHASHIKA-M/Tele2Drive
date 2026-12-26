'use strict';
// In-app previews (Drive upgrade, phase 5).
//
// Tele2Drive can show what is in the drive without opening Word or leaving the app:
//   • images, video and audio are streamed straight from the local WebDAV endpoint (range requests),
//     so a 4 GB film starts playing without downloading it;
//   • PDF is embedded the same way;
//   • text-like files (source code, logs, CSV, Markdown) are read through a bounded range read and
//     rendered here, HTML-escaped, with a deliberately small highlighter;
//   • anything else (docx, xlsx, pptx, exe…) keeps an honest fallback: metadata plus "open in the
//     default app". No remote converters, no third-party services, nothing to leak a document to.
//
// Implemented independently from a behavioural description; no reference source is used.
const path = require('path');

const LIMITE_TEXTO = 512 * 1024;   // never render more than this in the preview pane
const LIMITE_BINARIO = 0;          // NUL bytes → not text

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/opus',
  '.pdf': 'application/pdf',
};

const CODIGO = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.jsonc', '.css', '.scss', '.html', '.htm', '.xml',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.sh', '.bash', '.ps1', '.psm1', '.bat', '.cmd', '.py', '.rb', '.go', '.rs',
  '.java', '.kt', '.cs', '.c', '.h', '.cpp', '.hpp', '.php', '.sql', '.lua', '.swift', '.gradle', '.dockerfile', '.gitignore',
  '.env', '.log', '.diff', '.patch']);
const TEXTO = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.rst', '.nfo', '.srt', '.vtt', '.ass', '.tex']);
const SEM_PREVIA = new Set(['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp', '.epub', '.zip', '.rar',
  '.7z', '.tar', '.gz', '.exe', '.msi', '.dll', '.iso', '.apk', '.psd', '.ai', '.sketch', '.db', '.sqlite', '.bin']);

const ext = (p) => path.posix.extname(String(p || '')).toLowerCase();

/**
 * How a file can be previewed.
 *  'imagem' | 'video' | 'audio' | 'pdf' | 'texto' | 'codigo' | 'markdown' | 'arquivo'
 */
function classificar(caminho, { tamanho = null } = {}) {
  const e = ext(caminho);
  const mime = MIME[e] || null;
  if (mime && mime.startsWith('image/')) return { previa: 'imagem', mime, ext: e };
  if (mime && mime.startsWith('video/')) return { previa: 'video', mime, ext: e };
  if (mime && mime.startsWith('audio/')) return { previa: 'audio', mime, ext: e };
  if (mime === 'application/pdf') return { previa: 'pdf', mime, ext: e };
  if (e === '.md' || e === '.markdown') return { previa: 'markdown', mime: 'text/markdown', ext: e };
  if (CODIGO.has(e)) return { previa: 'codigo', mime: 'text/plain', ext: e };
  if (TEXTO.has(e)) return { previa: 'texto', mime: 'text/plain', ext: e };
  if (SEM_PREVIA.has(e)) return { previa: 'arquivo', mime: null, ext: e };
  if (Number.isFinite(tamanho) && tamanho <= LIMITE_TEXTO) return { previa: 'texto', mime: 'text/plain', ext: e };
  return { previa: 'arquivo', mime: null, ext: e };
}

/** Cheap binary test: a NUL byte in the sampled head means "not text". */
function pareceBinario(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  const amostra = b.subarray(0, Math.min(b.length, 8192));
  for (let i = 0; i < amostra.length; i++) if (amostra[i] === LIMITE_BINARIO) return true;
  return false;
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PALAVRAS = new Set(['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'class', 'new', 'async',
  'await', 'import', 'export', 'from', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof', 'in', 'of', 'this', 'null',
  'undefined', 'true', 'false', 'def', 'elif', 'None', 'True', 'False', 'public', 'private', 'static', 'void', 'int', 'string',
  'bool', 'fn', 'impl', 'struct', 'enum', 'match', 'package', 'func', 'end', 'then', 'do', 'switch', 'case', 'break', 'continue']);

/**
 * Very small highlighter: strings, comments, numbers and keywords, everything else escaped.
 * It is intentionally not a parser — it must never throw on a half-finished file, and it must never
 * emit un-escaped HTML.
 */
function realcarCodigo(texto, limite = LIMITE_TEXTO) {
  const fonte = String(texto || '').slice(0, limite);
  const regex = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*|--[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_$][\w$]*\b)/g;
  let out = '', ultimo = 0, m;
  while ((m = regex.exec(fonte))) {
    out += escapeHtml(fonte.slice(ultimo, m.index));
    if (m[1]) out += `<span class="tk-com">${escapeHtml(m[1])}</span>`;
    else if (m[2]) out += `<span class="tk-str">${escapeHtml(m[2])}</span>`;
    else if (m[3]) out += `<span class="tk-num">${escapeHtml(m[3])}</span>`;
    else if (m[4]) out += PALAVRAS.has(m[4]) ? `<span class="tk-kw">${escapeHtml(m[4])}</span>` : escapeHtml(m[4]);
    ultimo = m.index + m[0].length;
  }
  out += escapeHtml(fonte.slice(ultimo));
  return out;
}

/**
 * Markdown subset → HTML. Everything is escaped first, so a document can never inject markup.
 * Supports headings, fenced and inline code, bold/italic, links (http/https only), lists, quotes, rules.
 */
function markdownParaHtml(texto, limite = LIMITE_TEXTO) {
  const linhas = String(texto || '').slice(0, limite).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let emCodigo = false, lista = null;
  const inline = (s) => escapeHtml(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" rel="noreferrer noopener">$1</a>');
  const fecharLista = () => { if (lista) { out.push(`</${lista}>`); lista = null; } };
  for (const linha of linhas) {
    if (/^\s*```/.test(linha)) {
      if (emCodigo) { out.push('</code></pre>'); emCodigo = false; }
      else { fecharLista(); out.push('<pre><code>'); emCodigo = true; }
      continue;
    }
    if (emCodigo) { out.push(escapeHtml(linha)); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(linha);
    if (h) { fecharLista(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    if (/^\s*([-*_])\1{2,}\s*$/.test(linha)) { fecharLista(); out.push('<hr>'); continue; }
    const quote = /^\s*>\s?(.*)$/.exec(linha);
    if (quote) { fecharLista(); out.push(`<blockquote>${inline(quote[1])}</blockquote>`); continue; }
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(linha);
    if (item) {
      const tipo = /^\s*\d/.test(linha) ? 'ol' : 'ul';
      if (lista !== tipo) { fecharLista(); lista = tipo; out.push(`<${tipo}>`); }
      out.push(`<li>${inline(item[1])}</li>`);
      continue;
    }
    if (!linha.trim()) { fecharLista(); continue; }
    fecharLista();
    out.push(`<p>${inline(linha)}</p>`);
  }
  fecharLista();
  if (emCodigo) out.push('</code></pre>');
  return out.join('\n');
}

/** Metadata shown in the preview header, and what the renderer should do with it. */
function info(caminho, node = null) {
  const tamanho = node && Number.isFinite(Number(node.size)) ? Number(node.size) : null;
  const c = classificar(caminho, { tamanho });
  return {
    path: String(caminho || ''), size: tamanho, mtime: node ? node.mtime || null : null,
    encrypted: !!(node && (node.parts || []).some((p) => p.cx)),
    ...c,
  };
}

/**
 * Reads at most 'limite' bytes of a file through range reads and decodes it as UTF-8 text.
 * 'lerTrecho(part, from, to)' must return an async iterable of Buffers (storage.readRange).
 */
async function lerTexto(partes, lerTrecho, { limite = LIMITE_TEXTO } = {}) {
  const partesLista = Array.isArray(partes) ? partes : [];
  if (!partesLista.length) throw new Error('The file has no content.');
  const pedacos = [];
  let lido = 0;
  for (const part of partesLista) {
    const total = Number(part.size) || 0;
    if (!total) continue;
    const quer = Math.max(0, Math.min(total, limite - lido));
    if (!quer) break;
    for await (const chunk of lerTrecho(part, 0, quer - 1)) {
      pedacos.push(chunk);
      lido += chunk.length;
      if (lido >= limite) break;
    }
    if (lido >= limite) break;
  }
  const buf = Buffer.concat(pedacos).subarray(0, limite);
  if (pareceBinario(buf)) return { binario: true, texto: '', truncado: false, lido: buf.length };
  return { binario: false, texto: buf.toString('utf8'), truncado: buf.length >= limite, lido: buf.length };
}

module.exports = { classificar, pareceBinario, escapeHtml, realcarCodigo, markdownParaHtml, info, lerTexto, LIMITE_TEXTO, MIME };
