'use strict';
// Authenticated client-side encryption (encrypt-then-MAC) and the recovery kit.
// Implemented independently from a behavioural description; no reference source is used.
const assert = require('assert');
const crypto = require('crypto');
const cifra = require('../src/cifra');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

const KEY = crypto.randomBytes(32);
const senha = 'correct horse battery';

ok('file MAC key is derived, not the master key', () => {
  const mk = cifra.chaveMac(KEY);
  assert.strictEqual(mk.length, 32);
  assert.notStrictEqual(mk.toString('hex'), KEY.toString('hex'));
  assert.strictEqual(cifra.chaveMac(KEY).toString('hex'), mk.toString('hex'), 'derivation is deterministic');
  assert.notStrictEqual(cifra.chaveMac(crypto.randomBytes(32)).toString('hex'), mk.toString('hex'));
});

ok('rejects an invalid key length', () => {
  assert.throws(() => cifra.chaveMac(Buffer.alloc(16)), /Invalid encryption key/);
});

ok('upload ciphertext keeps CTR layout and gets a MAC', () => {
  const f = cifra.novoCifrador(KEY);
  const planoA = Buffer.from('the first half ');
  const planoB = Buffer.from('and the second half');
  const a = f.cifrar(planoA);
  const b = f.cifrar(planoB);
  const tag = f.tag();
  assert.strictEqual(Buffer.from(f.iv, 'base64').length, 16);
  assert.strictEqual(a.length + b.length, planoA.length + planoB.length, 'ciphertext length equals plaintext length (range reads unchanged)');

  const claro = Buffer.concat([cifra.aplicarCTR(KEY, f.iv, 0, a), cifra.aplicarCTR(KEY, f.iv, 15, b)]);
  assert.strictEqual(claro.toString(), 'the first half and the second half');

  const ver = cifra.criarMac(KEY);
  ver.update(a); ver.update(b);
  assert.strictEqual(cifra.macConfere(tag, ver.tag()), true);
});

ok('a single flipped byte breaks the MAC', () => {
  const f = cifra.novoCifrador(KEY);
  const ct = f.cifrar(Buffer.from('photos of the trip'));
  const tag = f.tag();
  const adulterado = Buffer.from(ct);
  adulterado[3] ^= 0x01;
  const ver = cifra.criarMac(KEY);
  ver.update(adulterado);
  assert.strictEqual(cifra.macConfere(tag, ver.tag()), false);
});

ok('MAC does not verify under another key', () => {
  const f = cifra.novoCifrador(KEY);
  const ct = f.cifrar(Buffer.from('secret'));
  const tag = f.tag();
  const outro = cifra.criarMac(crypto.randomBytes(32));
  outro.update(ct);
  assert.strictEqual(cifra.macConfere(tag, outro.tag()), false);
});

ok('macConfere refuses empty or malformed tags', () => {
  assert.strictEqual(cifra.macConfere('', ''), false);
  assert.strictEqual(cifra.macConfere(undefined, 'x'), false);
  assert.strictEqual(cifra.macConfere('AAAA', 'AAAA'), true);
});

ok('verificarMac reads the ciphertext in bounded steps', async () => {
  const f = cifra.novoCifrador(KEY);
  const parts = [];
  for (let i = 0; i < 5; i++) parts.push(f.cifrar(Buffer.alloc(1024 * 1024, i)));
  const ct = Buffer.concat(parts);
  const tag = f.tag();
  const pedidos = [];
  const r = await cifra.verificarMac(KEY, { size: ct.length, mac: tag }, async (o, tam) => {
    pedidos.push([o, tam]);
    return ct.subarray(o, o + tam);
  });
  assert.strictEqual(r.estado, 'ok');
  assert.ok(pedidos.length >= 2, 'large files are read in several passes');
  assert.strictEqual(pedidos.reduce((a, p) => a + p[1], 0), ct.length);

  const ruim = await cifra.verificarMac(KEY, { size: ct.length, mac: 'AAAA' }, async (o, tam) => ct.subarray(o, o + tam));
  assert.strictEqual(ruim.estado, 'falhou');
});

ok('verificarMac is honest about legacy files without a MAC', async () => {
  const r = await cifra.verificarMac(KEY, { size: 10 }, async () => assert.fail('must not read'));
  assert.strictEqual(r.estado, 'sem-mac');
});

ok('verificarMac needs the key before reading', async () => {
  await assert.rejects(() => cifra.verificarMac(null, { size: 10, mac: 'AAAA' }, async () => Buffer.alloc(0)), /encrypted/i);
});

ok('recovery kit is the wrapped key and needs the password', () => {
  const { chave, cofre } = cifra.criarCofre(senha);
  const kit = { app: 'Tele2Drive', kind: 'encryption-recovery-kit', version: 1, keyId: cofre.id, wrappedKey: cofre };
  const json = JSON.stringify(kit);
  assert.ok(!json.includes(chave.toString('base64')), 'the kit never stores the master key in clear');
  assert.ok(!json.includes(chave.toString('hex')));
  assert.strictEqual(cifra.abrirCofre(kit.wrappedKey, senha).toString('hex'), chave.toString('hex'));
  assert.throws(() => cifra.abrirCofre(kit.wrappedKey, 'wrong password'), /Wrong encryption password/);
});

ok('key fingerprint changes with the key and not with the password', () => {
  const a = cifra.criarCofre(senha);
  const reembrulhado = cifra.embrulhar(a.chave, 'another password');
  assert.strictEqual(reembrulhado.id, a.cofre.id, 'password change keeps the same key identity');
  assert.notStrictEqual(cifra.idChave(crypto.randomBytes(32)), a.cofre.id);
});

(async () => {
  await cifra.verificarMac(KEY, { size: 0 }, async () => Buffer.alloc(0));
  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
