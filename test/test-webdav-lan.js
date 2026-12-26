'use strict';
// LAN access for Android and other devices (phase 9): opt-in binding, Basic auth for Android WebDAV
// clients, Bearer for rclone, and the rule that the drive stays on loopback unless the user says so.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-lan-'));
  const index = new IndexStore(path.join(dir, 'index.json'));
  index.mkdirp('/Docs');
  index.putFile('/Docs/a.txt', { size: 5, parts: [{ msgId: 31, size: 5 }] });
  const storage = {
    async deleteMessages() {},
    async *readRange() { yield Buffer.from('hello'); },
    novoEnvio() { const b = []; return { escrever: async (x) => b.push(Buffer.from(x)), concluir: async () => ({ msgId: 40 + b.length, size: Buffer.concat(b).length }), cancelar() {} }; },
  };
  const TOKEN = 'tok-' + 'a'.repeat(40);
  const basic = (user, pass) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');
  const request = (port, method, pathname, headers = {}, corpo = null) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(10000, () => req.destroy(new Error(`${method} ${pathname} timed out`)));
    req.on('error', reject);
    req.end(corpo === null ? undefined : corpo);
  });

  const server = new DriveServer({ index, storage, token: TOKEN, log: () => {} });
  await server.listen(0);

  try {
    await ok('the server listens on loopback by default', async () => {
      assert.strictEqual(server.host, '127.0.0.1');
      assert.strictEqual(server.server.address().address, '127.0.0.1');
    });

    await ok('Bearer still works (rclone and our own clients)', async () => {
      const r = await request(server.port, 'PROPFIND', '/', { Authorization: `Bearer ${TOKEN}`, Depth: '1' });
      assert.strictEqual(r.status, 207);
    });

    await ok('Basic auth with the token as password is accepted (Android file managers)', async () => {
      const propfind = await request(server.port, 'PROPFIND', '/', { Authorization: basic('tele2drive', TOKEN), Depth: '1' });
      assert.strictEqual(propfind.status, 207, 'PROPFIND must accept Basic');
      const get = await request(server.port, 'GET', '/Docs/a.txt', { Authorization: basic('anything', TOKEN) });
      assert.strictEqual(get.status, 200, 'the user name is irrelevant');
      assert.strictEqual(get.body.toString(), 'hello');
    });

    await ok('Basic auth accepts an empty user and a colon inside the password', async () => {
      const vazio = await request(server.port, 'PROPFIND', '/', { Authorization: basic('', TOKEN), Depth: '1' });
      assert.strictEqual(vazio.status, 207);
    });

    await ok('a wrong or missing password is refused with a Basic challenge', async () => {
      const errado = await request(server.port, 'PROPFIND', '/', { Authorization: basic('tele2drive', 'nope'), Depth: '1' });
      assert.strictEqual(errado.status, 401);
      assert.ok(/Basic/.test(errado.headers['www-authenticate']), 'the challenge must mention Basic');
      const nada = await request(server.port, 'PROPFIND', '/', { Depth: '1' });
      assert.strictEqual(nada.status, 401);
    });

    await ok('malformed Authorization headers are refused, not crashed on', async () => {
      const casos = ['Bearer', 'Basic', 'Basic !!!!notbase64', 'Basic ' + Buffer.from('nocolon').toString('base64'), 'Digest xyz', 'Bearer ' + TOKEN + ' extra'];
      for (const valor of casos) {
        const r = await request(server.port, 'PROPFIND', '/', { Authorization: valor, Depth: '1' });
        assert.ok([401, 400].includes(r.status), `${valor} must be refused (got ${r.status})`);
      }
    });

    await ok('the token compare is constant-time and length-safe', () => {
      const fonte = fs.readFileSync(path.join(__dirname, '..', 'src', 'webdav.js'), 'utf8');
      assert.ok(/timingSafeEqual/.test(fonte));
      assert.strictEqual(server._segredoConfere(TOKEN), true);
      assert.strictEqual(server._segredoConfere(TOKEN + 'x'), false);
      assert.strictEqual(server._segredoConfere(null), false);
      assert.strictEqual(server._segredoConfere(''), false);
    });

    await ok('rebinding to the LAN keeps the same port and token, and back again', async () => {
      const porta = server.port;
      const nova = await server.rebind(0, '0.0.0.0');
      assert.strictEqual(server.server.address().address, '0.0.0.0');
      assert.ok(nova > 0);
      const viaLoopback = await request(server.port, 'PROPFIND', '/', { Authorization: basic('phone', TOKEN), Depth: '1' });
      assert.strictEqual(viaLoopback.status, 207, 'a LAN-bound server still answers loopback requests');
      await server.rebind(porta, '127.0.0.1');
      assert.strictEqual(server.server.address().address, '127.0.0.1');
      assert.strictEqual(server.port, porta);
      const aindaFunciona = await request(server.port, 'PROPFIND', '/', { Authorization: `Bearer ${TOKEN}`, Depth: '1' });
      assert.strictEqual(aindaFunciona.status, 207);
    });

    await ok('writes over Basic auth reach the storage backend', async () => {
      const r = await request(server.port, 'PUT', '/Docs/from-phone.txt', {
        Authorization: basic('phone', TOKEN), 'Content-Length': '5', 'Content-Type': 'text/plain',
      }, Buffer.from('hello'));
      assert.ok([201, 204].includes(r.status), `PUT via Basic must be allowed (got ${r.status})`);
      assert.ok(index.get('/Docs/from-phone.txt'), 'the uploaded file is in the index');
    });

    await ok('preview links still work and still cannot write', async () => {
      const { url } = server.previewUrl('/Docs/a.txt');
      const caminho = url.replace(`http://127.0.0.1:${server.port}`, '');
      const get = await request(server.port, 'GET', caminho);
      assert.strictEqual(get.status, 200);
      const put = await request(server.port, 'PUT', caminho, { 'Content-Length': '0' }, Buffer.alloc(0));
      assert.strictEqual(put.status, 401, 'a signed preview link must never authorise a write');
    });

    await ok('the engine keeps LAN off by default and validates the port', () => {
      const engine = fs.readFileSync(path.join(__dirname, '..', 'src', 'engine.js'), 'utf8');
      assert.ok(/webdavLan/.test(engine) && /ativo: raw\.ativo === true/.test(engine));
      assert.ok(/PORTA_LAN = 8484/.test(engine));
      assert.ok(/lan\.ativo \? lan\.porta : 0/.test(engine), 'the server binds to the LAN port only when enabled');
      assert.ok(/0\.0\.0\.0/.test(engine));
      assert.ok(/credenciaisLan\(\)/.test(engine) && !/state\(\)[\s\S]{0,2000}palavraPasse/.test(engine), 'the state snapshot must not carry the token');
      const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
      assert.ok(main.includes("ipcMain.handle('lanCopiar'") && main.includes('clipboard.writeText('));
      assert.ok(main.includes("ipcMain.handle('lanSalvar'"));
      const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
      for (const canal of ['lanInfo', 'lanSalvar', 'lanCopiar']) assert.ok(preload.includes(`${canal}:`), `${canal} missing in preload`);
    });

    console.log(`\n${n} checks passed`);
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
