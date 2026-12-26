'use strict';
// Phase 4 building blocks: upload checkpoints, folder backup planning, watcher coalescing, remote sync.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Checkpoints, bytesJaEnviados } = require('../src/checkpoints');
const backup = require('../src/backup');
const { Vigia } = require('../src/vigia');
const remoto = require('../src/sync-remoto');
const { IndexStore } = require('../src/index-store');

let n = 0;
const pendentes = [];
const ok = (name, fn) => { const id = ++n; const r = fn(); if (r && typeof r.then === 'function') pendentes.push(r.then(() => console.log(`ok ${id} - ${name}`))); else console.log(`ok ${id} - ${name}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't2d-p4-'));
const MB = 1024 * 1024;

// ---------------- checkpoints ----------------
ok('a checkpoint survives a restart and reports what is left', () => {
  const file = path.join(tmp, 'cp.json');
  const cp = new Checkpoints(file, { now: () => 1000 });
  cp.iniciar({ destino: '/Docs/big.iso', origem: 'C:\\big.iso', tamanho: 40 * MB, sha256: 'a'.repeat(64), fileId: '777', partes: 3 });
  const deNovo = new Checkpoints(file, { now: () => 2000 });
  const achado = deNovo.buscar('/Docs/big.iso', { tamanho: 40 * MB, sha256: 'a'.repeat(64) });
  assert.ok(achado);
  assert.strictEqual(achado.fileId, '777');
  assert.strictEqual(achado.partes, 3);
  assert.strictEqual(bytesJaEnviados(3, 512 * 1024), 3 * 512 * 1024);
});

ok('a checkpoint is refused for different content or size', () => {
  const cp = new Checkpoints(path.join(tmp, 'cp2.json'));
  cp.iniciar({ destino: '/a.bin', tamanho: 10 * MB, sha256: 'b'.repeat(64), fileId: '1', partes: 2 });
  assert.strictEqual(cp.buscar('/a.bin', { tamanho: 11 * MB, sha256: 'b'.repeat(64) }), null);
  assert.strictEqual(cp.buscar('/a.bin', { tamanho: 10 * MB, sha256: 'c'.repeat(64) }), null);
  assert.ok(cp.buscar('/a.bin', { tamanho: 10 * MB, sha256: 'b'.repeat(64) }));
});

ok('finishing an upload drops its checkpoint; stale entries expire', () => {
  let agora = 0;
  const cp = new Checkpoints(path.join(tmp, 'cp3.json'), { now: () => agora, validade: 1000 });
  cp.iniciar({ destino: '/x', tamanho: 1, sha256: 'd'.repeat(64), fileId: '9', partes: 1 });
  assert.ok(cp.concluir('/x'));
  assert.strictEqual(cp.buscar('/x'), null);
  agora = 10;
  cp.iniciar({ destino: '/y', tamanho: 1, sha256: 'e'.repeat(64), fileId: '8', partes: 1 });
  agora = 5000;
  assert.strictEqual(new Checkpoints(path.join(tmp, 'cp3.json'), { now: () => agora, validade: 1000 }).buscar('/y'), null);
});

// ---------------- backup planning ----------------
ok('plan detects new, changed and removed files', () => {
  const manifesto = { arquivos: {
    'a.txt': { size: 10, mtime: 100 },
    'b.txt': { size: 20, mtime: 200 },
    'c.txt': { size: 30, mtime: 300 },
  } };
  const arquivos = [
    { rel: 'a.txt', size: 10, mtime: 100 },   // unchanged
    { rel: 'b.txt', size: 21, mtime: 201 },   // changed
    { rel: 'novo.txt', size: 5, mtime: 400 }, // new
  ];
  const p = backup.plano(manifesto, arquivos, { destinoRaiz: '/Backup' });
  assert.deepStrictEqual(p.inserir.map((x) => x.rel), ['novo.txt']);
  assert.deepStrictEqual(p.atualizar.map((x) => x.rel), ['b.txt']);
  assert.deepStrictEqual(p.apagar.map((x) => x.rel), ['c.txt']);
  assert.deepStrictEqual(p.iguais.map((x) => x.rel), ['a.txt']);
  assert.strictEqual(p.inserir[0].destino, '/Backup/novo.txt');
  const r = backup.resumo(p);
  assert.deepStrictEqual({ n: r.novos, a: r.alterados, r: r.removidos, b: r.bytesNovos }, { n: 1, a: 1, r: 1, b: 26 });
});

ok('a file with the same size but a moved mtime is unchanged when the hash matches', () => {
  const manifesto = { arquivos: { 'same.bin': { size: 100, mtime: 1, sha256: 'f'.repeat(64) } } };
  const p = backup.plano(manifesto, [{ rel: 'same.bin', size: 100, mtime: 99, sha256: 'f'.repeat(64) }]);
  assert.strictEqual(p.atualizar.length, 0);
  assert.strictEqual(p.iguais.length, 1);
});

ok('junk is ignored before it wastes a slot or an upload', () => {
  for (const rel of ['Thumbs.db', 'a/b.tmp', 'x/~$doc.docx', 'proj/.git/config', 'node_modules/p/index.js', 'file.swp', 'big.bin']) {
    const esperado = rel !== 'big.bin';
    assert.strictEqual(backup.ignorar(rel, { tamanho: rel === 'big.bin' ? 3 : 1, limitePorArquivo: MB }), esperado, rel);
  }
});

ok('walking a folder honours the ignore rules', async () => {
  const raiz = path.join(tmp, 'pasta');
  fs.mkdirSync(path.join(raiz, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(raiz, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(raiz, 'ok.txt'), 'hello');
  fs.writeFileSync(path.join(raiz, 'sub', 'ok2.txt'), 'world');
  fs.writeFileSync(path.join(raiz, 'Thumbs.db'), 'x');
  fs.writeFileSync(path.join(raiz, 'node_modules', 'x.js'), 'x');
  return backup.lerPasta(raiz).then((lista) => {
    assert.deepStrictEqual(lista.map((x) => x.rel).sort(), ['ok.txt', 'sub/ok2.txt']);
    assert.strictEqual(lista[0].size, 5);
  });
});

ok('the manifest keeps hashes it already knows and records the run', () => {
  const anterior = { arquivos: { 'a.txt': { size: 10, mtime: 100, sha256: 'a'.repeat(64) } } };
  const m = backup.novoManifesto({ raiz: 'C:/Docs', destinoRaiz: '/Backup/Docs', anterior, arquivos: [{ rel: 'a.txt', size: 10, mtime: 100 }, { rel: 'b.txt', size: 4, mtime: 500 }], agora: () => 42 });
  assert.strictEqual(m.atualizadoEm, 42);
  assert.strictEqual(m.arquivos['a.txt'].sha256, 'a'.repeat(64));
  assert.strictEqual(m.arquivos['b.txt'].sha256, null);
});

ok('restore preview lists files missing locally', () => {
  const manifesto = { arquivos: { 'a.txt': { size: 10 } } };
  const nodes = [
    { path: '/Backup/Docs/a.txt', type: 'file', size: 10 },
    { path: '/Backup/Docs/b.txt', type: 'file', size: 20 },
    { path: '/Backup/Other/c.txt', type: 'file', size: 30 },
  ];
  const r = backup.planoRestauro(manifesto, nodes, { destinoRaiz: '/Backup/Docs' });
  assert.deepStrictEqual(r.faltando.map((x) => x.rel), ['b.txt']);
});

// ---------------- watcher ----------------
ok('watcher coalesces bursts into one run', () => {
  let agora = 0;
  const corridas = [];
  const v = new Vigia({ agora: () => agora, aoMudar: (e) => corridas.push(e) });
  v.raiz = path.resolve('/tmp/proj');
  assert.strictEqual(v.aplicarEvento('change', 'a.txt'), true);
  agora = 500; assert.strictEqual(v.aplicarEvento('change', 'b.txt'), true);
  assert.strictEqual(corridas.length, 0, 'nothing runs inside the debounce window');
  v._disparar();
  assert.strictEqual(corridas.length, 1);
  assert.deepStrictEqual(corridas[0].arquivos.sort(), ['a.txt', 'b.txt']);
  v.parar();
});

ok('watcher ignores junk and paths outside the folder', () => {
  const corridas = [];
  const v = new Vigia({ agora: () => 0, aoMudar: (e) => corridas.push(e) });
  v.raiz = path.resolve('/tmp/proj');
  assert.strictEqual(v.aplicarEvento('change', 'Thumbs.db'), false);
  assert.strictEqual(v.aplicarEvento('change', 'sub/x.tmp'), false);
  assert.strictEqual(v.aplicarEvento('change', '../fora.txt'), false);
  assert.strictEqual(v.arquivos.size, 0);
  v.parar();
});

ok('watcher reports when the platform cannot watch', () => {
  const v = new Vigia({ fsWatch: null });
  assert.strictEqual(v.iniciar('/tmp'), false);
  assert.match(v.erro, /not available/);
  const w = new Vigia({ fsWatch: () => ({ close() {} }) });
  assert.strictEqual(w.iniciar('/tmp'), true);
  assert.strictEqual(w.info().ativo, true);
  w.parar();
  assert.strictEqual(w.info().ativo, false);
});

// ---------------- remote sync ----------------
ok('remote decision: pull only when the channel has something new', () => {
  const agora = 10_000_000;
  assert.strictEqual(remoto.decidir({ remoto: null }).acao, 'nada');
  assert.strictEqual(remoto.decidir({ remoto: { msgId: 5, igual: true } }).motivo, 'up-to-date');
  assert.strictEqual(remoto.decidir({ remoto: { msgId: 4, data: { rev: 9 } }, msgLocal: 5 }).motivo, 'older-than-known');
  assert.strictEqual(remoto.decidir({ remoto: { msgId: 9, data: { rev: 9 } }, msgLocal: 5, revLocal: 3, agora }).acao, 'puxar');
  assert.strictEqual(remoto.decidir({ remoto: { msgId: 9, data: { rev: 9 } }, msgLocal: 5, ultimaBusca: agora - 1000, intervaloMs: 60000, agora }).acao, 'adiar');
});

ok('conflict: keeping both just forgets the entry', () => {
  const index = new IndexStore(path.join(tmp, 'i1.json'));
  index.mkdirp('/Docs');
  index.putFile('/Docs/a.txt', { size: 10, parts: [{ msgId: 1, size: 10 }], sha256: 'a'.repeat(64) });
  index.putFile('/Docs/a (sync conflict ab).txt', { size: 12, parts: [{ msgId: 2, size: 12 }], sha256: 'b'.repeat(64) });
  index.meta.syncConflicts = [{ original: '/Docs/a.txt', copy: '/Docs/a (sync conflict ab).txt' }];
  const r = remoto.resolver(index, index.meta.syncConflicts[0], 'manter-ambos');
  assert.strictEqual(r.apagadas.length, 0);
  assert.ok(index.get('/Docs/a.txt') && index.get('/Docs/a (sync conflict ab).txt'));
  assert.strictEqual(remoto.conflitos(index).length, 0);
});

ok('conflict: keeping the original releases the copy', () => {
  const index = new IndexStore(path.join(tmp, 'i2.json'));
  index.mkdirp('/Docs');
  index.putFile('/Docs/a.txt', { size: 10, parts: [{ msgId: 1, size: 10 }], sha256: 'a'.repeat(64) });
  index.putFile('/Docs/a (sync conflict ab).txt', { size: 12, parts: [{ msgId: 2, size: 12 }], sha256: 'b'.repeat(64) });
  index.meta.syncConflicts = [{ original: '/Docs/a.txt', copy: '/Docs/a (sync conflict ab).txt' }];
  const r = remoto.resolver(index, index.meta.syncConflicts[0], 'manter-original');
  assert.strictEqual(index.get('/Docs/a (sync conflict ab).txt'), null);
  assert.deepStrictEqual(r.apagadas.map((p) => p.msgId), [2]);
  assert.strictEqual(index.get('/Docs/a.txt').parts[0].msgId, 1);
});

ok('conflict: using the copy swaps content and keeps a version', () => {
  const index = new IndexStore(path.join(tmp, 'i3.json'));
  index.mkdirp('/Docs');
  index.putFile('/Docs/a.txt', { size: 10, parts: [{ msgId: 1, size: 10 }], sha256: 'a'.repeat(64) });
  index.putFile('/Docs/a (sync conflict ab).txt', { size: 12, parts: [{ msgId: 2, size: 12, chat: { type: 'channel', id: '5', hash: '0' } }], sha256: 'b'.repeat(64) });
  index.meta.syncConflicts = [{ original: '/Docs/a.txt', copy: '/Docs/a (sync conflict ab).txt' }];
  const guardadas = [];
  const r = remoto.resolver(index, index.meta.syncConflicts[0], 'usar-copia', { guardarVersao: (node) => guardadas.push(node.path), agora: () => 500 });
  assert.strictEqual(r.restaurado, true);
  const node = index.get('/Docs/a.txt');
  assert.strictEqual(node.size, 12);
  assert.strictEqual(node.parts[0].msgId, 2);
  assert.strictEqual(node.parts[0].chat.id, '5');
  assert.strictEqual(node.sha256, 'b'.repeat(64));
  assert.strictEqual(index.get('/Docs/a (sync conflict ab).txt'), null);
  assert.deepStrictEqual(guardadas, ['/Docs/a.txt']);
  assert.strictEqual(remoto.conflitos(index).length, 0);
});

ok('an unknown resolution or a vanished copy fails clearly', () => {
  const index = new IndexStore(path.join(tmp, 'i4.json'));
  index.mkdirp('/Docs');
  index.putFile('/Docs/a.txt', { size: 1, parts: [{ msgId: 1, size: 1 }], sha256: 'a'.repeat(64) });
  assert.throws(() => remoto.resolver(index, { original: '/Docs/a.txt', copy: '/Docs/none.txt' }, 'manter-ambos'), /gone/);
  assert.throws(() => remoto.resolver(index, null, 'manter-ambos'), /Unknown sync conflict/);
});

(async () => {
  await Promise.all(pendentes);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
