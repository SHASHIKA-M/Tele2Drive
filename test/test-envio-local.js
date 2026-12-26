'use strict';
// Local-file upload path: hashes before sending (so duplicates are never uploaded), keeps a
// checkpoint while sending and resumes from the parts Telegram already accepted.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { IndexStore } = require('../src/index-store');
const { Checkpoints } = require('../src/checkpoints');
const { enviarArquivoLocal, hashArquivo, UP_PARTE } = require('../src/envio-local');
const dedupe = require('../src/dedupe');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2d-envio-local-'));
const MB = 1024 * 1024;

function storageFalso({ falharNaEscrita = -1 } = {}) {
  const enviados = [];
  let n = 0;
  return {
    enviados,
    chamadas: [],
    novoEnvio(opts) {
      this.chamadas.push({ nome: opts.nome, tamanho: opts.tamanho, retomar: opts.retomar || null, cifrado: !!opts.cifrar });
      const id = ++n;
      let recebidos = 0, partes = (opts.retomar && opts.retomar.inicio) || 0, escritas = 0;
      const st = this;
      return {
        get checkpoint() { return { fileId: (opts.retomar && opts.retomar.fileId) || String(1000 + id), partes }; },
        async escrever(buf) {
          escritas++;
          if (falharNaEscrita === escritas) throw new Error('network down');
          recebidos += buf.length;
          while (recebidos >= (partes + 1) * UP_PARTE) { partes++; if (opts.aoParte) opts.aoParte(partes); }
          enviados.push({ id, bytes: buf.length });
        },
        async concluir() {
          if (opts.aoParte) opts.aoParte(partes);
          return { msgId: 500 + id, size: recebidos + (opts.retomar ? opts.retomar.inicio * UP_PARTE : 0), fileId: String(1000 + id), partes: Math.max(partes, 1) };
        },
        cancelar() { st.cancelado = true; },
      };
    },
  };
}

const criar = (nome, tamanho) => {
  const p = path.join(tmp, nome);
  fs.writeFileSync(p, crypto.randomBytes(tamanho));
  return p;
};

(async () => {
  try {
    const index = new IndexStore(path.join(tmp, 'index.json'));
    index.mkdirp('/Backup');

    // ---- 1) hash first, then upload; index gets size, hash and part
    const origem = criar('a.bin', 5 * MB + 1234); // above the 4 MB dedupe threshold
    const storage = storageFalso();
    const r = await enviarArquivoLocal({ origem, destino: '/Backup/a.bin', index, storage });
    assert.strictEqual(r.estado, 'enviado');
    assert.strictEqual(r.size, 5 * MB + 1234);
    assert.strictEqual(r.sha256, await hashArquivo(origem));
    const node = index.get('/Backup/a.bin');
    assert.strictEqual(node.size, 5 * MB + 1234);
    assert.strictEqual(node.parts.length, 1);
    assert.strictEqual(node.sha256, r.sha256);
    assert.strictEqual(storage.chamadas[0].retomar, null, 'a fresh upload does not resume');

    // ---- 2) identical content elsewhere is not uploaded at all
    const antes = storage.chamadas.length;
    const r2 = await enviarArquivoLocal({
      origem, destino: '/Backup/copia.bin', index, storage,
      ganchos: { dedupeHit: (info) => { const hit = dedupe.procurarDuplicado(index, info); return hit ? { path: hit.path, parts: dedupe.partesCompartilhadas(hit) } : null; } },
    });
    assert.strictEqual(r2.estado, 'duplicado');
    assert.strictEqual(storage.chamadas.length, antes, 'nothing was sent');
    assert.strictEqual(index.get('/Backup/copia.bin').parts[0].msgId, node.parts[0].msgId, 'both point at the same message');

    // ---- 3) same path and same content is skipped
    const antesIgual = storage.chamadas.length;
    const r3 = await enviarArquivoLocal({ origem, destino: '/Backup/a.bin', index, storage });
    assert.strictEqual(r3.estado, 'igual');
    assert.strictEqual(storage.chamadas.length, antesIgual);

    // ---- 4) an interrupted upload leaves a checkpoint and resumes from it
    const grande = criar('grande.bin', 2 * MB);
    const pontos = new Checkpoints(path.join(tmp, 'cp.json'));
    const falho = storageFalso({ falharNaEscrita: 2 });
    await assert.rejects(() => enviarArquivoLocal({ origem: grande, destino: '/Backup/grande.bin', index, storage: falho, pontos }), /network down/);
    const cp = pontos.buscar('/Backup/grande.bin');
    assert.ok(cp, 'checkpoint kept after the failure');
    assert.ok(cp.partes >= 1, 'at least one part was recorded');

    const bom = storageFalso();
    const r4 = await enviarArquivoLocal({ origem: grande, destino: '/Backup/grande.bin', index, storage: bom, pontos });
    assert.strictEqual(r4.estado, 'enviado');
    assert.strictEqual(r4.retomado, true);
    assert.strictEqual(bom.chamadas[0].retomar.fileId, cp.fileId, 'same Telegram file id');
    assert.strictEqual(bom.chamadas[0].retomar.inicio, cp.partes, 'skips the parts already accepted');
    assert.strictEqual(pontos.buscar('/Backup/grande.bin'), null, 'checkpoint dropped after success');

    // ---- 5) replacing a file snapshots the old content as a version
    const guardadas = [];
    const novo = criar('a2.bin', 5 * MB + 1234);
    const r5 = await enviarArquivoLocal({ origem: novo, destino: '/Backup/a.bin', index, storage: storageFalso(), ganchos: { guardarVersao: (x) => guardadas.push(x.path) } });
    assert.strictEqual(r5.estado, 'enviado');
    assert.deepStrictEqual(guardadas, ['/Backup/a.bin']);

    // ---- 6) encryption and the MAC travel with the part
    const st = { novoEnvio(opts) { return { get checkpoint() { return { fileId: '1', partes: 0 }; }, async escrever() {}, async concluir() { return { msgId: 900, size: opts.tamanho, cx: 'aXY=', mac: 'bWFj' }; }, cancelar() {} }; } };
    const r6 = await enviarArquivoLocal({ origem: pequeno(), destino: '/Backup/cifrado.bin', index, storage: st, chave: crypto.randomBytes(32) });
    assert.strictEqual(r6.estado, 'enviado');
    assert.strictEqual(index.get('/Backup/cifrado.bin').parts[0].cx, 'aXY=');
    assert.strictEqual(index.get('/Backup/cifrado.bin').parts[0].mac, 'bWFj');

    function pequeno() {
      const p = path.join(tmp, 'pequeno.bin');
      fs.writeFileSync(p, Buffer.from('tiny but encrypted'));
      return p;
    }

    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('LOCAL UPLOAD OK');
  } catch (e) { console.error(e); process.exit(1); }
})();
