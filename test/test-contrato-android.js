'use strict';
// Android contract (phase 7): the document, the machine-readable description and the validator must
// agree with the code that actually writes the index.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const contrato = require('../src/contrato-android');
const dedupe = require('../src/dedupe');
const { IndexStore } = require('../src/index-store');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2d-android-'));
const documento = fs.readFileSync(path.join(__dirname, '..', 'docs', 'ANDROID-API.md'), 'utf8');
const exemplo = () => {
  const idx = new IndexStore(path.join(dir, `idx-${n}.json`));
  idx.mkdirp('/Docs');
  idx.putFile('/Docs/report.pdf', { size: 8, parts: [{ msgId: 11, size: 8 }], sha256: 'b'.repeat(64) });
  return idx.toJSON();
};

ok('the contract is versioned and points at its document', () => {
  const c = contrato.descrever();
  assert.strictEqual(c.contrato, contrato.VERSAO_CONTRATO);
  assert.strictEqual(c.documento, 'docs/ANDROID-API.md');
  assert.ok(fs.existsSync(path.join(__dirname, '..', c.documento)));
  assert.strictEqual(c.app, contrato.APP_ID);
  assert.strictEqual(c.versaoIndice, contrato.VERSAO_INDICE);
});

ok('the declared APP_ID and index shape match what IndexStore writes', () => {
  const dados = exemplo();
  assert.strictEqual(dados.app, contrato.APP_ID);
  assert.strictEqual(dados.version, contrato.VERSAO_INDICE);
  assert.ok(Array.isArray(dados.nodes));
  assert.strictEqual(dados.meta && typeof dados.meta, 'object');
});

ok('a real snapshot passes validation, including dedupe and encryption parts', () => {
  const dados = exemplo();
  const r = contrato.validar(dados);
  assert.deepStrictEqual(r, { ok: true, problemas: [] });
  const cripto = exemplo();
  const arquivo = cripto.nodes.find((x) => x.type === 'file');
  arquivo.parts[0].cx = 'iv';
  arquivo.parts[0].mac = Buffer.alloc(32, 7).toString('base64url');
  assert.strictEqual(contrato.validar(cripto).ok, true);
});

ok('the validator names every rule it enforces', () => {
  const casos = [
    [(d) => { d.version = 2; }, /version/],
    [(d) => { delete d.rev; }, /rev/],
    [(d) => { d.nodes = {}; }, /nodes/],
    [(d) => { d.nodes = d.nodes.filter((x) => x.path !== '/'); }, /root folder/],
    [(d) => { d.nodes[1].path = 'Docs'; }, /absolute path/],
    [(d) => { d.nodes.push({ ...d.nodes[1] }); }, /duplicate path/],
    [(d) => { const f = d.nodes.find((x) => x.type === 'file'); f.parts = []; }, /without parts/],
    [(d) => { const f = d.nodes.find((x) => x.type === 'file'); f.parts[0].size = 9; }, /do not add up/],
    [(d) => { const f = d.nodes.find((x) => x.type === 'file'); f.parts[0].msgId = 0; }, /msgId/],
    [(d) => { const f = d.nodes.find((x) => x.type === 'file'); f.size = 8; f.parts[0].size = 3 * 1024 ** 3; f.parts[0].size.toString(); }, /Telegram file limit/],
    [(d) => { const f = d.nodes.find((x) => x.type === 'file'); f.sha256 = 'nope'; }, /64 hex/],
    [(d) => { d.nodes[1].type = 'link'; }, /unknown node type/],
  ];
  for (const [mexer, esperado] of casos) {
    const dados = exemplo();
    mexer(dados);
    const r = contrato.validar(dados);
    assert.strictEqual(r.ok, false, esperado.source);
    assert.ok(r.problemas.some((p) => esperado.test(`${p.caminho} ${p.motivo}`)), `${esperado} not reported: ${JSON.stringify(r.problemas)}`);
  }
});

ok('validation never throws on junk input', () => {
  for (const entrada of [null, undefined, 42, 'x', [], {}, { nodes: [null, 3, {}] }]) {
    const r = contrato.validar(entrada);
    assert.strictEqual(r.ok, false);
    assert.ok(Array.isArray(r.problemas) && r.problemas.length > 0);
  }
});

ok('legacy encrypted parts are flagged, not accepted silently as verified', () => {
  const dados = exemplo();
  const f = dados.nodes.find((x) => x.type === 'file');
  f.parts[0].cx = 'iv-without-mac';
  const r = contrato.validar(dados);
  assert.ok(r.problemas.some((p) => /without MAC/.test(p.motivo)));
  assert.ok(/unauthenticated/.test(documento));
});

ok('the dedupe rule in the document is the one the code applies', () => {
  const c = contrato.descrever();
  assert.strictEqual(c.dedupe.minimoBytes, dedupe.DEDUPE_MIN);
  assert.ok(documento.includes('4 MiB'));
  assert.ok(c.dedupe.layout.includes('size:chat'));
  assert.ok(documento.includes('`size:chat`'));
});

ok('the encryption description matches src/cifra.js', () => {
  const c = contrato.descrever();
  assert.ok(/AES-256-CTR/.test(c.cifra.esquema));
  assert.ok(/HMAC-SHA256/.test(c.cifra.esquema));
  assert.ok(/scrypt/.test(c.cifra.chave));
  assert.strictEqual(typeof contrato.idChave(Buffer.alloc(32, 1)), 'string');
  assert.ok(/HMAC-SHA256/.test(documento) && /AES-256-CTR/.test(documento) && /scrypt/.test(documento));
});

ok('conflict names in the document match the pattern the merge writes', () => {
  const c = contrato.descrever();
  assert.ok(contrato.SUFIXO_CONFLITO.test('/Docs/a (sync conflict 0a1b2c3d).txt'));
  assert.ok(contrato.SUFIXO_CONFLITO.test('/Docs/a (sync conflict 0a1b2c3d 2).txt'));
  assert.ok(!contrato.SUFIXO_CONFLITO.test('/Docs/a.txt'));
  const sync = fs.readFileSync(path.join(__dirname, '..', 'src', 'sync.js'), 'utf8');
  assert.ok(sync.includes('(sync conflict '), 'sync.js must keep writing that suffix');
  assert.deepStrictEqual(c.conflitos.acoes, ['manter-original', 'usar-copia', 'manter-ambos']);
});

ok('the index file name matches telegram.js and the document', () => {
  const telegram = fs.readFileSync(path.join(__dirname, '..', 'src', 'telegram.js'), 'utf8');
  assert.ok(telegram.includes(`INDEX_FILE_NAME = '${contrato.ARQUIVO_INDICE}'`));
  assert.ok(documento.includes(contrato.ARQUIVO_INDICE));
});

ok('every meta key promised in the document is described, and vice versa', () => {
  const c = contrato.descrever();
  for (const chave of c.indice.metaChaves) {
    assert.ok(documento.includes('`' + chave + '`'), `document is missing meta.${chave}`);
    assert.ok(c.indice.metaNotas[chave], `contract is missing a note for meta.${chave}`);
  }
  assert.ok(documento.includes('tele2drive-android-contract.json'), 'the document must name the exported contract file');
});

ok('capabilities state what is required, optional and forbidden', () => {
  const c = contrato.descrever();
  assert.ok(c.capacidades.obrigatorias.some((x) => /512 KiB/.test(x)));
  assert.ok(c.capacidades.opcionais.includes('encryption'));
  assert.ok(c.capacidades.proibidas.some((x) => /without rev/.test(x)));
  assert.ok(/Required of any client/.test(documento) && /Forbidden/.test(documento));
});

ok('the summary is safe to show in the window and the IPC surface is wired', () => {
  const r = contrato.resumo();
  assert.strictEqual(r.contrato, contrato.VERSAO_CONTRATO);
  assert.ok(r.nota.includes('No Android client ships yet'));
  assert.strictEqual(JSON.stringify(r).includes('session'), false);
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  for (const canal of ['androidContract', 'salvarContratoAndroid', 'validarIndice']) {
    assert.ok(main.includes(`ipcMain.handle('${canal}'`), `${canal} missing in main.js`);
    assert.ok(preload.includes(`${canal}:`), `${canal} missing in preload.js`);
  }
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${n} checks passed`);
