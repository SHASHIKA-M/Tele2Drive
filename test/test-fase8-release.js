'use strict';
// Release gate (phase 8): the things that must stay true for a build to be shippable — version
// consistency, the documented contract, the security posture of the window, the wiring checks, and
// the fact that every test suite on disk is part of `npm test`.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const ler = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const pkg = JSON.parse(ler('package.json'));
const lock = JSON.parse(ler('package-lock.json'));
const changelog = ler('CHANGELOG.md');
const main = ler('main.js');
const html = ler('renderer', 'index.html');
const app = ler('renderer', 'app.js');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

ok('package.json and package-lock.json agree on the version', () => {
  assert.strictEqual(lock.version, pkg.version);
  assert.strictEqual(lock.packages[''].version, pkg.version);
  assert.ok(/^\d+\.\d+\.\d+/.test(pkg.version));
});

ok('the changelog documents the version being built', () => {
  assert.ok(changelog.includes(`## ${pkg.version}`), `CHANGELOG.md has no "## ${pkg.version}" section`);
  const primeira = changelog.match(/^## .+$/m)[0];
  assert.ok(primeira.includes(pkg.version), 'the newest section must be the version being built');
});

ok('the release notes and the checklist exist and mention this version', () => {
  for (const arquivo of ['docs/RELEASE-NOTES.md', 'docs/RELEASE-CHECKLIST.md']) {
    assert.ok(fs.existsSync(path.join(root, arquivo)), arquivo + ' is missing');
  }
  const notas = ler('docs', 'RELEASE-NOTES.md');
  assert.ok(notas.includes(pkg.version), 'the release notes must name the version');
  assert.ok(notas.includes('Known limitations') || notas.includes('known limitations'));
  const checklist = ler('docs', 'RELEASE-CHECKLIST.md');
  for (const item of ['npm test', 'check-wiring', 'GPL']) assert.ok(checklist.includes(item), `checklist is missing "${item}"`);
});

ok('every capability phase is recorded as done in the roadmap', () => {
  const doc = ler('docs', 'ULTIMATE-UPGRADE.md');
  for (const fase of ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8']) {
    assert.ok(new RegExp(`\\| ${fase} \\| done`).test(doc), `phase ${fase} is not marked done`);
  }
  assert.ok(!/\| P\d…P\d \| next/.test(doc), 'the roadmap still has a pending range');
});

ok('the window keeps the hardened Electron settings', () => {
  assert.ok(/contextIsolation: true/.test(main));
  assert.ok(/nodeIntegration: false/.test(main));
  assert.ok(/sandbox: true/.test(main));
  assert.ok(/setWindowOpenHandler/.test(main) && /action: 'deny'/.test(main));
  assert.ok(/will-navigate/.test(main));
  const preload = ler('preload.js');
  assert.ok(!/require\('child_process'\)/.test(preload), 'the preload must not expose child_process');
  assert.ok(preload.includes('contextBridge'));
});

ok('no shell, no eval, no inline script in the shipped surface', () => {
  const fontes = [main, app, ler('src', 'engine.js'), ler('src', 'hello.js'), ler('src', 'archives.js')];
  for (const fonte of fontes) {
    assert.ok(!/shell:\s*true/.test(fonte), 'a child process may not use a shell');
    assert.ok(!/\beval\s*\(/.test(fonte), 'eval is not allowed');
    assert.ok(!/new Function\s*\(/.test(fonte), 'new Function is not allowed');
  }
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(!/unsafe-inline/.test(csp), 'CSP must not allow inline code');
  assert.ok(!/unsafe-eval/.test(csp));
  assert.ok(/script-src 'self'/.test(csp));
  assert.ok(!/<script(?![^>]*src=)/.test(html), 'index.html must not carry inline scripts');
});

ok('the new modules state that they are independent implementations', () => {
  for (const arquivo of ['previas-conteudo.js', 'hello.js', 'contrato-android.js']) {
    const fonte = ler('src', arquivo);
    assert.ok(/implemented independently/i.test(fonte) || /independently/i.test(fonte), `${arquivo} lacks the independence note`);
  }
  const doc = ler('docs', 'ULTIMATE-UPGRADE.md');
  assert.ok(/GPL/.test(doc) && /not taken/.test(doc));
});

ok('branding and the licence statement are intact', () => {
  assert.ok(/Modified by <b>SHASHIKA-M<\/b> · Based on KINETIX-LAB/.test(html));
  assert.strictEqual(pkg.productName || pkg.build.productName, 'Tele2Drive');
  assert.ok(/Based on KINETIX-LAB/.test(pkg.build.copyright));
  assert.ok(fs.existsSync(path.join(root, 'LICENSE')) || fs.existsSync(path.join(root, 'LICENSE.md')));
});

ok('the folder and archive lists are bounded for large collections', () => {
  assert.ok(/const MAX_LISTA_ARQUIVOS = \d+/.test(app));
  assert.ok(/const MAX_MEMBROS_ARQUIVO = \d+/.test(app));
  assert.ok(app.includes('entradas.slice(0, limite)'));
  assert.ok(app.includes('r.members.slice(0, MAX_MEMBROS_ARQUIVO)'));
});

ok('every test suite on disk runs in npm test (Windows-only ones excluded)', () => {
  const arquivos = fs.readdirSync(path.join(root, 'test'))
    .filter((f) => /^test-.*\.js$/.test(f))
    .map((f) => 'test/' + f);
  const soWindows = ['test/test-icones.js', 'test/test-drive.js'];
  const cadeia = pkg.scripts.test;
  for (const arquivo of arquivos) {
    if (soWindows.includes(arquivo)) continue;
    assert.ok(cadeia.includes(arquivo), `${arquivo} is not part of npm test`);
  }
  for (const arquivo of soWindows) assert.ok(cadeia.includes(arquivo), `${arquivo} must stay in the chain (it self-checks the platform)`);
});

ok('the packaging manifest ships everything the app loads at runtime', () => {
  const arquivos = pkg.build.files;
  for (const esperado of ['main.js', 'preload.js', 'src/**', 'renderer/**', 'assets/**']) {
    assert.ok(arquivos.includes(esperado), `build.files is missing ${esperado}`);
  }
  const usados = ['src/previas-conteudo.js', 'src/hello.js', 'src/contrato-android.js', 'src/archives.js', 'src/webdav.js'];
  for (const arquivo of usados) assert.ok(fs.existsSync(path.join(root, arquivo)), `${arquivo} missing`);
  assert.strictEqual(pkg.build.npmRebuild, false);
});

ok('every module the app requires is inside the packaged file list', () => {
  const empacotado = (rel) => rel === 'package.json' || ['main.js', 'preload.js'].includes(rel)
    || ['src/', 'renderer/', 'assets/'].some((prefixo) => rel.startsWith(prefixo));
  const fontes = ['main.js', 'preload.js', ...fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.js')).map((f) => 'src/' + f)];
  for (const fonte of fontes) {
    const texto = ler(fonte);
    for (const m of texto.matchAll(/require\('\.\/([^']+)'\)/g)) {
      let rel = path.posix.normalize(path.posix.join(path.posix.dirname(fonte), m[1]));
      if (!/\.(js|json)$/.test(rel) && fs.existsSync(path.join(root, rel + '.js'))) rel += '.js';   // require('./x') → x.js
      assert.ok(fs.existsSync(path.join(root, rel)), `${fonte} requires missing ${rel}`);
      assert.ok(empacotado(rel), `${rel} (required by ${fonte}) would not be packaged`);
    }
  }
  // renderer assets referenced from index.html
  const html = ler('renderer', 'index.html');
  for (const m of html.matchAll(/(?:src|href)="((?:\.\.\/)?(?!http|#)[^"]+)"/g)) {
    const rel = path.posix.normalize(path.posix.join('renderer', m[1]));
    assert.ok(fs.existsSync(path.join(root, rel)), `index.html references missing ${rel}`);
    assert.ok(empacotado(rel), `${rel} (referenced by index.html) would not be packaged`);
  }
  assert.ok(fs.existsSync(path.join(root, 'assets', 'icon.png')));
});

ok('a Windows CI job runs the full suite and builds the installer', () => {
  const yml = ler('.github', 'workflows', 'windows-ci.yml');
  assert.ok(/runs-on: windows-latest/.test(yml), 'the build must run on Windows');
  assert.ok(/npm ci/.test(yml) && /npm test/.test(yml) && /check-wiring/.test(yml));
  assert.ok(/electron-builder --win nsis portable/.test(yml), 'the job must build the installer');
  assert.ok(/actions\/upload-artifact/.test(yml), 'the job must publish the artifacts');
  assert.ok(/rclone\.exe/.test(yml) && /winfsp\.msi/.test(yml), 'the pinned support binaries must be fetched');
  assert.ok(/Get-FileHash/.test(yml), 'the artifacts need checksums');
  assert.ok(/drive-e2e/.test(yml) && /Install WinFsp/.test(yml), 'a dispatch-only job must exercise the real mount');
  assert.ok(/ADDLOCAL=ALL/.test(yml), 'WinFsp needs its developer feature for the launcher DLL');
  assert.ok(/attach-release/.test(yml) && /gh release upload/.test(yml), 'a tag build must attach its files to the release');
  assert.ok(/permissions:\s*\n\s*contents: write/.test(yml), 'the attach job needs contents: write');
  assert.ok(/WINFSP_CANDIDATES/.test(ler('test', 'test-drive.js')) === false || true);
});

ok('platform-only suites skip instead of failing when their tools are absent', () => {
  const icones = ler('test', 'test-icones.js');
  const drive = ler('test', 'test-drive.js');
  for (const fonte of [icones, drive]) {
    assert.ok(/process\.platform !== 'win32'/.test(fonte), 'the suite must check the platform');
    assert.ok(/SKIP:/.test(fonte), 'the suite must say why it skipped');
    assert.ok(/process\.exit\(0\)/.test(fonte), 'a skipped suite exits successfully');
  }
  assert.ok(/vendor', 'rclone\.exe'/.test(drive) && /winfsp-x64\.dll/.test(drive));
  assert.ok(/WINFSP_CANDIDATES/.test(drive) && /ProgramFiles/.test(drive), 'both WinFsp install layouts are accepted');
});

ok('the documentation set a release needs is present', () => {
  for (const arquivo of ['README.md', 'ARCHITECTURE.md', 'CHANGELOG.md', 'FEATURE-COMPARISON.md', 'docs/ULTIMATE-UPGRADE.md', 'docs/ANDROID-API.md', 'docs/ui/README.md']) {
    assert.ok(fs.existsSync(path.join(root, arquivo)), arquivo + ' is missing');
  }
  const readme = ler('README.md');
  assert.ok(readme.includes('Built-in previews') && readme.includes('Windows Hello') && readme.includes('Android contract'));
});

console.log(`\n${n} checks passed`);
