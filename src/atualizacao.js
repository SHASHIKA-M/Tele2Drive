'use strict';
// Looks for a newer GitHub release and decides whether to tell the user about it.
// No Electron here on purpose: the network call is injectable and the rest is pure, so it can be
// tested in plain node (test/test-atualizacao.js).

const https = require('https');

const REPO = 'SHASHIKA-M/Tele2Drive';
const INTERVALO_MS = 60 * 60 * 1000;        // check at most once an hour
const TIMEOUT_MS = 8000;
const URL_PREFIXO = `https://github.com/${REPO}/releases/tag/`;
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const API_RELEASES_URL = `https://api.github.com/repos/${REPO}/releases?per_page=20`;

// "v0.11.0" -> [0, 11, 0]; anything unparseable -> null
function parseVersao(v) {
  const m = String(v == null ? '' : v).trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// -1 when a < b, 0 when equal (or either side unparseable), 1 when a > b
function comparar(a, b) {
  const pa = parseVersao(a);
  const pb = parseVersao(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  }
  return 0;
}

// The cache is only good while it is younger than the interval.
function precisaChecar(cache, agora = Date.now(), intervalo = INTERVALO_MS) {
  const t = Number(cache && cache.checadoEm);
  if (!Number.isFinite(t) || t <= 0) return true;
  return agora - t >= intervalo;
}

// What to show the user: null, or { versao, url } for a release newer than the running one.
// A version the user chose to skip stays hidden until something even newer shows up.
function avaliar({ atual, cache, ignorada, portable = false }) {
  if (!cache || !cache.tag) return null;
  if (comparar(cache.tag, atual) <= 0) return null;
  if (ignorada && comparar(ignorada, cache.tag) >= 0) return null;
  const r = { versao: String(cache.tag).replace(/^v/i, ''), url: cache.url || URL_PREFIXO + cache.tag };
  const asset = portable ? cache.portable : cache.setup;
  if (asset && asset.name && asset.url) { r.downloadUrl = asset.url; r.assetName = asset.name; }
  return r;
}

// GET a JSON document. Follows one redirect (api.github.com does not need it today, but a
// self-hosted mirror might), fails on any non-200 and on timeouts.
function httpJson(url, { timeout = TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const pedido = (alvo, saltos) => {
      const req = https.get(alvo, {
        headers: {
          'User-Agent': 'Tele2Drive-update-check',
          Accept: 'application/vnd.github+json',
        },
        timeout,
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && saltos > 0) {
          res.resume();
          return pedido(res.headers.location, saltos - 1);
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let corpo = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { corpo += c; if (corpo.length > 512 * 1024) req.destroy(new Error('response too large')); });
        res.on('end', () => {
          try { resolve(JSON.parse(corpo)); } catch (e) { reject(new Error('invalid JSON')); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
    };
    pedido(url, 1);
  });
}

// Newest published, non-prerelease release. If GitHub's /latest endpoint returns 404 (for
// example when a repository has no designated latest release), fall back to its published list.
async function buscarRelease({ fetchJson } = {}) {
  const pegar = fetchJson || httpJson;
  let j;
  try { j = await pegar(API_URL); }
  catch (e) {
    if (!/HTTP 404/.test(e.message || '')) throw e;
    const lista = await pegar(API_RELEASES_URL).catch((err) => {
      if (/HTTP 404/.test(err.message || '')) throw new Error('GitHub could not find this project’s published releases. Check the app update repository and internet connection.');
      throw err;
    });
    if (!Array.isArray(lista)) throw new Error('GitHub returned an invalid release list.');
    j = lista.filter((r) => r && !r.draft && !r.prerelease && parseVersao(r.tag_name))
      .sort((a, b) => comparar(b.tag_name, a.tag_name))[0];
  }
  if (!j || typeof j !== 'object') throw new Error('No published Tele2Drive release was found.');
  if (j.draft || j.prerelease) throw new Error('latest release is a draft or prerelease');
  if (!parseVersao(j.tag_name)) throw new Error(`unexpected tag: ${j.tag_name}`);
  const out = { tag: String(j.tag_name), url: j.html_url || URL_PREFIXO + j.tag_name };
  const assets = Array.isArray(j.assets) ? j.assets : [];
  const setup = assets.find((a) => a.name === 'Tele2Drive-Public-Setup.exe');
  const portable = assets.find((a) => a.name === 'Tele2Drive-Public-Portable.exe');
  if (setup && String(setup.browser_download_url || '').startsWith(`https://github.com/${REPO}/releases/download/`)) out.setup = { name: setup.name, url: setup.browser_download_url };
  if (portable && String(portable.browser_download_url || '').startsWith(`https://github.com/${REPO}/releases/download/`)) out.portable = { name: portable.name, url: portable.browser_download_url };
  return out;
}

module.exports = {
  REPO, INTERVALO_MS, API_URL, API_RELEASES_URL, URL_PREFIXO,
  parseVersao, comparar, precisaChecar, avaliar, httpJson, buscarRelease,
};
