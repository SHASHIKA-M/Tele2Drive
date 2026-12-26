// Static wiring check: every element id the renderer touches must exist in index.html,
// and the engine must expose the app-key helpers used by the IPC handlers.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'renderer', 'app.js'), 'utf8');
const engine = fs.readFileSync(path.join(root, 'src', 'engine.js'), 'utf8');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
const stub = fs.readFileSync(path.join(root, 'build', 'stub-preload.js'), 'utf8');
const server = fs.readFileSync(path.join(root, 'src', 'webdav.js'), 'utf8');

const htmlIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const used = new Set([...js.matchAll(/\$\('([^']+)'\)/g)].map((m) => m[1]));
const missing = [...used].filter((id) => !htmlIds.has(id));

console.log('ids in html        :', htmlIds.size);
console.log('ids used by app.js :', used.size);
console.log('missing in html    :', missing.length ? missing.join(', ') : '(none)');

const checks = {
  'engine.apiKeySource': /apiKeySource\(\)\s*\{/.test(engine),
  'engine.setApiKey': /async setApiKey\(/.test(engine),
  'engine.clearApiKey': /async clearApiKey\(/.test(engine),
  'state exposes apiKey': /apiKey:\s*this\.apiKeySource\(\)/.test(engine),
  'ipc salvarChaveApi': /ipcMain\.handle\('salvarChaveApi'/.test(main),
  'ipc limparChaveApi': /ipcMain\.handle\('limparChaveApi'/.test(main),
  'preload exposes key fns': /salvarChaveApi:/.test(preload) && /limparChaveApi:/.test(preload),
  'ipc verificarAtualizacao': /ipcMain\.handle\('verificarAtualizacao'/.test(main),
  'preload exposes update fns': ['verificarAtualizacao:', 'ignorarAtualizacao:', 'abrirAtualizacao:']
    .every((k) => preload.includes(k)),
  'library/transfer IPC wired': ['pauseUploads', 'resumeUploads', 'cancelUpload', 'searchFiles', 'setFavorite', 'openDriveFile', 'restoreTrash', 'emptyTrash']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && preload.includes(`${k}:`) && stub.includes(`'${k}'`)),
  'archive job IPC wired': ['archiveCenter', 'extractArchive', 'testArchive', 'pauseArchiveJob', 'resumeArchiveJob', 'cancelArchiveJob']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && preload.includes(`${k}:`) && stub.includes(`'${k}'`))
    && ['pauseArchiveJob', 'resumeArchiveJob', 'cancelArchiveJob'].every((k) => engine.includes(`${k}(id)`)),
  'drive-letter option wired': main.includes("ipcMain.handle('changeDriveLetter'") && main.includes('async function changeMountedDriveLetter(letter')
    && preload.includes('changeDriveLetter:') && stub.includes("'changeDriveLetter'")
    && htmlIds.has('optDriveLetter') && js.includes("$('optDriveLetter')") && main.includes("if ('letter' in o)"),
  'drive-letter control is in Options, not Drive dashboard': !html.slice(html.indexOf('<section id="telaUnidade"'), html.indexOf('<section id="telaSync"')).includes('optDriveLetter')
    && html.slice(html.indexOf('<section id="telaOpcoes"')).includes('optDriveLetter'),
  'default drive letter is T': /this\.config\.letter\s*\|\|\s*'T'/.test(engine) && /letter:\s*config\.letter\s*\|\|\s*'T'/.test(main),
  'multi-account controls and IPC wired': ['accountSelect', 'btAddAccount'].every((id) => htmlIds.has(id) && js.includes(`$('${id}')`))
    && ['accounts', 'selectAccount', 'addAccount'].every((k) => main.includes(`ipcMain.handle('${k}'`) && preload.includes(`${k}:`) && stub.includes(`'${k}'`)),
  'accounts keep separate profiles': main.includes('path.join(dataDir, \'accounts\', id)') && main.includes('await profile.engine.resume()') && main.includes('accountProfiles.values()'),
  'account drive-letter allocator imports freeLetters': /\{[^}]*\bfreeLetters\b[^}]*\} = require\('\.\/src\/mount'\)/.test(main) && main.includes('const available = await freeLetters();'),
  'abandoned account profiles are cleaned up': main.includes('if (profile.pending) await removePendingAccount(profile.id)')
    && main.includes('current && current.id !== target && current.pending')
    && main.includes('PENDING_ACCOUNT_TTL_MS = 15 * 60 * 1000')
    && main.includes('isUnconnectedAccountProfile(rawProfileConfig, profileConfig, unreadSession)')
    && fs.existsSync(path.join(root, 'src', 'account-profile.js')),
  'sync filters wired': /filter:\s*this\.config\.syncFilter/.test(engine) && /data-filter-category/.test(html),
  'recovery IPC wired': ['exportIndexBackup', 'importIndexBackup', 'verifyIntegrity', 'exportDiagnostics']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && preload.includes(`${k}:`) && stub.includes(`'${k}'`)),
  'recovery controls exist': ['btExportIndex', 'btImportIndex', 'btVerifyIntegrity', 'btExportDiagnostics', 'diagnostics', 'integrityIssues', 'syncConflicts']
    .every((id) => htmlIds.has(id) && js.includes(`$('${id}')`)),
  'performance profiles wired': htmlIds.has('optResourceProfile') && js.includes("$('optResourceProfile')")
    && main.includes('resourceProfile: engine._resourceProfile()') && main.includes("if ('resourceProfile' in o)")
    && engine.includes('setResourceProfile(profile)'),
  'measured performance charts wired': ['performanceSummary', 'performanceCpuChart', 'performanceMemoryChart', 'performanceNetworkChart', 'performanceActivitySummary']
    .every((id) => htmlIds.has(id) && js.includes(`$('${id}')`))
    && fs.existsSync(path.join(root, 'src', 'performance-monitor.js')),
  'connection route (proxy) wired': ['proxyInfo', 'proxySalvar', 'proxyTestar', 'proxyLink']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && stub.includes(`'${k}'`))
    && ['proxyInfo:', 'salvarProxy:', 'testarProxy:', 'linkProxy:'].every((k) => preload.includes(k))
    && fs.existsSync(path.join(root, 'src', 'proxy.js'))
    && engine.includes('proxy: proxyModule.fromConfig(this.config)')
    && htmlIds.has('dlgProxy') && js.includes("$('btProxySalvar')") && js.includes("$('btProxyLogin')"),
  'proxy secrets never reach the renderer': /SECRET_KEYS = \[[^\]]*'proxySecret'[^\]]*'proxyPassword'/.test(main)
    && !/publicSettings[\s\S]{0,400}?secret:/.test(fs.readFileSync(path.join(root, 'src', 'proxy.js'), 'utf8').split('function publicSettings')[1].slice(0, 400)),
  'app lock wired': ['lockStatus', 'lockSet', 'lockOptions', 'lockDisable', 'lockNow', 'lockUnlock']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && stub.includes(`'${k}'`))
    && fs.existsSync(path.join(root, 'src', 'app-lock.js'))
    && preload.includes("call('lockUnlock')") && htmlIds.has('telaBloqueio')
    && main.includes('ALLOWED_WHILE_LOCKED') && main.includes('powerMonitor.getSystemIdleTime()'),
  'fuzzy search wired': fs.existsSync(path.join(root, 'src', 'busca.js')) && engine.includes('busca.rankear(')
    && ['searchKind', 'searchSize', 'searchDate'].every((id) => htmlIds.has(id) && js.includes(`$('${id}')`)),
  'versions wired': ['versions', 'restoreVersion', 'deleteVersion']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && stub.includes(`'${k}'`) && preload.includes(`call('${k}')`))
    && fs.existsSync(path.join(root, 'src', 'versoes.js'))
    && engine.includes('guardarVersao: (node)')
    && fs.readFileSync(path.join(root, 'src', 'index-store.js'), 'utf8').includes('this.meta.versoes'),
  'dedupe wired': fs.existsSync(path.join(root, 'src', 'dedupe.js'))
    && engine.includes('dedupeHit: (info)') && server.includes('ganchos.dedupeHit')
    && engine.includes('dedupe.procurarDuplicado'),
  'authenticated encryption wired': fs.readFileSync(path.join(root, 'src', 'cifra.js'), 'utf8').includes('function criarMac')
    && server.includes('x.mac = r.mac') && engine.includes('cifra.macConfere(part.mac'),
  'folder backup wired': ['backupInfo', 'backupSave', 'backupNow', 'chooseBackupFolder']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && stub.includes(`'${k}'`) && preload.includes(`call('${k}')`))
    && ['src/backup.js', 'src/vigia.js', 'src/checkpoints.js', 'src/envio-local.js'].every((f) => fs.existsSync(path.join(root, f)))
    && engine.includes('backupMod.lerPasta(') && engine.includes('enviarArquivoLocal({')
    && ['optBackupAtivo', 'optBackupOrigem', 'optBackupDestino', 'optBackupIntervalo', 'btBackupAgora'].every((id) => htmlIds.has(id) && js.includes(`$('${id}')`)),
  'resumable uploads wired': fs.readFileSync(path.join(root, 'src', 'telegram.js'), 'utf8').includes('pularBytes')
    && fs.readFileSync(path.join(root, 'src', 'envio-local.js'), 'utf8').includes('retomar')
    && engine.includes('this.checkpoints = new Checkpoints('),
  'multi-device conflict actions wired': main.includes("ipcMain.handle('resolveConflict'") && preload.includes("call('resolveConflict')")
    && engine.includes('syncRemoto.resolver(') && js.includes("resolverConflito(c.copy, 'usar-copia')")
    && htmlIds.has('optSyncRemoto') && htmlIds.has('infoRemoto'),
  'previews wired': ['previewInfo', 'previewText', 'listFolder', 'archiveMembers']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && stub.includes(`'${k}'`) && preload.includes(`call('${k}')`))
    && fs.existsSync(path.join(root, 'src', 'previas-conteudo.js'))
    && engine.includes('previaConteudo.lerTexto(') && engine.includes('this.server.previewUrl(')
    && htmlIds.has('dlgPreview') && htmlIds.has('previewCorpo') && js.includes("chamar(null, 'previewInfo'"),
  'preview links are signed, expiring and read-only': server.includes('_previewAssinatura')
    && server.includes('timingSafeEqual') && server.includes('previewSecret = crypto.randomBytes(32)')
    && /previewUrl\(caminho/.test(server) && /req\.method === 'GET' \|\| req\.method === 'HEAD'\) && this\._previewValido/.test(server),
  'preview CSP only opens loopback media': /img-src 'self' data: http:\/\/127\.0\.0\.1:\*/.test(html)
    && /media-src 'self' http:\/\/127\.0\.0\.1:\*/.test(html) && /frame-src 'self' http:\/\/127\.0\.0\.1:\*/.test(html)
    && !/https?:\/\/(?!127\.0\.0\.1)/.test((html.match(/<meta http-equiv="Content-Security-Policy"[^>]+>/) || [''])[0].replace(/https:\/\/github\.com/g, '')),
  'renderer never injects preview text as markup': js.includes('alvo.innerHTML = r.html')
    && require('../src/previas-conteudo.js').classificar('/x/a<b>.js').previa === 'codigo',
  'archive browser lists members without extracting': fs.readFileSync(path.join(root, 'src', 'archives.js'), 'utf8').includes('async function listMembers(')
    && engine.includes('archivesMod.listMembers(') && js.includes('abrirMembros(archive)'),
  'Windows Hello unlock wired': ['lockUnlockHello', 'helloInfo', 'helloAtivar']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && stub.includes(`'${k}'`) && preload.includes(`${k === 'lockUnlockHello' ? 'lockDesbloquearHello' : k}: call('${k}')`))
    && fs.existsSync(path.join(root, 'src', 'hello.js'))
    && main.includes('async function unlockAppHello()') && main.includes('Shared tail of every unlock path')
    && htmlIds.has('btDesbloquearHello') && htmlIds.has('lockHelloOn') && htmlIds.has('btLockHelloSalvar')
    && js.includes("api.lockDesbloquearHello()") && js.includes("chamar($('btLockHelloSalvar'), 'helloAtivar'"),
  'Windows Hello helper is encoded and hidden': fs.readFileSync(path.join(root, 'src', 'hello.js'), 'utf8').includes('UserConsentVerifier')
    && fs.readFileSync(path.join(root, 'src', 'hello.js'), 'utf8').includes("'-EncodedCommand'")
    && fs.readFileSync(path.join(root, 'src', 'hello.js'), 'utf8').includes('windowsHide: true')
    && /hello: raw\.hello === true/.test(fs.readFileSync(path.join(root, 'src', 'app-lock.js'), 'utf8')),
  'Android contract wired': ['androidContract', 'salvarContratoAndroid', 'validarIndice']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && stub.includes(`'${k}'`) && preload.includes(`${k}: call('${k}')`))
    && fs.existsSync(path.join(root, 'src', 'contrato-android.js')) && fs.existsSync(path.join(root, 'docs', 'ANDROID-API.md'))
    && htmlIds.has('btAndSalvar') && htmlIds.has('btAndValidar') && htmlIds.has('andResumo')
    && js.includes("chamar(null, 'androidContract')"),
  'LAN access for Android wired': ['lanInfo', 'lanSalvar', 'lanCopiar']
    .every((k) => main.includes(`ipcMain.handle('${k}'`) && stub.includes(`'${k}'`) && preload.includes(`${k}: call('${k}')`))
    && engine.includes('salvarLan({ ativo, porta } = {})') && engine.includes('lanInfo()')
    && htmlIds.has('lanAtivo') && htmlIds.has('btLanSalvar') && htmlIds.has('btLanCopiar')
    && js.includes("chamar($('btLanSalvar'), 'lanSalvar'"),
  'LAN listener is opt-in and password protected': /this\.host = host \|\| LOOPBACK/.test(server)
    && /_segredoConfere\(valor\)/.test(server) && /esquema === 'basic'/.test(server) && /timingSafeEqual/.test(server)
    && /lan\.ativo \? lan\.porta : 0/.test(engine) && !/state\(\)[\s\S]{0,3000}palavraPasse/.test(engine),
  'stub-preload knows update fns': ['verificarAtualizacao', 'ignorarAtualizacao', 'abrirAtualizacao']
    .every((k) => stub.includes(k)),
  // the update banner may only ever open this project's own release page
  'update link restricted': /url\.startsWith\(`https:\/\/github\.com\/\$\{atualizacao\.REPO\}\/releases\//.test(main),
  'no youtube link': !/youtube|YT_URL|abrirLink/i.test(main + js + html),
  'footer branding': /Modified by <b>SHASHIKA-M<\/b> · Based on KINETIX-LAB/.test(html),
};
let bad = 0;
for (const [k, v] of Object.entries(checks)) { console.log((v ? 'ok   ' : 'FAIL ') + k); if (!v) bad++; }
process.exit(missing.length || bad ? 1 : 0);
