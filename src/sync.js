'use strict';
// Sincronização:
//  1) importa arquivos que já estão no Telegram (Mensagens Salvas, grupos, canais) para a unidade,
//     organizados em \Telegram\<conversa>\<Fotos|Vídeos|...>. Nada é reenviado: a unidade só aponta
//     para a mensagem original. Apagar na unidade NÃO apaga a mensagem original.
//  2) mescla o índice entre computadores (merge de 3 vias: base, local, remoto).
const path = require('path');
const crypto = require('crypto');
const { keyOf } = require('./index-store');
const { INDEX_FILE_NAME } = require('./telegram');

const PASTA_RAIZ = '/Telegram';

const CATEGORIAS = [
  ['Photos', /^(jpe?g|png|gif|webp|bmp|heic|heif|tiff?|svg|ico|raw|cr2|nef|dng|psd)$/],
  // Keep subtitle sidecars next to videos so Windows players can auto-load matching filenames.
  ['Videos', /^(mp4|mkv|avi|mov|wmv|flv|webm|m4v|3gp|ts|mts|m2ts|mpe?g|vob|srt|ass|ssa|vtt|sub|idx)$/],
  ['Music', /^(mp3|wav|flac|aac|ogg|oga|opus|m4a|wma|aiff?|mid|midi)$/],
  ['Documents', /^(pdf|docx?|xlsx?|xlsm|pptx?|txt|rtf|odt|ods|odp|csv|epub|mobi|azw3?|md|json|xml|html?)$/],
  ['Programs', /^(exe|msi|msix|appx|apk|apks|xapk|apkm|aab|dmg|pkg|deb|rpm|appimage|bat|cmd|ps1|jar|sh|reg)$/],
  ['Archives', /^(zip|rar|7z|tar|gz|tgz|bz2|xz|zst|iso|img|cab)$/],
];

// Folder names from the Portuguese build -> English build.
// Only the index is renamed: no message is re-uploaded, moved or deleted on Telegram.
const CATEGORIAS_ANTIGAS = { Fotos: 'Photos', 'Vídeos': 'Videos', 'Músicas': 'Music', Documentos: 'Documents', Programas: 'Programs', Compactados: 'Archives', Outros: 'Other' };
const RE_CATEGORIA_ANTIGA = new RegExp('^' + PASTA_RAIZ + '/([^/]+)/(' + Object.keys(CATEGORIAS_ANTIGAS).join('|') + ')$');

function categoria(nome, mime) {
  const ext = path.extname(nome || '').slice(1).toLowerCase();
  for (const [cat, re] of CATEGORIAS) if (re.test(ext)) return cat;
  const m = String(mime || '');
  if (m.startsWith('image/')) return 'Photos';
  if (m.startsWith('video/')) return 'Videos';
  if (m.startsWith('audio/')) return 'Music';
  if (/pdf|msword|officedocument|text\//.test(m)) return 'Documents';
  if (/android\.package|msdownload|x-msi/.test(m)) return 'Programs';
  if (/zip|rar|7z|compressed|tar/.test(m)) return 'Archives';
  return 'Other';
}

/** Nome válido no Windows. */
function nomeSeguro(s, padrao) {
  let n = String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = '_' + n;
  if (!n) n = padrao || 'unnamed';
  if (n.length > 150) { const ext = path.extname(n).slice(0, 12); n = n.slice(0, 150 - ext.length) + ext; }
  return n;
}

const chaveDoRef = (ref) => (ref.type === 'self' ? 'self' : (ref.type === 'channel' ? 'c' : ref.type === 'chat' ? 'g' : 'u') + ref.id);
const chaveDaParte = (pt) => (pt.chat ? chaveDoRef(pt.chat) + ':' + pt.msgId : null);

/** Caminho livre: "foto.jpg", "foto (2).jpg", ... */
function caminhoLivre(index, p) {
  if (!index.get(p)) return p;
  const ext = path.posix.extname(p);
  const base = p.slice(0, p.length - ext.length);
  for (let i = 2; ; i++) { const c = `${base} (${i})${ext}`; if (!index.get(c)) return c; }
}

/**
 * Importa os arquivos novos das conversas marcadas.
 * @param tg TelegramStorage   @param index IndexStore   @param conversas lista de meta.sync.chats marcadas
 */
async function importarConversas(tg, index, conversas, { log, progresso, cancelado, filter } = {}) {
  const conhecidas = new Set();
  for (const n of index.nodes.values()) if (n.type === 'file') for (const pt of n.parts || []) { const k = chaveDaParte(pt); if (k) conhecidas.add(k); }
  let total = 0;
  for (const c of conversas) {
    if (cancelado && cancelado()) break;
    const pasta = `${PASTA_RAIZ}/${nomeSeguro(c.title, 'Chat')}`;
    const ck = chaveDoRef(c.ref);
    let maior = c.lastId || 0, novos = 0, vistos = 0;
    if (progresso) progresso({ conversa: c.title, novos: 0, vistos: 0 });
    for await (const { msg, info } of tg.varrerMidia(c.ref, c.lastId || 0)) {
      if (cancelado && cancelado()) break;
      vistos++;
      maior = Math.max(maior, msg.id);
      if (!info || conhecidas.has(ck + ':' + msg.id)) continue;
      const cat = categoria(info.name, info.mime);
      if (Array.isArray(filter?.categories) && !filter.categories.includes(cat)) continue;
      const maxBytes = Math.max(0, Number(filter?.maxSizeMB) || 0) * 1024 * 1024;
      if (maxBytes > 0 && Number(info.size || 0) > maxBytes) continue;
      const dir = `${pasta}/${cat}`;
      index.mkdirp(dir, true);
      const p = caminhoLivre(index, `${dir}/${nomeSeguro(info.name, 'file_' + msg.id)}`);
      const mtime = (msg.date || 0) * 1000 || Date.now();
      const tombAt = index.meta.tombstones?.[keyOf(p)] || 0;
      if (tombAt >= mtime) { conhecidas.add(ck + ':' + msg.id); continue; }
      const parte = { msgId: msg.id, size: info.size, chat: c.ref };
      if (info.thumb) parte.thumb = info.thumb;
      index.putFile(p, { size: info.size, parts: [parte], mtime });
      conhecidas.add(ck + ':' + msg.id);
      novos++; total++;
      if (progresso && novos % 10 === 0) progresso({ conversa: c.title, novos, vistos });
    }
    c.lastId = maior;
    c.sinc = Date.now();
    index.changed();
    if (log) log(`Sync: ${c.title} -> ${novos} new file(s).`);
  }
  return total;
}

/**
 * Renames legacy Portuguese category folders (\Telegram\<chat>\Fotos) to the English
 * ones. Idempotent: a second run finds nothing to do. Only index paths change, so no
 * file is re-uploaded and the Telegram messages stay where they are.
 */
function migrarCategorias(index, log) {
  const alvos = [];
  for (const n of index.nodes.values()) {
    if (n.type === 'dir' && RE_CATEGORIA_ANTIGA.test(n.path)) alvos.push(n.path);
  }
  let movidos = 0;
  for (const p of alvos) {
    const m = p.match(RE_CATEGORIA_ANTIGA);
    const novo = `${PASTA_RAIZ}/${m[1]}/${CATEGORIAS_ANTIGAS[m[2]]}`;
    if (index.get(novo)) { if (log) log(`Category migration: kept ${p} (${novo} already exists).`); continue; }
    try { index.move(p, novo); movidos++; }
    catch (e) { if (log) log(`Category migration failed for ${p}:`, e.message); }
  }
  if (movidos && log) log(`Category migration: ${movidos} folder(s) renamed to English.`);
  return movidos;
}

// ---------- mesclagem entre computadores ----------
const assinatura = (n) => (!n ? null : n.type === 'dir' ? 'd' : JSON.stringify([n.size, n.parts, n.mtime, n.sha256 || null]));

function mesclarMeta(base, local, remoto) {
  const out = { ...(remoto || {}), ...(local || {}) };
  const cb = base?.sync?.chats || {}, cl = local?.sync?.chats || {}, cr = remoto?.sync?.chats || {};
  const chats = {};
  for (const k of new Set([...Object.keys(cl), ...Object.keys(cr)])) {
    const l = cl[k], r = cr[k];
    let esc = !l ? r : !r ? l : (l.at || 0) >= (r.at || 0) ? l : r;
    esc = { ...esc, lastId: Math.max(l?.lastId || 0, r?.lastId || 0, cb[k]?.lastId || 0) };
    chats[k] = esc;
  }
  out.sync = { ...(remoto?.sync || {}), ...(local?.sync || {}), chats };
  out.mainChannelLastId = Math.max(Number(base?.mainChannelLastId) || 0, Number(local?.mainChannelLastId) || 0, Number(remoto?.mainChannelLastId) || 0);
  // Recycle Bin entries merge across computers; explicit removal markers prevent restored/emptied
  // entries from reappearing when an older index arrives from another PC.
  const removed = { ...(remoto?.recycleBinRemoved || {}) };
  for (const [id, at] of Object.entries(local?.recycleBinRemoved || {})) removed[id] = Math.max(removed[id] || 0, at || 0);
  const trash = new Map();
  for (const item of [...(remoto?.recycleBin || []), ...(local?.recycleBin || [])]) {
    const old = trash.get(item.id);
    if (!old || (item.deletedAt || 0) > (old.deletedAt || 0)) trash.set(item.id, item);
  }
  out.recycleBin = [...trash.values()].filter((item) => (removed[item.id] || 0) < (item.deletedAt || 0));
  if (!out.recycleBin.length) delete out.recycleBin;
  if (Object.keys(removed).length) out.recycleBinRemoved = removed;
  else delete out.recycleBinRemoved;
  // Histórico de versões: junta as listas dos dois lados (por instante) para que as mensagens de uma
  // versão guardada no outro computador não fiquem órfãs e sejam apagadas por engano.
  const mv = {};
  for (const lado of [remoto?.versoes, local?.versoes]) {
    for (const [k, lista] of Object.entries(lado || {})) {
      if (!Array.isArray(lista)) continue;
      const atual = mv[k] || [];
      for (const v of lista) if (v && Number.isFinite(v.at) && !atual.some((x) => x.at === v.at)) atual.push(v);
      atual.sort((a, b) => (b.at || 0) - (a.at || 0));
      mv[k] = atual.slice(0, 20);
    }
  }
  if (Object.keys(mv).length) out.versoes = mv; else delete out.versoes;
  // chave de criptografia: vale a mais nova (troca de senha feita em outro PC)
  if (local?.cifra || remoto?.cifra) out.cifra = (local?.cifra?.at || 0) >= (remoto?.cifra?.at || 0) ? (local?.cifra || remoto.cifra) : remoto.cifra;
  // pastas = canais: junta por canal (a mais recente vence; lastId = maior)
  const porCanal = new Map();
  for (const lado of [base?.pastas, remoto?.pastas, local?.pastas]) {
    for (const e of Object.values(lado || {})) {
      if (!e || !e.ref) continue;
      const id = String(e.ref.id);
      const atual = porCanal.get(id);
      const lastId = Math.max(atual?.lastId || 0, e.lastId || 0);
      porCanal.set(id, !atual || (e.at || 0) >= (atual.at || 0) ? { ...e, lastId } : { ...atual, lastId });
    }
  }
  const ids = new Set([...Object.values(local?.pastas || {}), ...Object.values(remoto?.pastas || {})].filter((e) => e && e.ref).map((e) => String(e.ref.id)));
  out.pastas = {};
  for (const id of ids) { const e = porCanal.get(id); out.pastas[keyOf(e.path)] = e; }
  return out;
}

const TOMBSTONE_TTL_MS = 30 * 24 * 3600 * 1000;

/** Merge de 3 vias dos índices (JSON de IndexStore.toJSON). Retorna {json, igualAoRemoto}. */
function mesclarIndices(base, local, remoto) {
  const mapa = (j) => new Map((j?.nodes || []).filter((n) => n.path !== '/').map((n) => [keyOf(n.path), n]));
  const B = mapa(base), L = mapa(local), R = mapa(remoto);
  const now = Date.now();
  const tl = local?.meta?.tombstones || {}, tr = remoto?.meta?.tombstones || {};
  const tombstones = {};
  for (const k of new Set([...Object.keys(tl), ...Object.keys(tr)])) {
    const at = Math.max(Number(tl[k]) || 0, Number(tr[k]) || 0);
    if (at > 0 && !(at > 1e12 && now - at > TOMBSTONE_TTL_MS)) tombstones[k] = at;
  }
  const out = new Map();
  const conflicts = new Map();
  for (const c of [...(local?.meta?.syncConflicts || []), ...(remoto?.meta?.syncConflicts || [])]) {
    if (c && c.copy && c.original) conflicts.set(keyOf(c.copy), c);
  }
  for (const k of new Set([...L.keys(), ...R.keys()])) {
    const b = B.get(k), l = L.get(k), r = R.get(k);
    const sb = assinatura(b), sl = assinatura(l), sr = assinatura(r);
    let pega = null;
    if (l && r) {
      if (sl === sr) pega = l;
      else if (sl === sb) pega = r;
      else if (sr === sb) pega = l;
      else {
        const lt = Number(l.mtime) || 0, rt = Number(r.mtime) || 0;
        pega = rt > lt || (rt === lt && sr.localeCompare(sl) > 0) ? r : l;
      }
    }
    else if (l) pega = b && sl === sb ? null : l;       // apagado no outro computador
    else pega = b && sr === sb ? null : r;              // apagado neste computador
    const tombAt = tombstones[k] || 0;
    if (pega && tombAt) {
      const nodeTime = Math.max(Number(pega.mtime) || 0, Number(pega.ctime) || 0);
      if (tombAt >= nodeTime) pega = null;
      else delete tombstones[k];
    }
    if (pega) out.set(k, pega);
    // If both PCs changed the same file since the shared base, keep the chosen newest copy at
    // its original path and preserve the other version beside it under a deterministic name.
    if (l && r && sl !== sr && sl !== sb && sr !== sb && l.type === 'file' && r.type === 'file' && pega) {
      const loser = pega === l ? r : l;
      const hash = crypto.createHash('sha256').update(JSON.stringify([loser.size, loser.parts, loser.mtime])).digest('hex').slice(0, 8);
      const ext = path.posix.extname(loser.path);
      const stem = loser.path.slice(0, loser.path.length - ext.length);
      let copy = `${stem} (sync conflict ${hash})${ext}`;
      let suffix = 2;
      while (out.has(keyOf(copy)) && assinatura(out.get(keyOf(copy))) !== assinatura(loser)) {
        copy = `${stem} (sync conflict ${hash} ${suffix++})${ext}`;
      }
      const copyKey = keyOf(copy);
      if (!out.has(copyKey)) out.set(copyKey, { ...loser, path: copy });
      conflicts.set(copyKey, { original: pega.path, copy, detectedAt: Math.max(l.mtime || 0, r.mtime || 0) });
    }
  }
  const meta = mesclarMeta(base?.meta, local?.meta, remoto?.meta);
  if (conflicts.size) meta.syncConflicts = [...conflicts.values()].sort((a, b) => a.copy.localeCompare(b.copy));
  else delete meta.syncConflicts;
  if (Object.keys(tombstones).length) meta.tombstones = tombstones;
  else delete meta.tombstones;
  const nodes = [...out.values()];
  let igual = nodes.length === R.size && nodes.every((n) => assinatura(R.get(keyOf(n.path))) === assinatura(n));
  if (igual) igual = JSON.stringify(meta.sync?.chats || {}) === JSON.stringify(remoto?.meta?.sync?.chats || {}) && JSON.stringify(meta.pastas || {}) === JSON.stringify(remoto?.meta?.pastas || {}) && JSON.stringify(meta.cifra || null) === JSON.stringify(remoto?.meta?.cifra || null) && JSON.stringify(meta.tombstones || {}) === JSON.stringify(remoto?.meta?.tombstones || {}) && JSON.stringify(meta.recycleBin || []) === JSON.stringify(remoto?.meta?.recycleBin || []) && JSON.stringify(meta.recycleBinRemoved || {}) === JSON.stringify(remoto?.meta?.recycleBinRemoved || {}) && JSON.stringify(meta.syncConflicts || []) === JSON.stringify(remoto?.meta?.syncConflicts || []) && (meta.mainChannelLastId || 0) === (remoto?.meta?.mainChannelLastId || 0);
  return {
    json: { app: 'xerife-teledisco', version: 1, rev: Math.max(local?.rev || 0, remoto?.rev || 0) + (igual ? 0 : 1), nodes, meta },
    igualAoRemoto: igual,
  };
}

/** Importa anexos adicionados manualmente ao canal principal do Tele2Drive. */
async function importarCanalPrincipal(tg, index, log) {
  const lastId = Math.max(0, Number(index.meta.mainChannelLastId) || 0);
  const conhecidas = new Set();
  for (const n of index.nodes.values()) {
    if (n.type !== 'file') continue;
    for (const pt of n.parts || []) if (!pt.chat && Number.isInteger(pt.msgId)) conhecidas.add(pt.msgId);
  }
  // Fix a high-water mark before scanning; messages arriving mid-scan stay for the next pass.
  const limite = typeof tg.ultimoId === 'function' ? await tg.ultimoId(null) : null;
  let maxVisto = lastId, novos = 0;
  const scanOptions = Number.isInteger(limite) && limite > lastId ? { maxId: limite + 1 } : {};
  for await (const { msg, info } of tg.varrerCanal(null, lastId, scanOptions)) {
    if (!msg || !Number.isInteger(msg.id)) continue;
    maxVisto = Math.max(maxVisto, msg.id);
    if (!info || !info.name || info.name === INDEX_FILE_NAME || conhecidas.has(msg.id)) continue;
    const nome = nomeSeguro(info.name, `file_${msg.id}`);
    const p = caminhoLivre(index, `/${nome}`);
    const mtime = (msg.date || 0) * 1000 || Date.now();
    if ((index.meta.tombstones?.[keyOf(p)] || 0) >= mtime) { conhecidas.add(msg.id); continue; }
    const parte = { msgId: msg.id, size: info.size };
    if (info.thumb) parte.thumb = info.thumb;
    index.putFile(p, { size: info.size, parts: [parte], mtime });
    conhecidas.add(msg.id);
    novos++;
  }
  // Include text-only messages and backup index uploads in the cursor so future scans stay small.
  // The high-water mark was captured before the scan; failures leave the cursor unchanged.
  if (Number.isInteger(limite)) maxVisto = Math.max(maxVisto, limite);
  if (maxVisto > lastId) {
    index.meta.mainChannelLastId = maxVisto;
    index.changed();
  }
  if (novos && log) log(`Main channel: imported ${novos} file(s) added from another device.`);
  return novos;
}

/** Verifica no canal principal do TeleDisco se algum arquivo teve sua mensagem apagada no Telegram. */
async function reconciliarMensagensPrincipal(tg, index, log, apagarOrfas) {
  const itens = [];
  for (const n of index.nodes.values()) {
    if (n.type !== 'file') continue;
    for (const pt of n.parts || []) {
      if (!pt.chat && Number.isInteger(pt.msgId)) itens.push({ path: n.path, id: pt.msgId });
    }
  }
  if (!itens.length) return 0;
  const sumiram = new Set();
  for (let a = 0; a < itens.length; a += 100) {
    const lote = itens.slice(a, a + 100);
    const existe = await tg.mensagensExistem(null, lote.map((x) => x.id));
    lote.forEach((x, j) => { if (!existe[j]) sumiram.add(x.path); });
  }
  let removidos = 0;
  for (const p of sumiram) {
    if (!index.get(p)) continue;
    const restos = index.remove(p);
    removidos++;
    if (apagarOrfas && restos.length > 1) await apagarOrfas(restos).catch(() => {});
  }
  if (removidos && log) log(`Main channel: ${removidos} file(s) deleted on Telegram removed from the drive.`);
  return removidos;
}

module.exports = { importarConversas, importarCanalPrincipal, mesclarIndices, migrarCategorias, reconciliarMensagensPrincipal, categoria, nomeSeguro, chaveDoRef, chaveDaParte, PASTA_RAIZ };
