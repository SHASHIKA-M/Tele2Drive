'use strict';
// SHA-256 duplicate detection and file version history (Drive upgrade phase 3).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { IndexStore } = require('../src/index-store');
const dedupe = require('../src/dedupe');
const versoes = require('../src/versoes');

let n = 0;
const pendentes = [];
// A step may return a promise (async file hashing); it is awaited before the temp folder is removed,
// otherwise a late write/open races the cleanup and shows up as an unhandled rejection.
const ok = (name, fn) => {
  const r = fn();
  n++;
  console.log(`ok ${n} - ${name}`);
  if (r && typeof r.then === 'function') pendentes.push(r);
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2d-dedupe-'));
const novoIndice = (nome) => {
  const idx = new IndexStore(path.join(dir, nome + '.json'));
  idx.mkdirp('/Docs');
  return idx;
};
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const partes = (size, msgIds, chat) => msgIds.map((id) => ({ msgId: id, size, ...(chat ? { chat } : {}) }));
const MB = 1024 * 1024;

ok('index exposes the SHA-256 of a stored file', () => {
  const idx = novoIndice('a');
  idx.putFile('/Docs/report.pdf', { size: 8 * MB, parts: partes(8 * MB, [11]), sha256: sha('report') });
  assert.strictEqual(idx.get('/Docs/report.pdf').sha256, sha('report'));
});

ok('a second copy of the same content is found', () => {
  const idx = novoIndice('b');
  const h = sha('same bytes');
  idx.putFile('/Docs/one.bin', { size: 8 * MB, parts: partes(8 * MB, [11]), sha256: h });
  const hit = dedupe.procurarDuplicado(idx, { sha256: h, size: 8 * MB, exceto: '/Docs/two.bin' });
  assert.ok(hit, 'duplicate found');
  assert.strictEqual(hit.path, '/Docs/one.bin');
});

ok('never matches the file being written', () => {
  const idx = novoIndice('c');
  const h = sha('self');
  idx.putFile('/Docs/one.bin', { size: 8 * MB, parts: partes(8 * MB, [11]), sha256: h });
  assert.strictEqual(dedupe.procurarDuplicado(idx, { sha256: h, size: 8 * MB, exceto: '/Docs/ONE.bin' }), null);
});

ok('different size, hash or tiny files are not duplicates', () => {
  const idx = novoIndice('d');
  const h = sha('x');
  idx.putFile('/Docs/one.bin', { size: 8 * MB, parts: partes(8 * MB, [11]), sha256: h });
  assert.strictEqual(dedupe.procurarDuplicado(idx, { sha256: h, size: 9 * MB }), null, 'size must match');
  assert.strictEqual(dedupe.procurarDuplicado(idx, { sha256: sha('y'), size: 8 * MB }), null, 'hash must match');
  assert.strictEqual(dedupe.procurarDuplicado(idx, { sha256: h, size: 1024 }), null, 'too small to be worth it');
  assert.strictEqual(dedupe.procurarDuplicado(idx, { sha256: 'nope', size: 8 * MB }), null);
});

ok('files in the trash and legacy files without a hash are ignored', () => {
  const idx = novoIndice('e');
  const h = sha('legacy');
  idx.putFile('/Docs/old.bin', { size: 8 * MB, parts: partes(8 * MB, [11]) }); // no sha256
  assert.strictEqual(dedupe.procurarDuplicado(idx, { sha256: h, size: 8 * MB }), null);
  idx.putFile('/Docs/broken.bin', { size: 8 * MB, parts: [{ msgId: 'nope', size: 8 * MB }], sha256: h });
  assert.strictEqual(dedupe.procurarDuplicado(idx, { sha256: h, size: 8 * MB }), null, 'parts must be usable');
});

ok('shared parts are copies, so the two files stay independent', () => {
  const idx = novoIndice('f');
  const h = sha('copy');
  idx.putFile('/Docs/one.bin', { size: 8 * MB, parts: partes(8 * MB, [11], { type: 'channel', id: '9', hash: '1' }), sha256: h });
  const hit = dedupe.procurarDuplicado(idx, { sha256: h, size: 8 * MB, exceto: '/Copy/one.bin' });
  const copiadas = dedupe.partesCompartilhadas(hit);
  idx.mkdirp('/Copy');
  idx.putFile('/Copy/one.bin', { size: 8 * MB, parts: copiadas, sha256: h });
  copiadas[0].msgId = 999;
  assert.strictEqual(idx.get('/Docs/one.bin').parts[0].msgId, 11, 'the original is untouched');
  assert.strictEqual(idx.get('/Copy/one.bin').parts[0].msgId, 11, 'the copy keeps the shared message');
  assert.strictEqual(idx.get('/Copy/one.bin').parts[0].chat.id, '9');
});

ok('part layout compares split and location, not message ids', () => {
  const a = partes(4 * MB, [1, 2]);
  const b = partes(4 * MB, [7, 8]);
  assert.strictEqual(dedupe.mesmasPartes(a, b), true, 'same split in the same chat is the same layout');
  assert.strictEqual(dedupe.mesmasPartes(a, [a[0]]), false, 'a different number of parts is not');
  assert.strictEqual(dedupe.mesmasPartes(a, partes(3 * MB, [1, 2])), false, 'a different part size is not');
  assert.strictEqual(dedupe.mesmasPartes(a, partes(4 * MB, [1, 2], { type: 'channel', id: '5', hash: '0' })), false, 'another channel is not');
});

ok('waste summary counts duplicate groups', () => {
  const idx = novoIndice('g');
  const h = sha('dup');
  idx.putFile('/Docs/a.bin', { size: 8 * MB, parts: partes(8 * MB, [1]), sha256: h });
  idx.putFile('/Docs/b.bin', { size: 8 * MB, parts: partes(8 * MB, [2]), sha256: h });
  idx.putFile('/Docs/c.bin', { size: 8 * MB, parts: partes(8 * MB, [3]), sha256: h });
  const r = dedupe.resumo(idx);
  assert.deepStrictEqual({ grupos: r.grupos, arquivos: r.arquivos, bytes: r.bytes }, { grupos: 1, arquivos: 2, bytes: 16 * MB });
});

ok('hashing a local file matches the upload hash', () => {
  const p = path.join(dir, 'sample.bin');
  fs.writeFileSync(p, 'hello dedupe');
  return dedupe.hashDeArquivo(p).then((h) => assert.strictEqual(h, sha('hello dedupe')));
});

ok('overwriting a file stores the previous content as a version', () => {
  const idx = novoIndice('h');
  idx.putFile('/Docs/report.pdf', { size: 2 * MB, parts: partes(2 * MB, [21]), sha256: sha('v1') });
  const v = versoes.guardar(idx, '/Docs/report.pdf', idx.get('/Docs/report.pdf'));
  assert.ok(v && v.at);
  idx.putFile('/Docs/report.pdf', { size: 3 * MB, parts: partes(3 * MB, [22]), sha256: sha('v2') });
  const lista = versoes.listar(idx, '/docs/REPORT.pdf');
  assert.strictEqual(lista.length, 1);
  assert.strictEqual(lista[0].size, 2 * MB);
  assert.strictEqual(lista[0].parts, 1);
});

ok('rewriting identical bytes does not create a version', () => {
  const idx = novoIndice('i');
  idx.putFile('/Docs/same.txt', { size: 8 * MB, parts: partes(8 * MB, [31]), sha256: sha('same') });
  assert.ok(versoes.guardar(idx, '/Docs/same.txt', idx.get('/Docs/same.txt')));
  idx.putFile('/Docs/same.txt', { size: 8 * MB, parts: partes(8 * MB, [32]), sha256: sha('same') });
  assert.strictEqual(versoes.guardar(idx, '/Docs/same.txt', idx.get('/Docs/same.txt')), null);
});

ok('retention keeps only the newest versions', () => {
  const idx = novoIndice('j');
  idx.putFile('/Docs/keep.bin', { size: MB, parts: partes(MB, [41]), sha256: sha('0') });
  for (let i = 1; i <= 6; i++) {
    idx.putFile('/Docs/keep.bin', { size: MB, parts: partes(MB, [40 + i * 10]), sha256: sha('v' + i) });
    versoes.guardar(idx, '/Docs/keep.bin', idx.get('/Docs/keep.bin'), { max: 3, now: () => 1000 + i });
  }
  const lista = versoes.listar(idx, '/Docs/keep.bin');
  assert.strictEqual(lista.length, 3);
  assert.strictEqual(lista[0].sha256, sha('v6'), 'newest first');
  assert.strictEqual(lista[2].sha256, sha('v4'));
});

ok('version messages stay owned, so the orphan cleaner keeps them', () => {
  const idx = novoIndice('k');
  idx.putFile('/Docs/keep.bin', { size: MB, parts: partes(MB, [51]), sha256: sha('a') });
  versoes.guardar(idx, '/Docs/keep.bin', idx.get('/Docs/keep.bin'));
  idx.putFile('/Docs/keep.bin', { size: MB, parts: partes(MB, [52]), sha256: sha('b') });
  assert.ok(idx.usedTags().has('tdc:51'), 'version part is still in use');
  assert.ok(idx.usedTags().has('tdc:52'), 'current content is in use');
  const partesApagadas = versoes.apagar(idx, '/Docs/keep.bin', versoes.listar(idx, '/Docs/keep.bin')[0].at);
  assert.strictEqual(partesApagadas.length, 1);
  assert.ok(!idx.usedTags().has('tdc:51'), 'dropped version releases the message');
  assert.ok(idx.usedTags().has('tdc:52'), 'the current file is untouched');
});

ok('restoring a version swaps the content and keeps the replaced one', () => {
  const idx = novoIndice('l');
  idx.putFile('/Docs/doc.txt', { size: 2 * MB, parts: partes(2 * MB, [61]), sha256: sha('old') });
  versoes.guardar(idx, '/Docs/doc.txt', idx.get('/Docs/doc.txt'), { now: () => 500 });
  idx.putFile('/Docs/doc.txt', { size: 5 * MB, parts: partes(5 * MB, [62]), sha256: sha('new') });
  const r = versoes.restaurar(idx, '/Docs/doc.txt', 500, { now: () => 900 });
  assert.strictEqual(r.restored, true);
  assert.strictEqual(idx.get('/Docs/doc.txt').size, 2 * MB);
  assert.strictEqual(idx.get('/Docs/doc.txt').parts[0].msgId, 61);
  assert.strictEqual(idx.get('/Docs/doc.txt').sha256, sha('old'));
  const lista = versoes.listar(idx, '/Docs/doc.txt');
  assert.strictEqual(lista.length, 1, 'the replaced content became a version');
  assert.strictEqual(lista[0].sha256, sha('new'));
});

ok('restoring an unknown version fails clearly', () => {
  const idx = novoIndice('m');
  idx.putFile('/Docs/doc.txt', { size: MB, parts: partes(MB, [71]), sha256: sha('x') });
  assert.throws(() => versoes.restaurar(idx, '/Docs/doc.txt', 12345), /no longer available/);
});

ok('summary reports paths, count and bytes', () => {
  const idx = novoIndice('n');
  idx.putFile('/Docs/a.bin', { size: 2 * MB, parts: partes(2 * MB, [81]), sha256: sha('a1') });
  versoes.guardar(idx, '/Docs/a.bin', idx.get('/Docs/a.bin'));
  idx.putFile('/Docs/b.bin', { size: 3 * MB, parts: partes(3 * MB, [82]), sha256: sha('b1') });
  versoes.guardar(idx, '/Docs/b.bin', idx.get('/Docs/b.bin'));
  const r = versoes.resumo(idx);
  assert.deepStrictEqual({ caminhos: r.caminhos, versoes: r.versoes, bytes: r.bytes }, { caminhos: 2, versoes: 2, bytes: 5 * MB });
  assert.strictEqual(versoes.todasAsPartes(idx).length, 2);
});

ok('the whole budget is respected across files', () => {
  const idx = novoIndice('o');
  for (let i = 0; i < 4; i++) {
    idx.putFile(`/Docs/f${i}.bin`, { size: 4 * MB, parts: partes(4 * MB, [90 + i]), sha256: sha('f' + i) });
    versoes.guardar(idx, `/Docs/f${i}.bin`, idx.get(`/Docs/f${i}.bin`), { orcamento: 8 * MB, now: () => 100 + i });
  }
  const r = versoes.resumo(idx);
  assert.ok(r.bytes <= 8 * MB, `kept ${r.bytes} bytes`);
  assert.ok(r.versoes < 4, 'oldest versions were pruned');
});

ok('a hard cap on paths protects the metadata', () => {
  const idx = novoIndice('p');
  for (let i = 0; i < 4; i++) {
    idx.putFile(`/Docs/p${i}.bin`, { size: MB, parts: partes(MB, [120 + i]), sha256: sha('p' + i) });
    versoes.guardar(idx, `/Docs/p${i}.bin`, idx.get(`/Docs/p${i}.bin`), { now: () => 10 + i });
  }
  assert.ok(Object.keys(idx.meta.versoes).length <= 5000);
});

Promise.all(pendentes).then(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${n} checks passed`);
}).catch((e) => { console.error(e); process.exit(1); });
