'use strict';
// Connection route (proxy) support: secret formats, Telegram links, validation, config round-trip
// and the reachability probe used by the Test button.
const assert = require('assert');
const net = require('net');
const proxy = require('../src/proxy');

const HEX = '0123456789abcdef0123456789abcdef';

(async () => {
  // --- MTProxy secret formats -------------------------------------------------------------
  const plain = proxy.decodeMtproxySecret(HEX);
  assert.strictEqual(plain.secret16.length, 16);
  assert.strictEqual(plain.padded, false);
  assert.strictEqual(plain.fakeTlsDomain, null);
  assert.strictEqual(proxy.decodeMtproxySecret('dd' + HEX).padded, true);
  assert.strictEqual(proxy.normalizeMtproxySecretForGramJs(HEX), HEX);
  assert.strictEqual(proxy.normalizeMtproxySecretForGramJs('dd' + HEX), 'dd' + HEX);

  const fakeTls = 'ee' + HEX + Buffer.from('cdn.example.com', 'utf8').toString('hex');
  const decodedFake = proxy.decodeMtproxySecret(fakeTls);
  assert.strictEqual(decodedFake.fakeTlsDomain, 'cdn.example.com');
  assert.strictEqual(decodedFake.padded, true);
  assert.strictEqual(proxy.normalizeMtproxySecretForGramJs(fakeTls), 'dd' + HEX);
  assert.strictEqual(proxy.usesFakeTls(fakeTls), true);
  assert.strictEqual(proxy.usesFakeTls(HEX), false);

  const base64 = Buffer.from(HEX, 'hex').toString('base64');
  assert.strictEqual(proxy.normalizeMtproxySecretForGramJs(base64), HEX);
  assert.throws(() => proxy.decodeMtproxySecret('zz'), /Invalid MTProto secret/);
  assert.throws(() => proxy.decodeMtproxySecret(''), /required/);

  // --- proxy links ------------------------------------------------------------------------
  const tg = proxy.settingsFromLink(`tg://proxy?server=proxy.example.com&port=443&secret=${HEX}`);
  assert.deepStrictEqual(
    { type: tg.type, host: tg.host, port: tg.port, secret: tg.secret },
    { type: 'mtproxy', host: 'proxy.example.com', port: 443, secret: HEX },
  );
  const web = proxy.settingsFromLink(`https://t.me/proxy?server=1.2.3.4&port=8443&secret=dd${HEX}`);
  assert.strictEqual(web.type, 'mtproxy');
  assert.strictEqual(web.port, 8443);

  const sockLink = proxy.settingsFromLink('tg://socks?server=1.2.3.4&port=1080&user=me&pass=s3cret');
  assert.strictEqual(sockLink.type, 'socks5');
  assert.strictEqual(sockLink.username, 'me');
  assert.strictEqual(sockLink.password, 's3cret');
  const sockUrl = proxy.settingsFromLink('socks5://user:p%40ss@10.0.0.1:1081');
  assert.strictEqual(sockUrl.port, 1081);
  assert.strictEqual(sockUrl.password, 'p@ss');

  assert.throws(() => proxy.settingsFromLink('http://proxy.local:8080'), /HTTP proxies are not supported/);
  assert.throws(() => proxy.settingsFromLink('ftp://proxy.local'), /Unsupported link/);
  assert.throws(() => proxy.settingsFromLink(''), /Paste a proxy link/);
  assert.throws(() => proxy.settingsFromLink('tg://proxy?server=host&port=443'), /must include server, port and secret/);

  // --- validation -------------------------------------------------------------------------
  assert.strictEqual(proxy.validateSettings({ type: 'direct' }), null);
  assert.match(proxy.validateSettings({ type: 'mtproxy', host: '', port: 443, secret: HEX }), /host is required/);
  assert.match(proxy.validateSettings({ type: 'mtproxy', host: 'bad host', port: 443, secret: HEX }), /cannot contain spaces/);
  assert.match(proxy.validateSettings({ type: 'socks5', host: 'h', port: 70000 }), /between 1 and 65535/);
  assert.match(proxy.validateSettings({ type: 'socks5', host: 'h', port: 1080, username: 'a\u0000b' }), /control characters/);
  assert.match(proxy.validateSettings({ type: 'mtproxy', host: 'h', port: 443, secret: 'nope' }), /Invalid MTProto secret/);
  assert.throws(() => proxy.normalizeSettings({ type: 'socks5', host: '', port: 1080 }), /host is required/);

  // --- config round-trip (secrets never travel in the plain object) -----------------------
  const cfg = {};
  const salvo = proxy.toConfig(cfg, { type: 'mtproxy', host: ' proxy.example.com ', port: '443', secret: HEX });
  assert.strictEqual(salvo.host, 'proxy.example.com');
  assert.deepStrictEqual(cfg.proxy, { type: 'mtproxy', host: 'proxy.example.com', port: 443, username: '' });
  assert.strictEqual(cfg.proxySecret, HEX);
  const pub = proxy.publicSettings(cfg);
  assert.strictEqual(pub.hasSecret, true);
  assert.strictEqual(pub.label, 'MTProto · proxy.example.com:443');
  assert.ok(!JSON.stringify(pub).includes(HEX), 'the renderer view must not carry the secret');
  assert.deepStrictEqual(proxy.toGramJs(proxy.fromConfig(cfg)), { ip: 'proxy.example.com', port: 443, MTProxy: true, secret: HEX, timeout: 15 });

  const cfg2 = {};
  proxy.toConfig(cfg2, { type: 'socks5', host: '10.0.0.1', port: 1080, username: 'u', password: 'p' });
  assert.deepStrictEqual(cfg2.proxy, { type: 'socks5', host: '10.0.0.1', port: 1080, username: 'u' });
  assert.strictEqual(cfg2.proxyPassword, 'p');
  const socksGram = proxy.toGramJs(proxy.fromConfig(cfg2));
  assert.strictEqual(socksGram.socksType, 5);
  assert.strictEqual(socksGram.password, 'p');

  // switching back to direct clears the secrets
  proxy.toConfig(cfg2, { type: 'direct' });
  assert.deepStrictEqual(cfg2.proxy, { type: 'direct', host: '', port: 443, username: '' });
  assert.strictEqual(cfg2.proxySecret, '');
  assert.strictEqual(cfg2.proxyPassword, '');
  assert.strictEqual(proxy.fromConfig({}).type, 'direct');
  assert.strictEqual(proxy.describe(proxy.fromConfig({})), 'Direct connection');
  assert.strictEqual(proxy.toGramJs({ type: 'direct' }), undefined);

  // --- reachability probe -----------------------------------------------------------------
  const server = net.createServer((socket) => socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const reachable = await proxy.probeRoute({ type: 'socks5', host: '127.0.0.1', port }, { timeoutMs: 2000 });
  assert.strictEqual(reachable.ok, true);
  assert.ok(reachable.latencyMs >= 0);
  assert.match(reachable.message, /accepted the connection/);
  await new Promise((resolve) => server.close(resolve));

  const closed = await proxy.probeRoute({ type: 'socks5', host: '127.0.0.1', port }, { timeoutMs: 1500 });
  assert.strictEqual(closed.ok, false);
  assert.ok(closed.message.length > 10);

  console.log('OK: proxy secrets, Telegram links, validation, config round-trip and reachability probe');
})();
