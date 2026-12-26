'use strict';
// Upload one local file into the drive, from the disk straight to Telegram.
//
// This is the path used by folder backup and by "upload this file" inside the app. It differs from
// the WebDAV PUT path in one important way: the bytes are on the disk, so the SHA-256 can be computed
// *before* sending. That makes three things possible:
//   1. identical content is not uploaded at all (the drive points at the messages that already exist);
//   2. a file whose content did not change since the last snapshot is skipped;
//   3. an interrupted upload can be resumed from the checkpoint of the parts Telegram already has.
//
// Encryption, the per-part MAC, version snapshots and orphan cleanup behave exactly as in the drive.
const fs = require('fs');
const crypto = require('crypto');
const { keyOf } = require('./index-store');
const { bytesJaEnviados } = require('./checkpoints');

const UP_PARTE = 512 * 1024;
const BLOCO = 1024 * 1024;

/** SHA-256 of a local file, read in 1 MB blocks. */
function hashArquivo(caminho) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const rs = fs.createReadStream(caminho, { highWaterMark: BLOCO });
    rs.on('error', reject);
    rs.on('data', (b) => h.update(b));
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

/**
 * Sends 'origem' to 'destino' in the drive.
 * Deps are injected so this can be exercised without Telegram:
 *   index        IndexStore
 *   storage      { novoEnvio(opts) }  (TelegramStorage)
 *   chave        Buffer|null          encryption key for the next uploads
 *   pontos       Checkpoints|null     resume store
 *   ganchos      { dedupeHit, guardarVersao, onProgress }
 */
async function enviarArquivoLocal({ origem, destino, index, storage, chave = null, pontos = null, ganchos = {}, agora = Date.now }) {
  const st = await fs.promises.stat(origem);
  if (!st.isFile()) throw new Error('Only files can be uploaded.');
  if (!st.size) throw new Error('Empty files are not sent to Telegram.');
  const sha256 = await hashArquivo(origem);
  const anterior = index.get(destino);

  if (anterior && anterior.type === 'file' && anterior.sha256 && anterior.sha256 === sha256 && Number(anterior.size) === st.size) {
    return { estado: 'igual', path: destino, size: st.size, sha256, msgId: (anterior.parts && anterior.parts[0] && anterior.parts[0].msgId) || null };
  }

  // 1) Identical content already stored somewhere in the account: reuse it, upload nothing.
  if (ganchos.dedupeHit) {
    const hit = ganchos.dedupeHit({ path: destino, sha256, size: st.size });
    if (hit && Array.isArray(hit.parts) && hit.parts.length) {
      if (anterior && ganchos.guardarVersao) ganchos.guardarVersao(anterior);
      index.putFile(destino, { size: st.size, parts: hit.parts, sha256, mtime: st.mtimeMs });
      return { estado: 'duplicado', path: destino, size: st.size, sha256, de: hit.path || null, msgId: hit.parts[0].msgId };
    }
  }

  // 2) Resume from a checkpoint only when it belongs to exactly this content.
  const retomar = pontos ? pontos.buscar(destino, { tamanho: st.size, sha256 }) : null;
  const inicio = retomar ? Math.floor(bytesJaEnviados(retomar.partes, UP_PARTE) / UP_PARTE) : 0;

  const nomeTg = chave ? `${crypto.randomBytes(8).toString('hex')}.tdc` : destino.slice(destino.lastIndexOf('/') + 1);
  const envio = storage.novoEnvio({
    nome: nomeTg,
    tamanho: st.size,
    cifrar: chave,
    retomar: retomar ? { fileId: retomar.fileId, inicio } : undefined,
    onProgress: (n) => { if (ganchos.onProgress) ganchos.onProgress(n); },
    aoParte: (partes) => { if (pontos) pontos.atualizar(destino, partes); },
  });

  if (pontos) {
    const cp = envio.checkpoint || null;
    pontos.iniciar({ destino, origem, tamanho: st.size, sha256, fileId: (retomar && retomar.fileId) || (cp && cp.fileId), partes: inicio });
  }

  try {
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(origem, { highWaterMark: BLOCO });
      let pendente = Promise.resolve();
      rs.on('error', reject);
      rs.on('data', (b) => {
        rs.pause();
        pendente = pendente.then(() => envio.escrever(b)).then(() => rs.resume(), reject);
      });
      rs.on('end', () => { pendente.then(resolve, reject); });
    });
    const r = await envio.concluir(`📁 ${destino}`);
    if (anterior && ganchos.guardarVersao) ganchos.guardarVersao(anterior);
    const partes = [{ msgId: r.msgId, size: r.size }];
    if (r.cx) partes[0].cx = r.cx;
    if (r.mac) partes[0].mac = r.mac;
    const velhas = index.putFile(destino, { size: r.size, parts: partes, sha256, mtime: st.mtimeMs });
    if (pontos) pontos.concluir(destino);
    if (ganchos.aoGravar) ganchos.aoGravar({ path: destino, partes: velhas });
    return { estado: 'enviado', path: destino, size: r.size, sha256, msgId: r.msgId, retomado: inicio > 0, partesAntigas: velhas };
  } catch (e) {
    // Keep the checkpoint: the next run continues from the parts Telegram already accepted.
    if (envio && envio.cancelar) { try { envio.cancelar(); } catch {} }
    throw e;
  }
}

/** True when the drive already holds this exact content at this path. */
function igualAoIndice(index, destino, { sha256, size } = {}) {
  const n = index.get(destino);
  return !!(n && n.type === 'file' && n.sha256 && sha256 && n.sha256 === sha256 && Number(n.size) === Number(size));
}

module.exports = { enviarArquivoLocal, hashArquivo, igualAoIndice, UP_PARTE, keyOf };
