'use strict';
const assert = require('assert');
const { describe, catalog, candidateExecutables, extractionArgs, listingArgs, integrityTestArgs, validateArchiveMembers, archiveMembersFromListing, archiveListingDetails, ExtractionJobs } = require('../src/archives');

assert.deepStrictEqual(describe('/a/Show.part02.rar').family, 'RAR');
assert.strictEqual(describe('/a/Show.part02.rar').primary, false);
assert.strictEqual(describe('/a/Show.7z.001').primary, true);
assert.strictEqual(describe('/a/Show.z02').key, 'show.zip');
assert.strictEqual(describe('/a/readme.txt'), null);
let nextMsgId = 1;
const file = (p, size, parts) => ({ path: p, size, parts: parts || [{ msgId: nextMsgId++, size, chat: { type: 'channel', id: 'archive-fixture' } }] });
const files = [
  file('/movies/Film.part02.rar', 20),
  file('/movies/Film.part01.rar', 10),
  file('/movies/Film.part03.rar', 30),
  file('/movies/FilmExtra.rar', 2),
  file('/movies/Old.z01', 3),
  file('/movies/Old.zip', 4),
  file('/movies/Parts.zip.002', 7),
  file('/movies/Parts.zip.001', 6),
  file('/movies/Legacy.rar', 8),
  file('/movies/Legacy.r00', 9),
  file('/movies/Broken.part01.rar', 4),
  file('/movies/Broken.part03.rar', 5),
  file('/movies/Lost.zip.002', 3),
  file('/else/Film.part01.rar', 5),
];
const groups = catalog(files);
assert.strictEqual(groups.length, 8, 'groups by folder and archive stem; separate same-named files by directory');
const film = groups.find((g) => g.name === 'Film');
assert.strictEqual(film.count, 3);
assert.strictEqual(film.size, 60);
assert.strictEqual(film.entryPath, '/movies/Film.part01.rar');
assert.deepStrictEqual(film.parts.map((p) => p.name), ['Film.part01.rar', 'Film.part02.rar', 'Film.part03.rar']);
assert.strictEqual(groups.find((g) => g.name === 'Old').entryPath, '/movies/Old.zip');
assert.strictEqual(groups.find((g) => g.name === 'Old').complete, true, 'split ZIP .zNN and final .zip form one coherent volume sequence');
assert.strictEqual(groups.find((g) => g.name === 'Parts').entryPath, '/movies/Parts.zip.001');
assert.strictEqual(groups.find((g) => g.name === 'Legacy').count, 2);
assert.strictEqual(groups.find((g) => g.name === 'Legacy').entryPath, '/movies/Legacy.rar');
assert.strictEqual(groups.find((g) => g.name === 'Broken').complete, false);
assert.deepStrictEqual(groups.find((g) => g.name === 'Broken').missingVolumes, [2]);
assert.deepStrictEqual(groups.find((g) => g.name === 'Lost').missingVolumes, [1]);
const missingFirstPart = catalog([file('/x/NoPrimary.part02.rar', 2)])[0];
assert.strictEqual(missingFirstPart.complete, false, 'numbered multipart sets require their primary volume');
assert.ok(missingFirstPart.missingVolumes.includes(1));
const duplicateGroup = catalog([file('/x/Copy.part01.rar', 1), file('/x/Copy.part001.rar', 1)])[0];
assert.strictEqual(duplicateGroup.ambiguous, true);
assert.strictEqual(duplicateGroup.complete, false);
const mixedSchemes = catalog([file('/x/Mix.part01.rar', 1), file('/x/Mix.rar', 1)])[0];
assert.strictEqual(mixedSchemes.scheme, 'ambiguous');
assert.strictEqual(mixedSchemes.complete, false);
const badSource = catalog([{ path: '/x/Bad.7z', size: 5, parts: [{ msgId: 7, size: 4, chat: { type: 'channel', id: 'x' } }] }])[0];
assert.strictEqual(badSource.sourceValid, false);
assert.strictEqual(badSource.complete, false);
const reusedReference = catalog([
  file('/x/Reuse.part01.rar', 5, [{ msgId: 50, size: 5, chat: { type: 'channel', id: 'same' } }]),
  file('/x/Reuse.part02.rar', 5, [{ msgId: 50, size: 5, chat: { type: 'channel', id: 'same' } }]),
])[0];
assert.strictEqual(reusedReference.sourceValid, false, 'a Telegram message cannot ambiguously back two visible volume paths');
assert(candidateExecutables('win32', { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }).includes('C:\\Program Files\\7-Zip\\7z.exe'));
assert.deepStrictEqual(extractionArgs({ kind: '7zip' }, 'T:\\drive\\a.7z', 'D:\\out'), ['x', '-y', '-aos', '-oD:\\out', '--', 'T:\\drive\\a.7z']);
assert.deepStrictEqual(extractionArgs({ kind: 'winrar' }, 'T:\\a.rar', 'D:\\out', 'win32'), ['x', '-y', '-o-', '-ibck', 'T:\\a.rar', 'D:\\out\\']);
assert.deepStrictEqual(listingArgs({ kind: '7zip' }, 'T:\\drive\\a.7z'), ['l', '-slt', '--', 'T:\\drive\\a.7z']);
assert.deepStrictEqual(listingArgs({ kind: 'winrar' }, 'T:\\a.rar'), ['lb', '-y', '-ibck', 'T:\\a.rar']);
assert.deepStrictEqual(integrityTestArgs({ kind: '7zip' }, 'T:\\a.7z'), ['t', '-y', '--', 'T:\\a.7z']);
assert.deepStrictEqual(integrityTestArgs({ kind: 'winrar' }, 'T:\\a.rar'), ['t', '-y', '-ibck', 'T:\\a.rar']);
assert.strictEqual(validateArchiveMembers(['folder/movie.mkv', 'folder/movie.srt']), true);
for (const unsafe of ['../outside.txt', 'folder/../../outside.txt', 'C:\\Windows\\system.ini', '\\\\server\\share\\x', 'file.txt:secret', 'CON.txt']) {
  assert.throws(() => validateArchiveMembers([unsafe]), /Unsafe archive member path/);
}
const archivePath = '/drive/a.7z';
const listing = ['Path = /drive/a.7z', 'Type = 7z', 'Physical Size = 12', '----------', 'Path = safe/movie.mkv', 'Folder = -', 'Size = 12'].join('\n');
assert.deepStrictEqual(archiveMembersFromListing({ kind: '7zip' }, archivePath, listing), ['safe/movie.mkv']);
assert.deepStrictEqual(archiveListingDetails({ kind: '7zip' }, archivePath, listing), { members: ['safe/movie.mkv'], unpackedBytes: 12, encrypted: false });
const encryptedListing = ['----------', 'Path = private.dat', 'Size = 9', 'Encrypted = +', 'Folder = -'].join('\n');
assert.strictEqual(archiveListingDetails({ kind: '7zip' }, archivePath, encryptedListing).encrypted, true);
assert.throws(() => archiveMembersFromListing({ kind: '7zip' }, '/drive/a.7z', ['----------', 'Path = ../evil.txt', 'Folder = -'].join('\n')), /Unsafe archive member path/);
assert.throws(() => archiveMembersFromListing({ kind: '7zip' }, '/drive/a.7z', ['----------', 'Path = linked', 'Symbolic Link = target'].join('\n')), /Archives containing links/);
(async () => {
  const jobs = new ExtractionJobs({ platform: 'linux', env: {} });
  await assert.rejects(() => jobs.start('/archive', '/output', null), /Install 7-Zip or WinRAR/);
  console.log('OK: archive detection, multipart grouping, extractor arguments, and extraction validation');
})().catch((e) => { console.error(e); process.exitCode = 1; });
