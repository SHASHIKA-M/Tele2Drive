'use strict';
const assert = require('assert');
const { describe, catalog, candidateExecutables, extractionArgs, listingArgs, validateArchiveMembers, archiveMembersFromListing, ExtractionJobs } = require('../src/archives');

assert.deepStrictEqual(describe('/a/Show.part02.rar').family, 'RAR');
assert.strictEqual(describe('/a/Show.part02.rar').primary, false);
assert.strictEqual(describe('/a/Show.7z.001').primary, true);
assert.strictEqual(describe('/a/Show.z02').key, 'show.zip');
assert.strictEqual(describe('/a/readme.txt'), null);
const files = [
  { path: '/movies/Film.part02.rar', size: 20 },
  { path: '/movies/Film.part01.rar', size: 10 },
  { path: '/movies/Film.part03.rar', size: 30 },
  { path: '/movies/FilmExtra.rar', size: 2 },
  { path: '/movies/Old.z01', size: 3 },
  { path: '/movies/Old.zip', size: 4 },
  { path: '/movies/Parts.zip.002', size: 7 },
  { path: '/movies/Parts.zip.001', size: 6 },
  { path: '/movies/Legacy.rar', size: 8 },
  { path: '/movies/Legacy.r00', size: 9 },
  { path: '/movies/Broken.part01.rar', size: 4 },
  { path: '/movies/Broken.part03.rar', size: 5 },
  { path: '/movies/Lost.zip.002', size: 3 },
  { path: '/else/Film.part01.rar', size: 5 },
];
const groups = catalog(files);
assert.strictEqual(groups.length, 8, 'groups by folder and archive stem; separate same-named files by directory');
const film = groups.find((g) => g.name === 'Film');
assert.strictEqual(film.count, 3);
assert.strictEqual(film.size, 60);
assert.strictEqual(film.entryPath, '/movies/Film.part01.rar');
assert.deepStrictEqual(film.parts.map((p) => p.name), ['Film.part01.rar', 'Film.part02.rar', 'Film.part03.rar']);
assert.strictEqual(groups.find((g) => g.name === 'Old').entryPath, '/movies/Old.zip');
assert.strictEqual(groups.find((g) => g.name === 'Parts').entryPath, '/movies/Parts.zip.001');
assert.strictEqual(groups.find((g) => g.name === 'Legacy').count, 2);
assert.strictEqual(groups.find((g) => g.name === 'Legacy').entryPath, '/movies/Legacy.rar');
assert.strictEqual(groups.find((g) => g.name === 'Broken').complete, false);
assert.deepStrictEqual(groups.find((g) => g.name === 'Broken').missingVolumes, [2]);
assert.deepStrictEqual(groups.find((g) => g.name === 'Lost').missingVolumes, [1]);
assert(candidateExecutables('win32', { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }).includes('C:\\Program Files\\7-Zip\\7z.exe'));
assert.deepStrictEqual(extractionArgs({ kind: '7zip' }, 'T:\\drive\\a.7z', 'D:\\out'), ['x', '-y', '-aos', '-oD:\\out', '--', 'T:\\drive\\a.7z']);
assert.deepStrictEqual(extractionArgs({ kind: 'winrar' }, 'T:\\a.rar', 'D:\\out', 'win32'), ['x', '-y', '-o-', '-ibck', 'T:\\a.rar', 'D:\\out\\']);
assert.deepStrictEqual(listingArgs({ kind: '7zip' }, 'T:\\drive\\a.7z'), ['l', '-slt', '--', 'T:\\drive\\a.7z']);
assert.deepStrictEqual(listingArgs({ kind: 'winrar' }, 'T:\\a.rar'), ['lb', '-y', '-ibck', 'T:\\a.rar']);
assert.strictEqual(validateArchiveMembers(['folder/movie.mkv', 'folder/movie.srt']), true);
for (const unsafe of ['../outside.txt', 'folder/../../outside.txt', 'C:\\Windows\\system.ini', '\\\\server\\share\\x', 'file.txt:secret', 'CON.txt']) {
  assert.throws(() => validateArchiveMembers([unsafe]), /Unsafe archive member path/);
}
const archivePath = '/drive/a.7z';
const listing = ['Path = /drive/a.7z', 'Type = 7z', 'Physical Size = 12', '----------', 'Path = safe/movie.mkv', 'Folder = -', 'Size = 12'].join('\n');
assert.deepStrictEqual(archiveMembersFromListing({ kind: '7zip' }, archivePath, listing), ['safe/movie.mkv']);
assert.throws(() => archiveMembersFromListing({ kind: '7zip' }, '/drive/a.7z', ['----------', 'Path = ../evil.txt', 'Folder = -'].join('\n')), /Unsafe archive member path/);
assert.throws(() => archiveMembersFromListing({ kind: '7zip' }, '/drive/a.7z', ['----------', 'Path = linked', 'Symbolic Link = target'].join('\n')), /Archives containing links/);
(async () => {
  const jobs = new ExtractionJobs({ platform: 'linux', env: {} });
  await assert.rejects(() => jobs.start('/archive', '/output', null), /Install 7-Zip or WinRAR/);
  console.log('OK: archive detection, multipart grouping, extractor arguments, and extraction validation');
})().catch((e) => { console.error(e); process.exitCode = 1; });
