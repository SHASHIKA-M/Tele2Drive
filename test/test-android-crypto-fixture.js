'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const cifra = require('../src/cifra');

const text = fs.readFileSync(path.join(__dirname, '../android/app/src/test/resources/desktop-crypto-vector.properties'), 'utf8');
const values = Object.fromEntries(text.trim().split(/\r?\n/).map((line) => {
  const at = line.indexOf('=');
  return [line.slice(0, at), line.slice(at + 1)];
}));
const vault = { v: 1, id: values.keyId, sal: values.salt, iv: values.gcmIv, chave: values.wrappedKey, tag: values.tag };
const key = cifra.abrirCofre(vault, values.password);
assert.ok(key.equals(Buffer.from(values.key, 'base64')), 'Java fixture envelope must open with the Windows client');
const cipher = Buffer.from(values.encrypted, 'base64');
const clear = Buffer.from(values.clear, 'base64');
assert.ok(cifra.aplicarCTR(key, values.ctrIv, 0, cipher).equals(clear), 'fixture AES-CTR bytes must decrypt in the desktop client');
for (const offset of [1, 5, 15, 16, 17, 31, 32, 47, 48, 63]) {
  assert.ok(cifra.aplicarCTR(key, values.ctrIv, offset, cipher.subarray(offset, offset + 17))
    .equals(clear.subarray(offset, offset + 17)), `random-access offset ${offset} must match`);
}
console.log('OK: Android/Windows shared key-vault and AES-CTR interoperability fixture');
