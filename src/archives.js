'use strict';
// Computed archive catalog and direct-to-mounted-drive extraction helpers.
// Catalog entries never mutate the Telegram index: multipart volumes remain ordinary indexed files.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

async function controlProcess(pid, action, platform = process.platform) {
  if (!Number.isInteger(pid) || pid <= 0 || !['pause', 'resume'].includes(action)) throw new Error('Invalid extraction process control request.');
  if (platform !== 'win32') {
    process.kill(pid, action === 'pause' ? 'SIGSTOP' : 'SIGCONT');
    return true;
  }
  const nativeCall = action === 'pause' ? 'NtSuspendProcess' : 'NtResumeProcess';
  const script = `$ErrorActionPreference = 'Stop'\nAdd-Type -TypeDefinition @'\nusing System;\nusing System.Runtime.InteropServices;\npublic static class Tele2DriveProcessControl {\n [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);\n [DllImport("kernel32.dll", SetLastError=true)] public static extern bool CloseHandle(IntPtr handle);\n [DllImport("ntdll.dll", ExactSpelling=true)] public static extern int NtSuspendProcess(IntPtr handle);\n [DllImport("ntdll.dll", ExactSpelling=true)] public static extern int NtResumeProcess(IntPtr handle);\n}\n'@\n$handle = [Tele2DriveProcessControl]::OpenProcess(0x0800, $false, [uint32]${pid})\nif ($handle -eq [IntPtr]::Zero) { throw 'Could not open the extractor process.' }\ntry { $result = [Tele2DriveProcessControl]::${nativeCall}($handle); if ($result -lt 0) { throw ('Windows process control failed: ' + $result) } } finally { [void][Tele2DriveProcessControl]::CloseHandle($handle) }`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
  return true;
}

function describe(name) {
  const n = path.posix.basename(String(name).replace(/\\/g, '/'));
  let m;
  if ((m = /^(.*)\.part(\d+)\.rar$/i.exec(n))) return { key: m[1].toLowerCase() + '.rar', root: m[1], family: 'RAR', scheme: 'rar-part', sequence: Number(m[2]), primary: Number(m[2]) === 1 };
  if ((m = /^(.*)\.r(\d{2,})$/i.exec(n))) return { key: m[1].toLowerCase() + '.rar', root: m[1], family: 'RAR', scheme: 'rar-old', sequence: Number(m[2]) + 1, primary: false };
  if ((m = /^(.*)\.rar$/i.exec(n))) return { key: m[1].toLowerCase() + '.rar', root: m[1], family: 'RAR', scheme: 'rar-old', sequence: 0, primary: true };
  if ((m = /^(.*)\.(7z|zip)\.(\d{3,})$/i.exec(n))) return { key: m[1].toLowerCase() + '.' + m[2].toLowerCase(), root: m[1], family: m[2].toLowerCase() === '7z' ? '7-Zip' : 'ZIP', scheme: m[2].toLowerCase() + '-numbered', sequence: Number(m[3]), primary: Number(m[3]) === 1 };
  if ((m = /^(.*)\.z(\d{2,})$/i.exec(n))) return { key: m[1].toLowerCase() + '.zip', root: m[1], family: 'ZIP', scheme: 'zip-z', sequence: Number(m[2]), primary: false };
  if ((m = /^(.*)\.(zip|7z|rar|tar|gz|bz2|xz|tgz|tbz2|txz|iso|cab)$/i.exec(n))) return { key: n.toLowerCase(), root: m[1], family: m[2].toLowerCase() === '7z' ? '7-Zip' : m[2].toUpperCase(), scheme: m[2].toLowerCase() === 'rar' ? 'rar-old' : m[2].toLowerCase() === 'zip' ? 'zip-z' : 'single', sequence: 0, primary: true };
  return null;
}

function indexedSourceStatus(file) {
  const parts = Array.isArray(file.parts) ? file.parts : [];
  if (!parts.length) return 'No Telegram part references are available for this indexed volume.';
  let total = 0;
  const seen = new Set();
  for (const part of parts) {
    const msgId = Number(part && part.msgId), size = Number(part && part.size);
    if (!Number.isSafeInteger(msgId) || msgId <= 0 || !Number.isSafeInteger(size) || size < 0) return 'An indexed Telegram part reference or size is invalid.';
    const chat = part.chat || null;
    if (chat && (typeof chat !== 'object' || !['channel', 'chat', 'self', 'user'].includes(chat.type) || (chat.type !== 'self' && !chat.id))) return 'An indexed Telegram chat reference is malformed.';
    const ref = `${chat ? `${chat.type || ''}:${chat.id || ''}` : 'main'}:${msgId}`;
    if (seen.has(ref)) return 'The index maps duplicate Telegram message references into this volume.';
    seen.add(ref); total += size;
  }
  if (!Number.isSafeInteger(total) || total !== Number(file.size)) return 'Indexed Telegram part sizes do not equal the visible file size.';
  return null;
}

function catalog(files) {
  const groups = new Map();
  for (const file of files || []) {
    if (!file || typeof file.path !== 'string' || !file.path.startsWith('/')) continue;
    const d = describe(file.path);
    if (!d) continue;
    const dir = path.posix.dirname(file.path).toLowerCase();
    const k = dir + '\0' + d.key;
    let g = groups.get(k);
    if (!g) { g = { key: k, name: path.posix.basename(d.root), family: d.family, schemes: new Set(), parts: [] }; groups.set(k, g); }
    g.schemes.add(d.scheme);
    g.parts.push({ path: file.path, name: path.posix.basename(file.path), size: Number(file.size) || 0, sequence: d.sequence, primary: d.primary, scheme: d.scheme, sourceProblem: indexedSourceStatus(file), sourceRefs: (Array.isArray(file.parts) ? file.parts : []).map((part) => `${part.chat ? `${part.chat.type || ''}:${part.chat.id || ''}` : 'main'}:${part.msgId}`) });
  }
  const sourceOwners = new Map();
  for (const group of groups.values()) for (const part of group.parts) for (const ref of part.sourceRefs) {
    const owner = sourceOwners.get(ref);
    if (owner && owner !== part.path) part.sourceProblem = 'A Telegram message reference is reused by multiple archive volume paths.';
    else sourceOwners.set(ref, part.path);
  }
  return [...groups.values()].map((g) => {
    const schemeConflict = g.schemes.size !== 1;
    const invalidSequences = g.parts.some((part) => !Number.isSafeInteger(part.sequence) || part.sequence < 0 || part.sequence > 10000);
    const scheme = schemeConflict ? 'ambiguous' : [...g.schemes][0];
    g.parts.sort((a, b) => (a.sequence - b.sequence) || a.name.localeCompare(b.name));
    const selected = g.parts.find((x) => x.primary) || g.parts[0];
    const sequenceGroups = new Map();
    for (const part of g.parts) {
      if (!sequenceGroups.has(part.sequence)) sequenceGroups.set(part.sequence, []);
      sequenceGroups.get(part.sequence).push(part);
    }
    const duplicateVolumes = [...sequenceGroups.entries()].filter(([, p]) => p.length > 1).map(([sequence, p]) => ({ sequence, names: p.map((x) => x.name) }));
    const missingVolumes = [];
    if (!schemeConflict && !invalidSequences && scheme !== 'single') {
      const seq = new Set(g.parts.map((p) => p.sequence));
      if (scheme === 'rar-part' || /-numbered$/.test(scheme)) {
        const last = Math.max(...seq);
        for (let i = 1; i <= last; i++) if (!seq.has(i)) missingVolumes.push(i);
      } else if (scheme === 'rar-old') {
        const last = Math.max(...seq);
        for (let i = 0; i <= last; i++) if (!seq.has(i)) missingVolumes.push(i);
      } else if (scheme === 'zip-z') {
        const zParts = g.parts.filter((p) => p.sequence > 0);
        const last = zParts.reduce((n, p) => Math.max(n, p.sequence), 0);
        for (let i = 1; i <= last; i++) if (!seq.has(i)) missingVolumes.push(i);
        if (!g.parts.some((p) => p.name.toLowerCase().endsWith('.zip'))) missingVolumes.push(0);
      }
      if ((scheme === 'rar-part' || /-numbered$/.test(scheme)) && !seq.has(1) && !missingVolumes.includes(1)) missingVolumes.push(1);
    }
    const sourceIssues = g.parts.filter((p) => p.sourceProblem).map((p) => ({ path: p.path, reason: p.sourceProblem }));
    for (const part of g.parts) delete part.sourceRefs;
    const ambiguous = schemeConflict || invalidSequences || duplicateVolumes.length > 0;
    return { name: g.name, family: g.family, parts: g.parts, count: g.parts.length, size: g.parts.reduce((n, p) => n + p.size, 0), entryPath: selected.path, multipart: g.parts.length > 1, complete: missingVolumes.length === 0 && !ambiguous && sourceIssues.length === 0, missingVolumes, duplicateVolumes, ambiguous, sourceValid: sourceIssues.length === 0, sourceIssues, scheme, schemes: [...g.schemes] };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

function validateArchiveMembers(members) {
  if (!Array.isArray(members) || !members.length) throw new Error('Could not inspect archive contents safely.');
  for (const member of members) {
    const raw = String(member || '');
    const normalizedSlashes = raw.replace(/\\/g, '/');
    const segments = normalizedSlashes.split('/').filter((x) => x && x !== '.');
    if (!raw || raw.includes('\0') || raw.startsWith('/') || raw.startsWith('\\') || path.win32.isAbsolute(raw) || /^[a-z]:/i.test(raw)
      || segments.includes('..') || segments.some((s) => s.includes(':') || /[. ]$/.test(s) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s))) {
      throw new Error(`Unsafe archive member path rejected: ${raw.slice(0, 180)}`);
    }
  }
  return true;
}

/**
 * Reads the member list of one archive without extracting anything (Archive Center > Browse).
 * Read-only, bounded: a listing never writes to disk and times out instead of hanging the window.
 */
async function listMembers(extractor, archive, { timeout = 120000 } = {}) {
  if (!extractor || !extractor.path) throw new Error('No supported 7-Zip or WinRAR command-line extractor was found.');
  let output;
  try {
    const r = await execFileAsync(extractor.path, listingArgs(extractor, archive), { windowsHide: true, timeout, maxBuffer: 64 * 1024 * 1024 });
    output = `${r.stdout || ''}`;
  } catch (e) {
    const detail = `${e.stdout || ''}${e.stderr || ''}`;
    throw new Error(describeExtractorFailure('listing', detail) || e.message);
  }
  return archiveListingDetails(extractor, archive, output);
}

function archiveListingDetails(extractor, archive, output) {
  if (extractor.kind !== '7zip') return { members: archiveMembersFromListing(extractor, archive, output), unpackedBytes: null, encrypted: null };
  const members = [];
  let unpackedBytes = 0, sizeKnown = true, encrypted = false;
  const normalizedArchive = path.win32.normalize(archive).toLowerCase();
  const blocks = String(output).split(/^[-]{5,}\s*$/m).slice(1);
  for (const block of blocks) {
    const fields = new Map();
    for (const line of block.split(/\r?\n/)) {
      const i = line.indexOf(' = ');
      if (i > 0) fields.set(line.slice(0, i), line.slice(i + 3));
    }
    const member = fields.get('Path');
    if (member === undefined || path.win32.normalize(member).toLowerCase() === normalizedArchive) continue;
    if (fields.has('Symbolic Link') || fields.has('Hard Link')) throw new Error('Archives containing links are not extracted by Archive Center.');
    members.push(member);
    if (fields.get('Encrypted') === '+') encrypted = true;
    if (fields.get('Folder') !== '+') {
      const value = fields.get('Size');
      if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) sizeKnown = false;
      else unpackedBytes += Number(value);
      if (!Number.isSafeInteger(unpackedBytes)) sizeKnown = false;
    }
  }
  validateArchiveMembers(members);
  return { members, unpackedBytes: sizeKnown ? unpackedBytes : null, encrypted };
}

async function directoryBytes(root) {
  let total = 0;
  const pending = [root];
  while (pending.length) {
    const dir = pending.pop();
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) pending.push(full);
      else if (entry.isFile()) {
        try { total += (await fs.promises.stat(full)).size; } catch {}
      }
    }
  }
  return total;
}

async function availableBytes(destination) {
  if (typeof fs.promises.statfs !== 'function') return null;
  try {
    const stats = await fs.promises.statfs(destination);
    const free = Number(stats.bavail ?? stats.bfree) * Number(stats.bsize);
    return Number.isSafeInteger(free) && free >= 0 ? free : null;
  } catch { return null; }
}

function archiveMembersFromListing(extractor, archive, output) {
  let members = [];
  if (extractor.kind === '7zip') {
    for (const block of String(output).split(/^[-]{5,}\s*$/m).flatMap((x) => x.split(/\r?\n\s*\r?\n/))) {
      if (/^(?:Type|Physical Size|Headers Size) = /mi.test(block)) continue; // 7-Zip archive summary block
      const match = /^Path = (.*)$/m.exec(block);
      if (!match) continue;
      if (/^(?:Symbolic Link|Hard Link) = /mi.test(block)) throw new Error('Archives containing links are not extracted by Archive Center.');
      const member = match[1].trim();
      if (path.win32.normalize(member).toLowerCase() === path.win32.normalize(archive).toLowerCase()) continue;
      members.push(member);
    }
  } else {
    members = String(output).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  }
  validateArchiveMembers(members);
  return members;
}

function candidateExecutables(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return ['7z', '7zz', '7za', '7z.exe', 'unrar', 'rar'];
  const pathApi = path.win32;
  const roots = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
  return [...new Set([
    ...roots.flatMap((r) => [pathApi.join(r, '7-Zip', '7z.exe'), pathApi.join(r, 'WinRAR', 'Rar.exe'), pathApi.join(r, 'WinRAR', 'WinRAR.exe')]),
    '7z.exe', '7zz.exe', '7za.exe', 'Rar.exe', 'WinRAR.exe',
  ])];
}

async function findExtractor(platform = process.platform, env = process.env) {
  for (const candidate of candidateExecutables(platform, env)) {
    if ((platform === 'win32' ? path.win32 : path).isAbsolute(candidate)) {
      try { if ((await fs.promises.stat(candidate)).isFile()) return { path: candidate, kind: /winrar|rar\.exe$/i.test(candidate) ? 'winrar' : '7zip' }; } catch {}
      continue;
    }
    try {
      const bin = platform === 'win32' ? 'where' : 'which';
      const { stdout } = await execFileAsync(bin, [candidate], { windowsHide: true, timeout: 3000 });
      const found = stdout.split(/\r?\n/).map((x) => x.trim()).find(Boolean);
      if (found) return { path: found, kind: /winrar|rar/i.test(candidate) ? 'winrar' : '7zip' };
    } catch {}
  }
  return null;
}

function extractionArgs(extractor, archive, destination, platform = process.platform) {
  const sep = platform === 'win32' ? path.win32.sep : path.sep;
  if (extractor.kind === 'winrar') return ['x', '-y', '-o-', '-ibck', archive, destination.endsWith(sep) ? destination : destination + sep];
  return ['x', '-y', '-aos', '-o' + destination, '--', archive];
}

function listingArgs(extractor, archive) {
  return extractor.kind === 'winrar' ? ['lb', '-y', '-ibck', archive] : ['l', '-slt', '--', archive];
}

function integrityTestArgs(extractor, archive) {
  return extractor.kind === 'winrar' ? ['t', '-y', '-ibck', archive] : ['t', '-y', '--', archive];
}

function describeExtractorFailure(mode, output) {
  const detail = String(output || '').trim().slice(-1500);
  if (/missing (?:volume|part)|cannot find (?:the )?(?:next )?volume|no such file|file not found|cannot open.*(?:volume|part)/i.test(detail)) {
    return `A required archive volume is missing or unavailable. ${detail}`.trim();
  }
  if (/crc|checksum|corrupt|data error|unexpected end|broken data/i.test(detail)) {
    return `The archive failed integrity testing (corruption or incomplete data). ${detail}`.trim();
  }
  return `${mode === 'listing' ? 'Could not validate archive' : mode === 'test' ? 'Archive integrity test failed' : 'Extractor failed'}. ${detail}`.trim();
}

class ExtractionJobs {
  constructor({ onChange = () => {}, platform = process.platform, env = process.env, processController = controlProcess, spawnProcess = spawn } = {}) {
    this.onChange = onChange; this.platform = platform; this.env = env; this.processController = processController; this.spawnProcess = spawnProcess;
    this.jobs = new Map(); this.processes = new Map(); this.completions = new Map(); this.nextId = 1; this.maxConcurrent = 2; this.maxRetained = 50;
  }
  async info() { return { extractor: await findExtractor(this.platform, this.env), jobs: [...this.jobs.values()].map((j) => ({ ...j })) }; }
  async start(archive, destination, extractor, options = {}) {
    const operation = options.operation === 'test' ? 'test' : 'extract';
    if (!extractor || !extractor.path || !['7zip', 'winrar'].includes(extractor.kind)) throw new Error('Install 7-Zip or WinRAR to extract archives.');
    if (!path.isAbsolute(archive) || (operation === 'extract' && !path.isAbsolute(destination))) throw new Error('Archive and destination must be absolute paths.');
    const activeJobs = [...this.jobs.values()].filter((j) => ['running', 'testing', 'paused', 'validating', 'cancelling'].includes(j.status)).length;
    if (activeJobs >= this.maxConcurrent) throw new Error(`At most ${this.maxConcurrent} archive extractions can run at once.`);
    for (const [oldId, oldJob] of this.jobs) {
      if (this.jobs.size < this.maxRetained) break;
      if (!['running', 'testing', 'paused', 'validating', 'cancelling'].includes(oldJob.status)) this.jobs.delete(oldId);
    }
    if (this.jobs.size >= this.maxRetained) throw new Error('Finish or cancel an extraction before starting another job.');
    const id = String(this.nextId++);
    const job = { id, archive, destination: destination || null, operation, catalogMissingVolumes: options.missingVolumes || [], outputDirectory: null, status: 'validating', progress: 0, startedAt: Date.now(), error: null, cleanupError: null, cancelRequested: false };
    this.jobs.set(id, job);
    if (typeof options.onCreated === 'function') options.onCreated({ ...job });
    this.onChange();
    let resolveCompletion;
    const completion = new Promise((resolve) => { resolveCompletion = resolve; });
    this.completions.set(id, completion);
    this._run(job, extractor).catch((e) => {
      if (!job.cancelRequested) { job.status = 'failed'; job.error = e.message; job.finishedAt = Date.now(); }
    }).finally(() => {
      this.completions.delete(id);
      resolveCompletion();
      this.onChange();
    });
    return { ...job };
  }

  async _createOutputDirectory(job) {
    const basename = path.posix.basename(String(job.archive).replace(/\\/g, '/'));
    const stem = basename.replace(/\.part\d+\.rar$/i, '').replace(/\.(?:7z|zip)\.\d{3,}$/i, '').replace(/\.(?:rar|zip|7z|tar|gz|bz2|xz|tgz|tbz2|txz|iso|cab)$/i, '');
    const safeName = stem.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').slice(0, 80) || 'Archive';
    const prefix = `Tele2Drive - ${safeName} - extracted-`;
    job.outputDirectory = await fs.promises.mkdtemp(path.join(job.destination, prefix));
    this.onChange();
    return job.outputDirectory;
  }

  async _run(job, extractor) {
    try {
      const listing = await this._spawn(job, extractor, listingArgs(extractor, job.archive), 'listing');
      if (job.cancelRequested) return;
      const details = archiveListingDetails(extractor, job.archive, listing);
      job.memberCount = details.members.length;
      job.estimatedOutputBytes = details.unpackedBytes;
      job.encrypted = details.encrypted;
      if (details.encrypted) throw new Error('Password-protected archive members are not supported; no password was requested or stored.');
      if (job.operation === 'test') {
        const test = this._spawn(job, extractor, integrityTestArgs(extractor, job.archive), 'test');
        job.status = 'testing'; this.onChange();
        await test;
        if (job.cancelRequested) return;
        job.status = 'completed'; job.integrity = 'passed'; job.progress = 100; job.finishedAt = Date.now();
        return;
      }
      const freeBytes = await availableBytes(job.destination);
      job.availableBytesBefore = freeBytes;
      if (freeBytes !== null && details.unpackedBytes !== null && freeBytes < details.unpackedBytes) throw new Error(`Insufficient free space: need about ${details.unpackedBytes} bytes; ${freeBytes} bytes available.`);
      const outputDirectory = await this._createOutputDirectory(job);
      const extraction = this._spawn(job, extractor, extractionArgs(extractor, job.archive, outputDirectory, this.platform), 'extract');
      job.status = 'running'; this.onChange();
      await extraction;
      if (job.cancelRequested) return;
      job.outputBytes = await directoryBytes(outputDirectory);
      job.status = 'completed'; job.progress = 100; job.finishedAt = Date.now();
    } catch (e) {
      if (!job.cancelRequested) {
        job.status = 'failed';
        const missingHint = job.operation === 'test' && job.catalogMissingVolumes.length ? ` Catalog also detects missing volume sequence(s): ${job.catalogMissingVolumes.join(', ')}.` : '';
        job.error = `${e.message}${missingHint}`;
        job.finishedAt = Date.now();
      }
    } finally {
      if (job.outputDirectory && job.status !== 'completed') {
        try { await fs.promises.rm(job.outputDirectory, { recursive: true, force: true }); }
        catch (e) { job.cleanupError = `${e.message} · Partial output may remain at ${job.outputDirectory}`; }
        if (job.cancelRequested) job.status = 'cancelled';
      }
      if (job.cancelRequested && job.status === 'cancelling') job.status = 'cancelled';
      if (job.status === 'cancelled' || job.status === 'failed') job.finishedAt = Date.now();
      this.onChange();
    }
  }

  _spawn(job, extractor, args, mode) {
    return new Promise((resolve, reject) => {
      let child;
      try { child = this.spawnProcess(extractor.path, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
      catch (e) { reject(e); return; }
      this.processes.set(job.id, child);
      let output = '', errorOutput = '';
      const consume = (chunk) => {
        const text = chunk.toString('utf8');
        if (mode === 'listing') {
          output += text;
          if (Buffer.byteLength(output) > 16 * 1024 * 1024) {
            child.kill(); reject(new Error('Archive listing is too large to validate safely (over 16 MiB).'));
          }
        } else {
          output = (output + text).slice(-8192);
          const matches = [...output.matchAll(/(?:^|[\r\n])\s*(\d{1,3})%\s*(?=[\r\n]|$)/g)];
          if (matches.length) { job.progress = Math.min(99, Number(matches[matches.length - 1][1])); this.onChange(); }
        }
      };
      child.stdout.on('data', consume);
      child.stderr.on('data', (chunk) => {
        if (mode !== 'listing') consume(chunk);
        else errorOutput = (errorOutput + chunk.toString('utf8')).slice(-8192);
      });
      child.once('error', (e) => {
        this.processes.delete(job.id);
        if (!job.cancelRequested) reject(e);
      });
      child.once('close', (code, signal) => {
        this.processes.delete(job.id);
        if (job.cancelRequested) { resolve(null); return; }
        if (code !== 0) {
          const description = describeExtractorFailure(mode, errorOutput + output);
          reject(new Error(`${description} (exit ${code}${signal ? `, ${signal}` : ''}).`.trim()));
          return;
        }
        resolve(output);
      });
    });
  }
  async _setPausedState(id, action) {
    const key = String(id), job = this.jobs.get(key), child = this.processes.get(key);
    const expected = action === 'pause' ? ['running', 'testing'] : ['paused'];
    if (!job || !child || !expected.includes(job.status) || job.controlBusy) return false;
    job.controlBusy = true; this.onChange();
    try {
      await this.processController(child.pid, action, this.platform);
      if (job.cancelRequested || this.processes.get(key) !== child) return false;
      if (action === 'pause') { job.resumeStatus = job.status; job.status = 'paused'; }
      else { job.status = job.resumeStatus || 'running'; job.resumeStatus = null; }
      return true;
    } finally {
      job.controlBusy = false;
      this.onChange();
    }
  }
  pause(id) { return this._setPausedState(id, 'pause'); }
  resume(id) { return this._setPausedState(id, 'resume'); }

  async cancel(id) {
    const key = String(id), child = this.processes.get(key), job = this.jobs.get(key);
    if (!child || !job || !['running', 'testing', 'paused', 'validating'].includes(job.status) || job.controlBusy) return false;
    const wasPaused = job.status === 'paused';
    job.cancelRequested = true; job.status = 'cancelling'; this.onChange();
    if (wasPaused) await this.processController(child.pid, 'resume', this.platform).catch(() => {});
    child.kill();
    const completion = this.completions.get(key);
    if (completion) await completion;
    return true;
  }

  async close() {
    const keys = [...this.processes.keys()];
    for (const key of keys) {
      const job = this.jobs.get(key), child = this.processes.get(key);
      if (!job || !child) continue;
      if (job.status === 'paused') await this.processController(child.pid, 'resume', this.platform).catch(() => {});
      job.cancelRequested = true; job.status = 'cancelling'; this.onChange();
      child.kill();
    }
    await Promise.all(keys.map((key) => this.completions.get(key)).filter(Boolean));
  }
}

module.exports = { describe, catalog, listMembers, candidateExecutables, findExtractor, extractionArgs, listingArgs, integrityTestArgs, validateArchiveMembers, archiveMembersFromListing, archiveListingDetails, directoryBytes, availableBytes, ExtractionJobs, controlProcess };
