'use strict';
// Optional local integration check: uses a generated ZIP fixture and an installed extractor.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findExtractor, ExtractionJobs } = require('../src/archives');

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(entries) {
  const locals = [], central = [];
  let offset = 0;
  for (const [fileName, value] of entries) {
    const name = Buffer.from(fileName, 'utf8'), data = Buffer.from(value), crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26);
    locals.push(local, name, data);
    const file = Buffer.alloc(46);
    file.writeUInt32LE(0x02014b50, 0); file.writeUInt16LE(20, 4); file.writeUInt16LE(20, 6); file.writeUInt16LE(0, 8); file.writeUInt16LE(0, 10);
    file.writeUInt32LE(crc, 16); file.writeUInt32LE(data.length, 20); file.writeUInt32LE(data.length, 24); file.writeUInt16LE(name.length, 28);
    file.writeUInt32LE(offset, 42);
    central.push(file, name);
    offset += local.length + name.length + data.length;
  }
  const centralData = Buffer.concat(central), centralOffset = offset;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralData.length, 12); end.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([...locals, centralData, end]);
}
async function waitJob(manager, id) {
  const end = Date.now() + 60000;
  while (Date.now() < end) {
    const job = manager.jobs.get(id);
    if (job && ['completed', 'failed', 'cancelled'].includes(job.status)) return job;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  manager.cancel(id);
  throw new Error('Extractor integration job timed out.');
}

(async () => {
  const extractor = await findExtractor();
  if (!extractor) { console.log('SKIP: optional archive integration test (7-Zip/WinRAR not installed)'); return; }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'td-archive-integration-'));
  const manager = new ExtractionJobs();
  try {
    const archive = path.join(root, 'sample.zip');
    const destination = path.join(root, 'output');
    fs.mkdirSync(destination);
    fs.writeFileSync(archive, makeZip([['folder/media.txt', 'remote-range fixture'], ['folder/media.srt', 'subtitle sidecar']]));
    let job = await manager.start(archive, destination, extractor);
    job = await waitJob(manager, job.id);
    assert.strictEqual(job.status, 'completed', job.error || 'valid fixture should extract');
    assert.strictEqual(job.outputBytes, Buffer.byteLength('remote-range fixture') + Buffer.byteLength('subtitle sidecar'), 'output byte telemetry is measured from extracted files');
    const firstOutput = job.outputDirectory;
    assert.strictEqual(fs.readFileSync(path.join(firstOutput, 'folder', 'media.txt'), 'utf8'), 'remote-range fixture');
    assert.strictEqual(fs.readFileSync(path.join(firstOutput, 'folder', 'media.srt'), 'utf8'), 'subtitle sidecar');

    // Every job gets an isolated output folder, so a second extraction leaves prior files untouched.
    fs.writeFileSync(path.join(firstOutput, 'folder', 'media.txt'), 'keep existing');
    job = await manager.start(archive, destination, extractor);
    job = await waitJob(manager, job.id);
    assert.strictEqual(job.status, 'completed', job.error || 'second extraction should complete');
    assert.notStrictEqual(job.outputDirectory, firstOutput);
    assert.strictEqual(fs.readFileSync(path.join(firstOutput, 'folder', 'media.txt'), 'utf8'), 'keep existing');
    assert.strictEqual(fs.readFileSync(path.join(job.outputDirectory, 'folder', 'media.txt'), 'utf8'), 'remote-range fixture');

    const malicious = path.join(root, 'traversal.zip');
    const maliciousDestination = path.join(root, 'malicious-output');
    fs.mkdirSync(maliciousDestination);
    fs.writeFileSync(malicious, makeZip([['../escaped.txt', 'must not be written']]));
    job = await manager.start(malicious, maliciousDestination, extractor);
    job = await waitJob(manager, job.id);
    assert.strictEqual(job.status, 'failed', 'traversal archive must fail preflight');
    assert.strictEqual(fs.existsSync(path.join(root, 'escaped.txt')), false);
    console.log(`OK: generated ZIP integration via ${extractor.kind} (extract, no-overwrite, traversal rejection)`);
  } finally {
    manager.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
