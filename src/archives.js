'use strict';
// Computed archive catalog and direct-to-mounted-drive extraction helpers.
// Catalog entries never mutate the Telegram index: multipart volumes remain ordinary indexed files.
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

function describe(name) {
  const n = path.posix.basename(String(name).replace(/\\/g, '/'));
  let m;
  if ((m = /^(.*)\.part(\d+)\.rar$/i.exec(n))) return { key: m[1].toLowerCase() + '.rar', root: m[1], family: 'RAR', scheme: 'rar-part', sequence: Number(m[2]), primary: Number(m[2]) === 1 };
  if ((m = /^(.*)\.r(\d{2,})$/i.exec(n))) return { key: m[1].toLowerCase() + '.rar', root: m[1], family: 'RAR', scheme: 'rar-old', sequence: Number(m[2]) + 1, primary: false };
  if ((m = /^(.*)\.rar$/i.exec(n))) return { key: m[1].toLowerCase() + '.rar', root: m[1], family: 'RAR', scheme: 'rar-old', sequence: 0, primary: true };
  if ((m = /^(.*)\.(7z|zip)\.(\d{3,})$/i.exec(n))) return { key: m[1].toLowerCase() + '.' + m[2].toLowerCase(), root: m[1], family: m[2].toLowerCase() === '7z' ? '7-Zip' : 'ZIP', scheme: m[2].toLowerCase() + '-numbered', sequence: Number(m[3]), primary: Number(m[3]) === 1 };
  if ((m = /^(.*)\.z(\d{2,})$/i.exec(n))) return { key: m[1].toLowerCase() + '.zip', root: m[1], family: 'ZIP', scheme: 'zip-z', sequence: Number(m[2]), primary: false };
  if ((m = /^(.*)\.(zip|7z|rar|tar|gz|bz2|xz|tgz|tbz2|txz|iso|cab)$/i.exec(n))) return { key: n.toLowerCase(), root: m[1], family: m[2].toLowerCase() === '7z' ? '7-Zip' : m[2].toUpperCase(), scheme: m[2].toLowerCase() === 'rar' ? 'rar-old' : 'single', sequence: 0, primary: true };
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
    if (!g) { g = { key: k, name: path.posix.basename(d.root), family: d.family, scheme: d.scheme, parts: [] }; groups.set(k, g); }
    g.parts.push({ path: file.path, name: path.posix.basename(file.path), size: Number(file.size) || 0, sequence: d.sequence, primary: d.primary });
  }
  return [...groups.values()].map((g) => {
    g.parts.sort((a, b) => (a.sequence - b.sequence) || a.name.localeCompare(b.name));
    const selected = g.parts.find((x) => x.primary) || g.parts[0];
    const sequences = new Set(g.parts.map((p) => p.sequence));
    const missingVolumes = [];
    if (g.scheme !== 'single') {
      const first = g.scheme === 'rar-part' || /-(?:numbered)$/.test(g.scheme) ? 1 : 0;
      const last = Math.max(...sequences);
      for (let i = first; i <= last; i++) if (!sequences.has(i)) missingVolumes.push(i);
    }
    return { name: g.name, family: g.family, parts: g.parts, count: g.parts.length, size: g.parts.reduce((n, p) => n + p.size, 0), entryPath: selected.path, multipart: g.parts.length > 1, complete: missingVolumes.length === 0, missingVolumes, scheme: g.scheme };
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

class ExtractionJobs {
  constructor({ onChange = () => {}, platform = process.platform, env = process.env } = {}) {
    this.onChange = onChange; this.platform = platform; this.env = env;
    this.jobs = new Map(); this.processes = new Map(); this.nextId = 1; this.maxConcurrent = 2; this.maxRetained = 50;
  }
  async info() { return { extractor: await findExtractor(this.platform, this.env), jobs: [...this.jobs.values()].map((j) => ({ ...j })) }; }
  async start(archive, destination, extractor) {
    if (!extractor || !extractor.path || !['7zip', 'winrar'].includes(extractor.kind)) throw new Error('Install 7-Zip or WinRAR to extract archives.');
    if (!path.isAbsolute(archive) || !path.isAbsolute(destination)) throw new Error('Archive and destination must be absolute paths.');
    const activeJobs = [...this.jobs.values()].filter((j) => j.status === 'running' || j.status === 'validating').length;
    if (activeJobs >= this.maxConcurrent) throw new Error(`At most ${this.maxConcurrent} archive extractions can run at once.`);
    for (const [oldId, oldJob] of this.jobs) {
      if (this.jobs.size < this.maxRetained) break;
      if (oldJob.status !== 'running' && oldJob.status !== 'validating') this.jobs.delete(oldId);
    }
    if (this.jobs.size >= this.maxRetained) throw new Error('Finish or cancel an extraction before starting another job.');
    const id = String(this.nextId++);
    const job = { id, archive, destination, status: 'validating', progress: 0, startedAt: Date.now(), error: null };
    this.jobs.set(id, job); this.onChange();
    this._run(job, extractor).catch((e) => {
      if (job.status === 'cancelled') return;
      job.status = 'failed'; job.error = e.message; job.finishedAt = Date.now(); this.onChange();
    });
    return { ...job };
  }

  async _run(job, extractor) {
    const listing = await this._spawn(job, extractor, listingArgs(extractor, job.archive), 'listing');
    if (job.status === 'cancelled') return;
    archiveMembersFromListing(extractor, job.archive, listing);
    job.status = 'running'; this.onChange();
    await this._spawn(job, extractor, extractionArgs(extractor, job.archive, job.destination, this.platform), 'extract');
    if (job.status === 'cancelled') return;
    job.status = 'completed'; job.progress = 100; job.finishedAt = Date.now(); this.onChange();
  }

  _spawn(job, extractor, args, mode) {
    return new Promise((resolve, reject) => {
      let child;
      try { child = spawn(extractor.path, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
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
          const matches = [...output.matchAll(/(?:^|\s)(\d{1,3})%/g)];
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
        if (job.status !== 'cancelled') reject(e);
      });
      child.once('close', (code, signal) => {
        this.processes.delete(job.id);
        if (job.status === 'cancelled') { resolve(null); return; }
        if (code !== 0) { reject(new Error(`${mode === 'listing' ? 'Could not validate archive' : 'Extractor failed'} (exit ${code}${signal ? `, ${signal}` : ''}). ${(errorOutput + output).trim().slice(-1500)}`.trim())); return; }
        resolve(output);
      });
    });
  }
  cancel(id) {
    const child = this.processes.get(String(id));
    if (!child) return false;
    const job = this.jobs.get(String(id)); job.status = 'cancelled'; job.finishedAt = Date.now();
    child.kill(); this.processes.delete(String(id)); this.onChange(); return true;
  }
  close() { for (const id of this.processes.keys()) this.cancel(id); }
}

module.exports = { describe, catalog, candidateExecutables, findExtractor, extractionArgs, listingArgs, validateArchiveMembers, archiveMembersFromListing, ExtractionJobs };
