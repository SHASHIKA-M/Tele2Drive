'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { IndexStore } = require('../src/index-store');
const { DriveServer } = require('../src/webdav');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-webdav-range-'));
  const index = new IndexStore(path.join(dir, 'index.json'));
  index.mkdirp('/sets');
  index.putFile('/sets/multi.bin', { size: 16, parts: [{ msgId: 1, size: 8 }, { msgId: 2, size: 8 }] });
  index.putFile('/sets/movie.mp4', { size: 8, parts: [{ msgId: 11, size: 8 }], mtime: 1600000000000, sha256: 'a'.repeat(64) });
  index.putFile('/sets/hold.mp4', { size: 8, parts: [{ msgId: 9, size: 8 }], mtime: 1600000000000 });
  index.putFile('/sets/cached.mp4', { size: 8, parts: [{ msgId: 12, size: 8 }], mtime: 1600000000000 });
  index.putFile('/sets/report.pdf', { size: 6, parts: [{ msgId: 10, size: 6 }], mtime: 1600000000000 });
  const reads = [], deleted = [];
  let releaseSlowRead, slowReadStarted;
  const slowStarted = new Promise((resolve) => { slowReadStarted = resolve; });
  const storage = {
    async deleteMessages(ids) { deleted.push(...ids); },
    async *readRange(part, start, end, { onRemoteChunk, onCacheEvent, onServedChunk } = {}) {
      reads.push({ id: part.msgId, start, end });
      if (part.msgId === 9) { slowReadStarted(); await new Promise((resolve) => { releaseSlowRead = resolve; }); }
      const base = part.msgId === 1 ? 0 : 100;
      const chunk = Buffer.from(Array.from({ length: end - start + 1 }, (_, i) => base + start + i));
      const fromCache = part.msgId === 12;
      onCacheEvent?.(fromCache ? 'hit' : 'miss');
      if (!fromCache) onRemoteChunk?.(chunk.length);
      onServedChunk?.({ offset: start, bytes: chunk.length, fromCache });
      yield chunk;
    },
  };
  const server = new DriveServer({ index, storage, token: 'range-test' });
  const port = await server.listen(0);
  const request = (method, pathname, extraHeaders = {}) => new Promise((resolve, reject) => {
    const headers = { Authorization: 'Bearer range-test', ...extraHeaders };
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  const get = (range) => request('GET', '/sets/multi.bin', range ? { Range: range } : {});
  try {
    const crossVolume = await get('bytes=6-10');
    assert.strictEqual(crossVolume.status, 206);
    assert.strictEqual(crossVolume.headers['content-range'], 'bytes 6-10/16');
    assert.deepStrictEqual([...crossVolume.body], [6, 7, 100, 101, 102]);
    assert.deepStrictEqual(reads.slice(0, 2), [{ id: 1, start: 6, end: 7 }, { id: 2, start: 0, end: 2 }]);

    const [a, b] = await Promise.all([get('bytes=3-5'), get('bytes=3-5')]);
    assert.deepStrictEqual(a.body, b.body, 'simultaneous WebDAV clients receive consistent random ranges');
    const suffix = await get('bytes=-3');
    assert.strictEqual(suffix.status, 206);
    assert.deepStrictEqual([...suffix.body], [105, 106, 107]);
    assert.strictEqual((await get('bytes=0-1,4-5')).status, 416, 'unsupported multipart byte ranges are rejected rather than misparsed');
    const performance = server.readPerformanceStats();
    assert.strictEqual(performance.remoteBytes, 14, 'remote byte totals reflect only delivered chunks');
    assert.strictEqual(performance.activeReadRequests, 0);
    assert.strictEqual(performance.cacheMisses, 5);
    assert.strictEqual(performance.files[0].path, '/sets/multi.bin');
    assert.strictEqual(performance.files[0].remoteBytes, 14, 'per-file remote transfer counters are measured');
    const uploadTask = { type: 'enviando', done: 0, rateSamples: [] };
    server.active.set('upload-metric-test', uploadTask);
    server._recordUploadProgress(uploadTask, 4096);
    assert.strictEqual(server.readPerformanceStats().uploadBytesPerSecond, 409.6, 'upload rate derives from sampled bytes over the declared ten-second window');
    server.active.delete('upload-metric-test');

    const headDir = await request('HEAD', '/sets');
    assert.strictEqual(headDir.status, 200);
    assert.strictEqual(Number(headDir.headers['content-length']) > 0, true, 'directory HEAD reports the matching GET representation length');
    const props = await request('PROPFIND', '/sets/movie.mp4', { Depth: '0' });
    assert.strictEqual(props.status, 207);
    assert.match(props.body.toString(), /<D:getcontentlength>8<\/D:getcontentlength>/);
    assert.match(props.body.toString(), /<D:getcontenttype>video\/mp4<\/D:getcontenttype>/);
    assert.match(props.body.toString(), /<D:getlastmodified>Sun, 13 Sep 2020/);
    const propEtag = /<D:getetag>&quot;(sha256-[a-f0-9]{64})&quot;<\/D:getetag>/i.exec(props.body.toString());
    assert(propEtag, 'PROPFIND returns the indexed content checksum as a strong validator');
    const head = await request('HEAD', '/sets/movie.mp4');
    assert.strictEqual(head.status, 200);
    assert.strictEqual(head.headers['content-length'], '8');
    assert.strictEqual(head.headers['content-type'], 'video/mp4');
    assert.strictEqual(head.headers['last-modified'], new Date(1600000000000).toUTCString());
    assert.strictEqual(reads.filter((x) => x.id === 11).length, 0, 'HEAD returns metadata without reading Telegram bytes');

    const seek = await request('GET', '/sets/movie.mp4', { Range: 'bytes=4-5' });
    assert.strictEqual(seek.status, 206);
    assert.strictEqual(seek.headers['content-range'], 'bytes 4-5/8');
    assert.deepStrictEqual([...seek.body], [104, 105]);
    assert.strictEqual(seek.headers.etag, `"${propEtag[1]}"`, 'GET and PROPFIND validators are identical');
    assert.strictEqual((await request('GET', '/sets/movie.mp4', { 'If-None-Match': seek.headers.etag })).status, 304);
    assert.strictEqual((await request('GET', '/sets/movie.mp4', { 'If-Modified-Since': seek.headers['last-modified'] })).status, 304);
    const changed = await request('GET', '/sets/movie.mp4', { Range: 'bytes=4-5', 'If-Range': '"old-version"' });
    assert.strictEqual(changed.status, 200, 'a stale If-Range validator falls back to a complete representation');
    assert.strictEqual(changed.body.length, 8);
    const matchingRange = await request('GET', '/sets/movie.mp4', { Range: 'bytes=4-5', 'If-Range': seek.headers.etag });
    assert.strictEqual(matchingRange.status, 206, 'a matching strong If-Range validator preserves the requested range');
    assert.strictEqual(matchingRange.body.length, 2);
    const pdf = await request('HEAD', '/sets/report.pdf');
    assert.strictEqual(pdf.headers['content-type'], 'application/pdf');
    assert.match(pdf.headers.etag, /^W\//, 'files without a content checksum use weak index-derived validators');
    const weakIfRange = await request('GET', '/sets/report.pdf', { Range: 'bytes=0-1', 'If-Range': pdf.headers.etag });
    assert.strictEqual(weakIfRange.status, 200, 'weak validators are not accepted for If-Range');
    const cached = await request('GET', '/sets/cached.mp4');
    assert.strictEqual(cached.body.length, 8);
    assert.notStrictEqual(cached.headers.etag, seek.headers.etag, 'different Telegram parts have distinct validators even at equal size');
    const currentPerformance = server.readPerformanceStats();
    const media = currentPerformance.media;
    assert.strictEqual(currentPerformance.cacheBytesServed, 8, 'global response cache bytes count actual delivered ranges');
    assert.strictEqual(media.activeRequests, 0);
    assert(currentPerformance.requests.read.completed >= 4, 'WebDAV read requests are counted independently of media-only telemetry');
    assert(Number.isFinite(currentPerformance.requests.read.averageLatencyMs), 'read request latency uses completed HTTP range requests');
    assert(currentPerformance.requests.read.sequential + currentPerformance.requests.read.random > 0, 'request offsets are classified from observed ranges');
    assert.strictEqual(media.requests, 4, 'only media GETs, not HEAD/304 metadata probes, are counted');
    assert.strictEqual(media.responseBytes, 20);
    assert.strictEqual(media.remoteBytesFetched, 12);
    assert.strictEqual(media.cacheBytesServed, 8);
    assert.strictEqual(media.cacheByteRatio, 8 / 20);
    assert.strictEqual(media.cacheHits, 1);
    assert.strictEqual(media.cacheMisses, 3);
    assert.strictEqual(media.seekRequests, 2);
    assert.strictEqual(media.seekLatencySampleCount, 2);
    assert(Number.isFinite(media.seekFirstByteLatencyMs));

    const pdfStart = await request('GET', '/sets/report.pdf', { Range: 'bytes=0-1' });
    const pdfTail = await request('GET', '/sets/report.pdf', { Range: 'bytes=4-5' });
    assert.strictEqual(pdfStart.status, 206);
    assert.strictEqual(pdfTail.status, 206, 'PDF-style metadata tail access uses a small remote range (byte-range fixture only)');
    const videoTail = await request('GET', '/sets/movie.mp4', { Range: 'bytes=6-7' });
    assert.strictEqual(videoTail.status, 206, 'MP4 tail metadata can be requested without a whole-file read');
    assert.strictEqual(videoTail.body.length, 2);

    const reading = request('GET', '/sets/hold.mp4');
    await slowStarted;
    const removed = await request('DELETE', '/sets/hold.mp4');
    assert.strictEqual(removed.status, 204);
    assert.deepStrictEqual(deleted, [], 'Telegram messages remain pinned while a WebDAV read handle is active');
    releaseSlowRead();
    const readResult = await reading;
    assert.strictEqual(readResult.status, 200);
    assert.strictEqual(readResult.body.length, 8);
    assert.deepStrictEqual(deleted, [9], 'deferred cleanup removes the orphan after the final active read closes');
    console.log('OK: WebDAV byte ranges, conditional metadata, media request telemetry, concurrent reads, and deferred active-read cleanup');
  } finally {
    await server.close();
    clearTimeout(index._saveTimer);
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
