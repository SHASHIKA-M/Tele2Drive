'use strict';
// End-to-end through the WebDAV write path: a duplicate upload must not be stored twice, and an
// overwrite must keep the previous content as a version instead of deleting it.
const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');
const dedupe = require('../src/dedupe');
const versoes = require('../src/versoes');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-dedupe-upload-'));
const MB = 1024 * 1024;

const put = (port, nome, data) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method: 'PUT', path: '/' + nome, headers: { Authorization: 'Bearer t', 'Content-Length': data.length } }, (res) => {
    res.resume(); res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject);
  req.end(data);
});

(async () => {
  try {
    const index = new IndexStore(path.join(tmp, 'index.json'));
    index.mkdirp('/Docs');
    index.mkdirp('/Copy');
    const vivo = new Map();            // msgId -> bytes still on "Telegram"
    const apagadas = [];               // message ids the orphan cleaner removed
    let proximoId = 1;
    let duplicados = 0;
    let versoesGuardadas = 0;

    const storage = {
      novoEnvio() {
        const chunks = [];
        return {
          escrever: async (b) => { chunks.push(Buffer.from(b)); },
          concluir: async () => {
            const data = Buffer.concat(chunks);
            const id = proximoId++;
            vivo.set(id, data);
            return { msgId: id, size: data.length };
          },
          cancelar() {},
        };
      },
      async deleteMessages(ids) {
        for (const id of [].concat(ids)) { vivo.delete(id); apagadas.push(id); }
      },
    };

    const server = new DriveServer({
      index, storage, token: 't', log: () => {},
      ganchos: {
        dedupeHit: (info) => {
          const hit = dedupe.procurarDuplicado(index, info);
          if (!hit) return null;
          const parts = dedupe.partesCompartilhadas(hit);
          if (!parts) return null;
          duplicados++;
          return { path: hit.path, parts };
        },
        guardarVersao: (node) => { const v = versoes.guardar(index, node.path, node); if (v) versoesGuardadas++; return v; },
      },
    });
    const port = await server.listen(0);

    // ---- 1) two identical files: only one set of messages is stored
    const conteudo = crypto.randomBytes(8 * MB);
    assert.strictEqual(await put(port, 'Docs/original.iso', conteudo), 201);
    assert.strictEqual(vivo.size, 1, 'first upload stored one message');
    const original = index.get('/Docs/original.iso');
    assert.strictEqual(original.size, 8 * MB);

    assert.strictEqual(await put(port, 'Copy/copia.iso', conteudo), 201);
    const copia = index.get('/Copy/copia.iso');
    assert.strictEqual(duplicados, 1, 'the duplicate check ran and matched');
    assert.strictEqual(copia.parts[0].msgId, original.parts[0].msgId, 'the copy points at the existing message');
    assert.strictEqual(copia.parts[0].size, 8 * MB);
    assert.strictEqual(vivo.size, 1, 'the freshly uploaded copy was discarded');
    assert.ok(apagadas.includes(2), 'the duplicate upload was deleted again');
    assert.strictEqual(copia.sha256, original.sha256);
    assert.strictEqual(vivo.get(original.parts[0].msgId).length, 8 * MB, 'the shared message is intact');

    // ---- 2) different content is not deduplicated
    assert.strictEqual(await put(port, 'Copy/outro.iso', crypto.randomBytes(8 * MB)), 201);
    const outro = index.get('/Copy/outro.iso');
    assert.notStrictEqual(outro.parts[0].msgId, original.parts[0].msgId);
    assert.strictEqual(duplicados, 1, 'no false positive');

    // ---- 3) small files skip the check (metadata would cost more than the saving)
    assert.strictEqual(await put(port, 'Docs/nota.txt', Buffer.from('hello')), 201);
    assert.strictEqual(await put(port, 'Copy/nota.txt', Buffer.from('hello')), 201);
    assert.strictEqual(duplicados, 1, 'tiny files are not deduplicated');

    // ---- 4) overwriting keeps the old content as a version
    const antes = index.get('/Docs/original.iso').parts[0].msgId;
    const novoConteudo = crypto.randomBytes(8 * MB);
    assert.strictEqual(await put(port, 'Docs/original.iso', novoConteudo), 204);
    assert.strictEqual(versoesGuardadas, 1, 'the replaced content became a version');
    const depois = index.get('/Docs/original.iso');
    assert.notStrictEqual(depois.parts[0].msgId, antes, 'the file now points at the new message');
    assert.ok(vivo.has(antes), 'the previous version is still on Telegram');
    assert.ok(!apagadas.includes(antes), 'the version message was not deleted as an orphan');
    const lista = versoes.listar(index, '/Docs/original.iso');
    assert.strictEqual(lista.length, 1);
    assert.strictEqual(lista[0].size, 8 * MB);
    assert.strictEqual(vivo.get(lista[0].parts) && true, true);
    assert.ok(index.usedTags().has('tdc:' + antes), 'the version stays owned by the index');

    // ---- 5) restoring brings the old bytes back
    const restaurado = versoes.restaurar(index, '/Docs/original.iso', lista[0].at);
    assert.strictEqual(restaurado.restored, true);
    assert.strictEqual(index.get('/Docs/original.iso').parts[0].msgId, antes);
    assert.ok(server.esquecerPartes, 'the engine can release replaced messages through the server');
    await server.esquecerPartes(restaurado.parts);
    assert.ok(versoes.listar(index, '/Docs/original.iso').length >= 1, 'the newer content is kept as a version too');

    // ---- 6) dedupe waste summary sees the shared pair
    const r = dedupe.resumo(index);
    assert.ok(r.grupos >= 1 && r.arquivos >= 1 && r.bytes >= 8 * MB);

    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log('DEDUPE + VERSIONS OK');
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
})();
