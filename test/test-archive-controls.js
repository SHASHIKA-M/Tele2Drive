'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { ExtractionJobs } = require('../src/archives');

const fakeExtractor = String.raw`
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(1);
if (args[0] === 'l') {
  const encrypted = String(args[3]).includes('encrypted') ? 'Encrypted = +\n' : '';
  process.stdout.write('Path = /virtual/archive.zip\nType = zip\nPhysical Size = 12\n----------\nPath = partial.bin\nFolder = -\nSize = 4\n' + encrypted);
} else if (args[0] === 't') {
  if (String(args[3]).includes('slow')) setInterval(() => process.stdout.write('.'), 20);
  else if (String(args[3]).includes('crc')) { process.stderr.write('ERROR: CRC Failed in data\\n'); process.exitCode = 2; }
  else if (String(args[3]).includes('missing')) { process.stderr.write('Cannot find volume\\n'); process.exitCode = 2; }
  else process.stdout.write('Testing archive 100%\\n');
} else if (args[0] === 'x') {
  const out = args.find((arg) => arg.startsWith('-o')).slice(2);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'partial.bin'), 'partial data');
  if (String(args[5]).includes('complete')) { process.stdout.write('100%\\n'); process.exit(0); }
  const heartbeat = path.join(out, 'heartbeat.txt');
  fs.writeFileSync(heartbeat, 'x');
  setInterval(() => fs.appendFileSync(heartbeat, 'x'), 20);
} else process.exit(2);
`;

(async () => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'td-archive-controls-'));
  const manager = new ExtractionJobs({
    platform: process.platform,
    spawnProcess: (_executable, args, options) => spawn(process.execPath, ['-e', fakeExtractor, ...args], options),
  });
  try {
    const testJob = await manager.start('/virtual/archive.zip', null, { path: 'fake-extractor', kind: '7zip' }, { operation: 'test' });
    const testDeadline = Date.now() + 5000;
    while (Date.now() < testDeadline && !['completed', 'failed'].includes(manager.jobs.get(testJob.id).status)) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(manager.jobs.get(testJob.id).status, 'completed', 'remote integrity test succeeds without creating an output folder');
    assert.strictEqual(manager.jobs.get(testJob.id).integrity, 'passed');
    assert.strictEqual(manager.jobs.get(testJob.id).outputDirectory, null);

    const encryptedTest = await manager.start('/virtual/encrypted.zip', root, { path: 'fake-extractor', kind: '7zip' }, { operation: 'extract' });
    const encryptedDeadline = Date.now() + 5000;
    while (Date.now() < encryptedDeadline && !['completed', 'failed'].includes(manager.jobs.get(encryptedTest.id).status)) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(manager.jobs.get(encryptedTest.id).status, 'failed');
    assert.match(manager.jobs.get(encryptedTest.id).error, /Password-protected archive members/);
    assert.strictEqual(manager.jobs.get(encryptedTest.id).outputDirectory, null, 'encrypted-member preflight rejects before creating extraction output');

    const crcTest = await manager.start('/virtual/crc.zip', null, { path: 'fake-extractor', kind: '7zip' }, { operation: 'test' });
    const crcDeadline = Date.now() + 5000;
    while (Date.now() < crcDeadline && !['completed', 'failed'].includes(manager.jobs.get(crcTest.id).status)) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(manager.jobs.get(crcTest.id).status, 'failed');
    assert.match(manager.jobs.get(crcTest.id).error, /integrity testing/i, 'CRC errors are diagnosed as integrity failures');

    const missingTest = await manager.start('/virtual/missing.zip', null, { path: 'fake-extractor', kind: '7zip' }, { operation: 'test', missingVolumes: ['part02'] });
    const missingDeadline = Date.now() + 5000;
    while (Date.now() < missingDeadline && !['completed', 'failed'].includes(manager.jobs.get(missingTest.id).status)) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(manager.jobs.get(missingTest.id).status, 'failed');
    assert.match(manager.jobs.get(missingTest.id).error, /required archive volume is missing/i);
    assert.match(manager.jobs.get(missingTest.id).error, /part02/, 'catalog missing-volume information is preserved');

    const slowTest = await manager.start('/virtual/slow.zip', null, { path: 'fake-extractor', kind: '7zip' }, { operation: 'test' });
    const testRunDeadline = Date.now() + 5000;
    while (Date.now() < testRunDeadline && manager.jobs.get(slowTest.id).status !== 'testing') await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(manager.jobs.get(slowTest.id).status, 'testing', 'integrity test exposes a controllable testing state');
    assert.strictEqual(await manager.pause(slowTest.id), true);
    assert.strictEqual(manager.jobs.get(slowTest.id).status, 'paused');
    assert.strictEqual(await manager.resume(slowTest.id), true);
    assert.strictEqual(manager.jobs.get(slowTest.id).status, 'testing');
    assert.strictEqual(await manager.cancel(slowTest.id), true);
    assert.strictEqual(manager.jobs.get(slowTest.id).status, 'cancelled');
    assert.strictEqual(manager.jobs.get(slowTest.id).outputDirectory, null, 'test cancellation does not create or clean unrelated output');

    const completeJob = await manager.start('/virtual/complete.zip', root, { path: 'fake-extractor', kind: '7zip' });
    const completeDeadline = Date.now() + 5000;
    while (Date.now() < completeDeadline && !['completed', 'failed'].includes(manager.jobs.get(completeJob.id).status)) await new Promise((resolve) => setTimeout(resolve, 20));
    const completed = manager.jobs.get(completeJob.id);
    assert.strictEqual(completed.status, 'completed', completed.error || 'fixture extraction completes');
    assert.strictEqual(completed.outputBytes, Buffer.byteLength('partial data'), 'output bytes are measured from the written output tree');
    assert.strictEqual(completed.estimatedOutputBytes, 4, 'unpacked size is taken from the extractor listing');
    assert.strictEqual(completed.progress, 100);
    await fs.promises.rm(completed.outputDirectory, { recursive: true, force: true });

    const job = await manager.start('/virtual/archive.zip', root, { path: 'fake-extractor', kind: '7zip' });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const current = manager.jobs.get(job.id);
      if (current.status === 'running' && current.outputDirectory && fs.existsSync(path.join(current.outputDirectory, 'partial.bin'))) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const active = manager.jobs.get(job.id);
    assert.strictEqual(active.status, 'running', 'job reaches its extracting state');
    assert.ok(fs.existsSync(path.join(active.outputDirectory, 'partial.bin')), 'partial output is created in an isolated folder');
    const heartbeat = path.join(active.outputDirectory, 'heartbeat.txt');
    assert.strictEqual(await manager.pause(job.id), true);
    assert.strictEqual(manager.jobs.get(job.id).status, 'paused');
    const pausedHeartbeat = fs.readFileSync(heartbeat, 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.strictEqual(fs.readFileSync(heartbeat, 'utf8'), pausedHeartbeat, 'extractor process is actually suspended');
    assert.strictEqual(await manager.resume(job.id), true);
    assert.strictEqual(manager.jobs.get(job.id).status, 'running');
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.notStrictEqual(fs.readFileSync(heartbeat, 'utf8'), pausedHeartbeat, 'extractor continues after resume');
    assert.strictEqual(await manager.cancel(job.id), true);
    assert.strictEqual(manager.jobs.get(job.id).status, 'cancelled');
    assert.strictEqual(fs.existsSync(active.outputDirectory), false, 'cancel removes the job-owned partial output folder');
    assert.deepStrictEqual(await fs.promises.readdir(root), [], 'cancel leaves no generated output behind');
    console.log('OK: archive jobs pause, resume, and cancel with partial-output cleanup');
  } finally {
    await manager.close();
    await fs.promises.rm(root, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
