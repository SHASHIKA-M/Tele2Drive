'use strict';
// Connection route (proxy) support for the Telegram transport.
//
// GramJS talks to Telegram over raw TCP. Where MTProto is blocked, the user can route that
// connection through an MTProto proxy (MTProxy) or a SOCKS5 proxy. GramJS cannot speak HTTP
// CONNECT, so HTTP links are rejected with an explicit message instead of being accepted and
// silently ignored.
//
// Nothing here opens a socket that carries credentials on its own: the module only normalizes,
// validates and describes the route, plus a plain TCP reachability probe for the "Test" button.
const net = require('net');

const TYPES = ['direct', 'mtproxy', 'socks5'];
const DEFAULT_PORTS = { direct: 443, mtproxy: 443, socks5: 1080 };
const SECRET_HEX = /^[0-9a-f]+$/i;
const MAX_HOST = 253;
const MAX_CREDENTIAL = 255;
// Used for the reachability probe on the direct route (Telegram DC4, the same DC a fresh
// session starts on). This says "the network path to Telegram works", not "the account works".
const DIRECT_PROBE = { host: '149.154.167.91', port: 443 };

function defaultPort(type) { return DEFAULT_PORTS[TYPES.includes(type) ? type : 'direct']; }

function limpar(valor) { return typeof valor === 'string' ? valor.trim() : valor == null ? '' : String(valor).trim(); }

function settingsVazias(type = 'direct') {
  return { type: TYPES.includes(type) ? type : 'direct', host: '', port: defaultPort(type), secret: '', username: '', password: '' };
}

function hexParaBuffer(hex) {
  const out = Buffer.alloc(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) out[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  return out;
}

function bufferParaHex(buf) { return Buffer.from(buf).toString('hex'); }

function base64Flexible(texto) {
  const limpo = texto.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  if (!limpo || !/^[A-Za-z0-9+/]+=*$/.test(limpo)) return null;
  const pad = (4 - (limpo.length % 4)) % 4;
  try {
    const buf = Buffer.from(limpo + '='.repeat(pad), 'base64');
    return buf.length ? buf : null;
  } catch { return null; }
}

/**
 * Decodes an MTProxy secret in any of the formats Telegram hands out:
 *  - 32 hex chars / 16 bytes: standard MTProxy
 *  - 34 hex chars starting with `dd` / 17 bytes: random padding
 *  - 36+ hex chars starting with `ee`: Fake-TLS with an SNI domain after the 16-byte secret
 * Base64 (standard or URL-safe) is accepted too, because some proxy links use it.
 */
function decodeMtproxySecret(raw) {
  const texto = limpar(raw);
  if (!texto) throw new Error('MTProto proxy secret is required.');
  let bytes = null;
  if (texto.length >= 32 && texto.length % 2 === 0 && SECRET_HEX.test(texto)) bytes = hexParaBuffer(texto);
  else bytes = base64Flexible(texto);
  if (!bytes || !bytes.length) throw new Error('Invalid MTProto secret: paste the hex secret from the proxy link (32 or 34 characters starting with dd).');

  if (bytes.length === 16) return { secret16: bytes, padded: false, fakeTlsDomain: null };
  if (bytes.length === 17 && bytes[0] === 0xdd) return { secret16: bytes.subarray(1, 17), padded: true, fakeTlsDomain: null };
  if (bytes.length >= 18 && bytes[0] === 0xee) {
    const dominio = bytes.subarray(17).toString('utf8').replace(/\0+$/, '').trim();
    if (!dominio || dominio.length > MAX_HOST || /[\s\x00-\x1f]/.test(dominio)) {
      throw new Error('Invalid MTProto Fake-TLS secret: the SNI domain after the secret is empty or malformed.');
    }
    return { secret16: bytes.subarray(1, 17), padded: true, fakeTlsDomain: dominio };
  }
  throw new Error('Invalid MTProto secret: expected 32 hex characters, 34 starting with dd, or ee + secret + domain.');
}

/**
 * GramJS's MTProxy layer understands the 16-byte secret and the `dd`-padded form, but it does not
 * wrap the socket in TLS. A Fake-TLS (`ee`) proxy therefore gets its padded secret here and the UI
 * warns that the server may reject the non-TLS handshake.
 */
function normalizeMtproxySecretForGramJs(raw) {
  const decoded = decodeMtproxySecret(raw);
  const hex16 = bufferParaHex(decoded.secret16);
  return decoded.padded ? `dd${hex16}` : hex16;
}

/** True when the secret asks for Fake-TLS, which this build cannot provide. */
function usesFakeTls(raw) {
  try { return !!decodeMtproxySecret(raw).fakeTlsDomain; } catch { return false; }
}

function validarHost(host) {
  const h = limpar(host);
  if (!h) return 'Proxy host is required.';
  if (h.length > MAX_HOST) return 'Proxy host is too long.';
  if (/[\s\x00-\x1f]/.test(h)) return 'Proxy host cannot contain spaces or control characters.';
  return null;
}

function validarPorta(port) {
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return 'Proxy port must be a whole number between 1 and 65535.';
  return null;
}

/** Returns a human error message, or null when the settings can be used. */
function validateSettings(settings) {
  const s = settings || {};
  const type = TYPES.includes(s.type) ? s.type : 'direct';
  if (type === 'direct') return null;
  const hostErr = validarHost(s.host);
  if (hostErr) return hostErr;
  const portErr = validarPorta(s.port);
  if (portErr) return portErr;
  if (type === 'mtproxy') {
    try { decodeMtproxySecret(s.secret); } catch (e) { return e.message; }
    return null;
  }
  for (const campo of ['username', 'password']) {
    const v = limpar(s[campo]);
    if (v.length > MAX_CREDENTIAL) return `Proxy ${campo} is too long.`;
    if (/[\x00-\x1f]/.test(v)) return `Proxy ${campo} cannot contain control characters.`;
  }
  return null;
}

/** Canonical, validated settings. Throws instead of returning a half-usable route. */
function normalizeSettings(input) {
  const raw = input || {};
  const type = TYPES.includes(raw.type) ? raw.type : 'direct';
  if (type === 'direct') return settingsVazias('direct');
  const out = settingsVazias(type);
  out.host = limpar(raw.host).replace(/^\[|\]$/g, '');
  out.port = raw.port === '' || raw.port == null ? defaultPort(type) : Number(raw.port);
  if (type === 'mtproxy') {
    out.secret = limpar(raw.secret);
    decodeMtproxySecret(out.secret); // normalized below, so the form can show the padded form
    out.secret = normalizeMtproxySecretForGramJs(out.secret);
  } else {
    out.username = limpar(raw.username);
    out.password = typeof raw.password === 'string' ? raw.password : '';
  }
  const erro = validateSettings(out);
  if (erro) throw new Error(erro);
  return out;
}

function isTgLink(protocolo, hostname, pathname, nome) {
  const alvo = limpar(hostname).toLowerCase();
  const caminho = limpar(pathname).replace(/^\/+/, '').toLowerCase();
  if (protocolo === 'tg:') return alvo === nome;
  if (protocolo === 'https:' || protocolo === 'http:') {
    return (alvo === 't.me' || alvo === 'telegram.me' || alvo === 'telegram.dog') && caminho.startsWith(nome);
  }
  return false;
}

/**
 * Parses the links people are given in restricted networks:
 * `tg://proxy`, `https://t.me/proxy`, `tg://socks`, `https://t.me/socks`, `socks5://` and
 * `socks5h://`. HTTP proxy URLs are refused with an explanation.
 */
function parseLink(raw) {
  const texto = limpar(raw);
  if (!texto) throw new Error('Paste a proxy link to import.');
  let url;
  try { url = new URL(texto); } catch { throw new Error('That is not a valid proxy link.'); }
  const proto = url.protocol.toLowerCase();

  if (isTgLink(proto, url.hostname, url.pathname, 'proxy')) {
    const host = limpar(url.searchParams.get('server'));
    const port = url.searchParams.has('port') ? Number(url.searchParams.get('port')) : 443;
    const secret = limpar(url.searchParams.get('secret'));
    if (!host || !secret) throw new Error('An MTProto proxy link must include server, port and secret.');
    const pendente = { ...settingsVazias('mtproxy'), host, port, secret };
    const erro = validateSettings(pendente);
    if (erro) throw new Error(erro);
    return pendente;
  }

  if (isTgLink(proto, url.hostname, url.pathname, 'socks')) {
    const host = limpar(url.searchParams.get('server'));
    const port = url.searchParams.has('port') ? Number(url.searchParams.get('port')) : 1080;
    if (!host) throw new Error('A SOCKS link must include server and port.');
    const pendente = {
      ...settingsVazias('socks5'), host, port,
      username: limpar(url.searchParams.get('user')), password: limpar(url.searchParams.get('pass')),
    };
    const erro = validateSettings(pendente);
    if (erro) throw new Error(erro);
    return pendente;
  }

  if (proto === 'socks5:' || proto === 'socks5h:' || proto === 'socks:') {
    const host = limpar(url.hostname).replace(/^\[|\]$/g, '');
    const port = url.port ? Number(url.port) : 1080;
    const pendente = {
      ...settingsVazias('socks5'), host, port,
      username: decodeURIComponent(url.username || ''), password: decodeURIComponent(url.password || ''),
    };
    const erro = validateSettings(pendente);
    if (erro) throw new Error(erro);
    return pendente;
  }

  if (proto === 'http:' || proto === 'https:') {
    throw new Error('HTTP proxies are not supported by the Telegram transport in this build. Use an MTProto (tg://proxy) or SOCKS5 (tg://socks) link instead.');
  }
  throw new Error('Unsupported link. Use tg://proxy, t.me/proxy, tg://socks, t.me/socks or socks5://.');
}

/** Parses a link into complete, enabled settings (throws when the link is unusable). */
function settingsFromLink(raw) {
  return normalizeSettings(parseLink(raw));
}

/** Reads the saved route out of an account config (secrets live under their own keys). */
function fromConfig(config) {
  const cfg = config || {};
  const bruto = cfg.proxy && typeof cfg.proxy === 'object' ? cfg.proxy : {};
  const type = TYPES.includes(bruto.type) ? bruto.type : 'direct';
  if (type === 'direct') return settingsVazias('direct');
  return {
    type,
    host: limpar(bruto.host),
    port: Number(bruto.port) || defaultPort(type),
    username: limpar(bruto.username),
    password: typeof cfg.proxyPassword === 'string' ? cfg.proxyPassword : '',
    secret: typeof cfg.proxySecret === 'string' ? cfg.proxySecret : '',
  };
}

/**
 * Writes validated settings into an account config. Secrets are stored under their own top-level
 * keys so the main process can encrypt them with Windows DPAPI like the session string.
 */
function toConfig(config, input) {
  const s = normalizeSettings(input);
  const cfg = config || {};
  cfg.proxy = { type: s.type, host: s.host, port: s.port, username: s.type === 'socks5' ? s.username : '' };
  cfg.proxySecret = s.type === 'mtproxy' ? s.secret : '';
  cfg.proxyPassword = s.type === 'socks5' ? s.password : '';
  return s;
}

/** Renderer-safe view: never carries the secret or the proxy password. */
function publicSettings(config) {
  const s = fromConfig(config);
  return {
    type: s.type,
    host: s.host,
    port: s.port,
    username: s.username,
    hasSecret: !!s.secret,
    hasPassword: !!s.password,
    fakeTls: s.type === 'mtproxy' ? usesFakeTls(s.secret) : false,
    label: describe(s),
  };
}

function describe(settings) {
  const s = settings || {};
  const type = TYPES.includes(s.type) ? s.type : 'direct';
  if (type === 'direct') return 'Direct connection';
  const nome = type === 'mtproxy' ? 'MTProto' : 'SOCKS5';
  if (!s.host) return nome;
  return `${nome} · ${s.host}:${s.port}`;
}

/** GramJS client `proxy` option, or undefined for the direct route. */
function toGramJs(settings) {
  const s = settings || {};
  const type = TYPES.includes(s.type) ? s.type : 'direct';
  if (type === 'direct') return undefined;
  const erro = validateSettings(s);
  if (erro) throw new Error(erro);
  if (type === 'mtproxy') {
    return { ip: s.host, port: Number(s.port), MTProxy: true, secret: normalizeMtproxySecretForGramJs(s.secret), timeout: 15 };
  }
  return {
    ip: s.host,
    port: Number(s.port),
    socksType: 5,
    username: s.username || undefined,
    password: s.password || undefined,
    timeout: 20,
  };
}

function probe(host, port, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const inicio = Date.now();
    let pronto = false;
    const socket = new net.Socket();
    const fim = (resultado) => {
      if (pronto) return;
      pronto = true;
      socket.destroy();
      clearTimeout(timer);
      resolve(resultado);
    };
    const timer = setTimeout(() => fim({ ok: false, latencyMs: Date.now() - inicio, message: `No answer from ${host}:${port} within ${Math.round(timeoutMs / 1000)}s.` }), timeoutMs);
    socket.once('connect', () => fim({ ok: true, latencyMs: Date.now() - inicio, message: `Reached ${host}:${port} in ${Date.now() - inicio} ms.` }));
    socket.once('error', (e) => fim({ ok: false, latencyMs: Date.now() - inicio, message: `Could not reach ${host}:${port} (${e.code || e.message}).` }));
    try { socket.connect(Number(port), host); } catch (e) { fim({ ok: false, latencyMs: Date.now() - inicio, message: `Could not reach ${host}:${port} (${e.message}).` }); }
  });
}

/**
 * Cheap reachability probe for the Test button. It only proves the network path (TCP) works:
 * SOCKS5 credentials and MTProto secrets are verified when Telegram actually connects, which the
 * engine does on top of this when an app key is available.
 */
async function probeRoute(input, { timeoutMs = 8000 } = {}) {
  const s = normalizeSettings(input);
  if (s.type === 'direct') {
    const r = await probe(DIRECT_PROBE.host, DIRECT_PROBE.port, timeoutMs);
    return { ...r, route: 'direct', tcp: r.ok, message: r.ok ? `Telegram is reachable directly (${r.latencyMs} ms).` : `Telegram is not reachable directly: ${r.message}` };
  }
  const r = await probe(s.host, s.port, timeoutMs);
  return {
    ...r, route: s.type, tcp: r.ok,
    message: r.ok
      ? `${describe(s)} accepted the connection (${r.latencyMs} ms).`
      : `The proxy at ${s.host}:${s.port} did not answer: ${r.message}`,
  };
}

module.exports = {
  TYPES, DEFAULT_PORTS, DIRECT_PROBE,
  decodeMtproxySecret, normalizeMtproxySecretForGramJs, usesFakeTls,
  validateSettings, normalizeSettings, parseLink, settingsFromLink,
  fromConfig, toConfig, publicSettings, describe, toGramJs, probe, probeRoute,
  defaultPort, settingsVazias,
};
