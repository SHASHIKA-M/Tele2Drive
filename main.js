'use strict';
const { app, BrowserWindow, ipcMain, Tray, Menu, shell, safeStorage, nativeImage, dialog, Notification, powerMonitor, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Engine } = require('./src/engine');
const { validarChave } = require('./src/telegram');
const { spawn, execFile } = require('child_process');
const { winfspInstalled, freeLetters } = require('./src/mount');
const { isUnconnectedAccountProfile } = require('./src/account-profile');
const atualizacao = require('./src/atualizacao');
const appLock = require('./src/app-lock');
const helloMod = require('./src/hello');
const androidContrato = require('./src/contrato-android');
const proxyModule = require('./src/proxy');

// The public build ships without an app key, so it keeps its own data folder: it can sit next
// to the personal build without sharing settings, login or index. This must run BEFORE the
// single-instance lock, because that lock is keyed on the userData path.
const VARIANTE = require('./package.json').variant;
if (VARIANTE === 'public') app.setPath('userData', app.getPath('userData') + '-public');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

// Versão portátil: guarda tudo ao lado do .exe
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
const dataDir = portableDir ? path.join(portableDir, 'Tele2Drive-dados') : path.join(app.getPath('userData'), 'dados');
fs.mkdirSync(dataDir, { recursive: true });
const configFile = path.join(dataDir, 'config.json');
const rclonePath = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'rclone.exe') : path.join(__dirname, 'vendor', 'rclone.exe');
const iconPath = path.join(__dirname, 'assets', 'icon.ico');
const winfspMsi = app.isPackaged ? path.join(process.resourcesPath, 'vendor', 'winfsp.msi') : path.join(__dirname, 'vendor', 'winfsp.msi');

// ---------- Config com segredos cifrados (safeStorage / DPAPI do Windows) ----------
// Login salvo à prova de falhas:
//  - segredos cifrados pelo Windows (DPAPI, só este usuário deste PC abre);
//  - se o DPAPI não estiver disponível, cifra com uma chave local (AES-256-GCM) em vez de texto puro;
//  - se a decifragem falhar uma vez, o valor original é mantido no arquivo (o login não se perde);
//  - cópia de segurança (config.json.bak) usada se o config.json corromper (ex.: queda de energia).
const SECRET_KEYS = ['apiHash', 'session', 'chaveCifra', 'proxySecret', 'proxyPassword'];
const naoLidos = new Map(); // segredos não lidos, preservados por arquivo de conta
// Registro em arquivo (dados\registro.log) — ajuda a entender problemas sem precisar de console.
const arqRegistro = path.join(dataDir, 'registro.log');
function registrar(line) {
  try {
    const st = fs.statSync(arqRegistro);
    if (st.size > 1024 * 1024) fs.renameSync(arqRegistro, arqRegistro + '.1');
  } catch {}
  try { fs.appendFileSync(arqRegistro, line + '\r\n'); } catch {}
}

function chaveLocal() {
  const p = path.join(dataDir, 'chave-local.bin');
  try { const k = fs.readFileSync(p); if (k.length === 32) return k; } catch {}
  const k = crypto.randomBytes(32);
  fs.writeFileSync(p, k);
  return k;
}
function cifrarSegredo(v) {
  if (safeStorage.isEncryptionAvailable()) return safeStorage.encryptString(v).toString('base64');
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', chaveLocal(), iv);
  const d = Buffer.concat([c.update(v, 'utf8'), c.final()]);
  return 'l1:' + Buffer.concat([iv, c.getAuthTag(), d]).toString('base64');
}
function decifrarSegredo(enc) {
  if (enc.startsWith('l1:')) {
    const b = Buffer.from(enc.slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', chaveLocal(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  }
  return safeStorage.decryptString(Buffer.from(enc, 'base64'));
}

function lerArquivoConfig(file) {
  for (const f of [file, file + '.bak']) {
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (f !== file) registrar(`${path.basename(file)} unreadable: using the backup copy`); return j; }
    catch (e) { if (e.code !== 'ENOENT') registrar(`${path.basename(f)} unreadable: ${e.message}`); }
  }
  return {};
}

function loadConfigFile(file) {
  const raw = lerArquivoConfig(file);
  const cfg = { ...raw };
  const unread = {};
  for (const k of SECRET_KEYS) {
    if (raw[k + 'Enc']) {
      try { cfg[k] = decifrarSegredo(raw[k + 'Enc']); registrar(`${k}: read (${cfg[k].length})`); }
      catch (e) { cfg[k] = ''; unread[k] = raw[k + 'Enc']; registrar(`${k}: could NOT decrypt (kept in the file): ${e.message}`); }
      delete cfg[k + 'Enc'];
    } else if (raw[k]) registrar(`${k}: in plain text (will be encrypted)`);
  }
  naoLidos.set(file, unread);
  return cfg;
}
function saveConfigFile(file, cfg) {
  const out = { ...cfg };
  const unread = naoLidos.get(file) || {};
  for (const k of SECRET_KEYS) {
    if (out[k]) { out[k + 'Enc'] = cifrarSegredo(out[k]); delete unread[k]; }
    else if (unread[k]) out[k + 'Enc'] = unread[k]; // preserve a value we could not decrypt
    delete out[k];
  }
  const txt = JSON.stringify(out, null, 2);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, txt);
  fs.renameSync(tmp, file);
  try { fs.writeFileSync(file + '.bak', txt); } catch {}
  naoLidos.set(file, unread);
}
function loadConfig() {
  registrar(`--- Starting v${app.getVersion()} (${app.isPackaged ? 'installed' : 'dev'}) data=${dataDir} encryption=${safeStorage.isEncryptionAvailable()}`);
  return loadConfigFile(configFile);
}
function saveConfig(cfg) { return saveConfigFile(configFile, cfg); }

// ---------- App lock (optional PIN in front of the window) ----------
// The PIN hash lives in the primary profile config, so every Telegram account shares one lock.
const lockState = { locked: false, since: 0, mountedLetter: null };
const lockAttempts = new appLock.AttemptLimiter();
// Windows Hello is a second unlock path next to the PIN; see src/hello.js for the safety rules.
const hello = helloMod.criar({ exec: (arquivo, args, opcoes) => new Promise((resolve, reject) => {
  execFile(arquivo, args, opcoes, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stdout, stderr })) : resolve({ stdout, stderr })));
}), log: (m) => registrar(m) });
let lockWatcher = null;

function lockProfile() { return accountProfiles.get('default') || null; }
function lockConfig() { const p = lockProfile(); return p ? p.config : config; }
function saveLockConfig() { const p = lockProfile(); if (p) p.engine.saveConfig(p.config); }
function activeLock() { return appLock.readLock(lockConfig()); }
let helloEstado = null;   // cached availability probe, refreshed by helloInfo and the Options screen
function lockPublic() {
  const l = activeLock();
  return {
    enabled: l.enabled,
    locked: lockState.locked,
    autoLockMinutes: l.autoLockMinutes,
    unmountWhenLocked: l.unmountWhenLocked,
    hello: l.hello,
    helloDisponivel: !!(helloEstado && helloEstado.disponivel),
    helloMotivo: helloEstado ? helloEstado.motivo : null,
    retryAfterMs: lockAttempts.retryAfterMs(),
    remainingAttempts: lockAttempts.remainingAttempts,
  };
}
function lockedSnapshot() {
  const l = lockConfig();
  return {
    locked: true,
    status: 'locked',
    theme: l.theme === 'light' ? 'light' : 'dark',
    language: l.language === 'si' ? 'si' : 'en',
    glass: ['low', 'balanced', 'high', 'off'].includes(l.glass) ? l.glass : 'balanced',
    versao: app.getVersion(),
    accounts: [],
    lock: lockPublic(),
  };
}
function temTransferenciaAtiva() {
  return [...accountProfiles.values()].some((p) => p.engine && p.engine.server
    && [...p.engine.server.active.values()].some((a) => a.type === 'enviando' || a.type === 'recebendo'));
}
async function lockApp(reason = 'manual') {
  const l = activeLock();
  if (!l.enabled || lockState.locked) return lockPublic();
  if (reason === 'idle' && temTransferenciaAtiva()) return lockPublic(); // never cut an upload short
  lockState.locked = true;
  lockState.since = Date.now();
  lockState.mountedLetter = engine && engine.mounter.letter ? engine.mounter.letter : null;
  lockAttempts.registerSuccess();
  // The lock screen decides whether to offer Windows Hello; probe it (cached) and refresh the view.
  if (l.hello) {
    hello.disponibilidade().then((r) => { helloEstado = r; if (lockState.locked) sendActiveState(); }).catch(() => {});
  }
  registrar(`App lock: locked (${reason})`);
  if (l.unmountWhenLocked && engine && engine.mounter.letter) {
    await engine.unmount().catch((e) => engine.log('Unmount while locking failed:', e.message));
  }
  send('estado', lockedSnapshot());
  updateTray();
  return lockPublic();
}
async function unlockApp(pin) {
  const l = activeLock();
  if (!l.enabled || !lockState.locked) { lockState.locked = false; return { unlocked: true, lock: lockPublic() }; }
  const esperar = lockAttempts.retryAfterMs();
  if (esperar > 0) throw new Error(`Too many wrong PINs. Try again in ${Math.ceil(esperar / 1000)}s.`);
  if (!appLock.verifyPin(l.record, pin)) {
    lockAttempts.registerFailure();
    const bloqueio = lockAttempts.retryAfterMs();
    registrar('App lock: wrong PIN');
    throw new Error(bloqueio > 0
      ? `Wrong PIN. Wait ${Math.ceil(bloqueio / 1000)}s before trying again.`
      : `Wrong PIN. ${lockAttempts.remainingAttempts} attempt(s) left.`);
  }
  lockAttempts.registerSuccess();
  return concluirDesbloqueio('App lock: unlocked');
}

/** Shared tail of every unlock path (PIN or Windows Hello). */
function concluirDesbloqueio(motivo) {
  const letra = lockState.mountedLetter;
  lockState.locked = false; lockState.mountedLetter = null; lockState.since = 0;
  registrar(motivo);
  sendActiveState();
  updateTray();
  if (letra) doMount(letra).catch((e) => engine && engine.log('Remount after unlock failed:', e.message));
  return { unlocked: true, lock: lockPublic(), remounted: !!letra };
}

/**
 * Unlocks the window after Windows Hello verified the user. The OS is the only judge here: a result
 * other than "Verified" leaves the lock in place. Hello is not rate-limited by our PIN throttle,
 * because Windows applies its own retry policy and the prompt cannot be used to guess the PIN.
 */
async function unlockAppHello() {
  const l = activeLock();
  if (!l.enabled || !lockState.locked) { lockState.locked = false; return { unlocked: true, lock: lockPublic() }; }
  if (!l.hello) throw new Error('Windows Hello unlock is off. Enter your PIN.');
  const r = await hello.verificar('Unlock Tele2Drive');
  if (!r.ok) {
    registrar('App lock: Windows Hello refused');
    throw new Error(r.motivo || 'Windows Hello did not confirm your identity. Use your PIN.');
  }
  lockAttempts.registerSuccess();
  return concluirDesbloqueio('App lock: unlocked with Windows Hello');
}
function startLockWatcher() {
  if (lockWatcher) return;
  lockWatcher = setInterval(async () => {
    const l = activeLock();
    if (!l.enabled || lockState.locked) return;
    try {
      if (appLock.shouldAutoLock({ enabled: l.enabled, autoLockMinutes: l.autoLockMinutes, idleSeconds: powerMonitor.getSystemIdleTime() })) {
        await lockApp('idle');
      }
    } catch (e) { registrar(`App lock watcher failed: ${e.message}`); }
  }, 15000);
  if (lockWatcher.unref) lockWatcher.unref();
}

let win = null;
let tray = null;
let engine = null;
let quitting = false;
let config = {};
let activeAccountId = 'default';
const accountProfiles = new Map();
const accountManifestFile = path.join(dataDir, 'accounts.json');
const PENDING_ACCOUNT_TTL_MS = 15 * 60 * 1000;

function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }

function createWindow() {
  win = new BrowserWindow({
    width: 1040, height: 700, minWidth: 760, minHeight: 540,
    backgroundColor: '#070b12',
    title: 'Tele2Drive',
    icon: iconPath,
    autoHideMenuBar: true,
    show: !process.argv.includes('--oculto'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.TELEDISCO_SHOT && !app.isPackaged) { // dev only: save a screenshot and exit
    win.webContents.on('did-finish-load', () => setTimeout(async () => {
      if (process.env.TELEDISCO_SHOT_TAB) {
        await win.webContents.executeJavaScript(
          `(() => { const b = document.querySelector('.nav[data-tela="${process.env.TELEDISCO_SHOT_TAB}"]'); if (b) b.click(); })()`
        ).catch(() => {});
        await new Promise((r) => setTimeout(r, 700));
      }
      fs.writeFileSync(process.env.TELEDISCO_SHOT, (await win.webContents.capturePage()).toPNG());
      quitting = true; app.exit(0);
    }, 2500));
  }
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!config.trayHintShown && tray) {
      tray.displayBalloon({ title: 'Tele2Drive', content: 'Still running here in the tray. The drive stays mounted.', iconType: 'info' });
      config.trayHintShown = true; engine.saveConfig(config);
    }
  });
}

function updateTray() {
  if (!tray) return;
  if (lockState.locked) {
    tray.setToolTip('Tele2Drive — locked');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Tele2Drive is locked', enabled: false },
      { label: 'Enter PIN', click: () => { if (win) { win.show(); win.focus(); } } },
      { type: 'separator' },
      { label: 'Quit', click: () => quitApp() },
    ]));
    return;
  }
  const allProfiles = [...accountProfiles.values()];
  const mounted = allProfiles.filter((p) => p.engine.mounter.letter);
  tray.setToolTip(mounted.length ? `Tele2Drive — ${mounted.map((p) => `${p.engine.mounter.letter}: ${accountLabel(p, allProfiles.indexOf(p))}`).join(' · ')}` : 'Tele2Drive');
  const menu = [{ label: 'Open Tele2Drive', click: () => { win.show(); win.focus(); } }, { type: 'separator' }];
  for (const [i, p] of [...accountProfiles.values()].entries()) {
    const name = accountLabel(p, i);
    const letter = p.engine.mounter.letter;
    menu.push(letter
      ? { label: `${letter}: — ${name}`, click: () => shell.openPath(`${letter}:\\`) }
      : { label: `Mount ${name} (${p.config.letter || 'T'}:)`, enabled: p.engine.status === 'conectado', click: () => doMount(undefined, p.engine, p.config).catch((e) => p.engine.log('Mount failed:', e.message)) });
    if (letter) menu.push({ label: `Unmount ${letter}:`, click: () => p.engine.unmount().catch((e) => p.engine.log('Unmount failed:', e.message)) });
  }
  menu.push({ type: 'separator' }, { label: 'Quit', click: () => quitApp() });
  tray.setContextMenu(Menu.buildFromTemplate(menu));
}

// ---------- WinFsp (vem junto no app): sem ele a unidade fica limitada a arquivos de 50 MB ----------
let instalandoWinfsp = null;
function instalarWinfsp(targetEngine = engine) {
  if (winfspInstalled()) return Promise.resolve(true);
  if (!fs.existsSync(winfspMsi)) return Promise.resolve(false);
  if (instalandoWinfsp) return instalandoWinfsp;
  if (targetEngine) targetEngine.log('Installing WinFsp (drive component). Confirm the Windows prompt...');
  instalandoWinfsp = new Promise((resolve) => {
    const p = spawn(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'msiexec.exe'), ['/i', winfspMsi, '/passive', '/norestart'], { windowsHide: false });
    p.on('error', () => resolve(-1));
    p.on('exit', (code) => resolve(code));
  }).then((code) => {
    const ok = winfspInstalled();
    if (targetEngine) {
      targetEngine.log(ok ? 'WinFsp installed: the drive has no size limit.' : `WinFsp was not installed (code ${code}). The drive will run in limited mode.`);
      targetEngine._emit();
    }
    instalandoWinfsp = null;
    return ok;
  });
  return instalandoWinfsp;
}

async function doMount(letter, targetEngine = engine, targetConfig = targetEngine ? targetEngine.config : config) {
  if (!targetEngine) throw new Error('No Telegram account is selected.');
  if (lockState.locked) { targetEngine.log('Not mounting the drive while the app is locked.'); return null; }
  if (targetEngine.mounter.letter) return targetEngine.state();
  // Install WinFsp once before the first mount; each account keeps its own preference.
  if (!winfspInstalled() && !targetConfig.winfspPerguntado) {
    targetConfig.winfspPerguntado = true;
    targetEngine.saveConfig(targetConfig);
    await instalarWinfsp(targetEngine);
  }
  try { return await targetEngine.mount(letter); }
  catch (e) { targetEngine.log('Error mounting:', e.message); throw e; }
}

async function quitApp() {
  const busy = [...accountProfiles.values()].some((p) => p.engine && p.engine.server
    && [...p.engine.server.active.values()].some((a) => a.type === 'enviando' || a.type === 'recebendo'));
  if (busy) {
    const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Wait', 'Quit anyway'], defaultId: 0, cancelId: 0, title: 'Upload in progress', message: 'Files are being sent to Telegram right now. If you quit, those copies are interrupted and Windows will warn that they did not finish: just copy them again later.' });
    if (r.response === 0) return;
  }
  quitting = true;
  for (const profile of [...accountProfiles.values()]) {
    if (profile.pending) await removePendingAccount(profile.id);
  }
  await Promise.all([...accountProfiles.values()].map((p) => p.engine && p.engine.shutdown().catch(() => {})));
  app.quit();
}

function readAccountManifest() {
  try {
    const data = JSON.parse(fs.readFileSync(accountManifestFile, 'utf8'));
    return Array.isArray(data.accounts) ? data.accounts.filter((a) => a && /^[a-f0-9-]{36}$/i.test(a.id)) : [];
  } catch { return []; }
}
function readStoredConfig(file) {
  for (const candidate of [file, file + '.bak']) {
    try {
      const raw = JSON.parse(fs.readFileSync(candidate, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    } catch {}
  }
  return null;
}
function saveAccountManifest() {
  const accounts = [...accountProfiles.keys()].filter((id) => id !== 'default').map((id) => ({ id }));
  const tmp = accountManifestFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ accounts }, null, 2));
  fs.renameSync(tmp, accountManifestFile);
}
async function removePendingAccount(id) {
  if (!id || id === 'default') return false;
  const profile = accountProfiles.get(id);
  if (!profile || !profile.pending || profile.removing) return false;
  profile.removing = true;

  clearTimeout(profile.pendingTimer);
  profile.pendingTimer = null;
  profile.engine.cancelQr();
  profile.engine.pararReconexao();
  await profile.engine.shutdown().catch(() => {});
  if (profile.engine.tg) await profile.engine.tg.disconnect().catch(() => {});

  const wasActive = activeAccountId === id;
  if (wasActive) {
    const fallback = accountProfiles.get('default');
    activeAccountId = fallback.id;
    engine = fallback.engine;
    config = fallback.config;
  }
  accountProfiles.delete(id);
  fs.rmSync(profile.dir, { recursive: true, force: true });
  saveAccountManifest();
  if (wasActive) sendActiveState();
  else updateTray();
  return true;
}

function accountLabel(profile, index) {
  const user = profile.engine.user;
  return (user && (user.name || user.phone)) || profile.config.accountName || `Account ${index + 1}`;
}
function accountSummaries() {
  return [...accountProfiles.values()].map((p, i) => ({
    id: p.id,
    name: accountLabel(p, i),
    status: p.engine.status,
    letter: p.engine.mounter.letter || p.config.letter || 'T',
    mounted: !!p.engine.mounter.letter,
    active: p.id === activeAccountId,
  }));
}
function accountState(id = activeAccountId) {
  const p = accountProfiles.get(id);
  if (!p) throw new Error('Telegram account not found.');
  return { ...p.engine.state(), accountId: id, accounts: accountSummaries(), variante: VARIANTE || 'personal', versao: app.getVersion(), lock: lockPublic() };
}
function sendActiveState() {
  if (!accountProfiles.has(activeAccountId)) return;
  // Engine state pushes would otherwise carry file names while the app is locked.
  send('estado', lockState.locked ? lockedSnapshot() : accountState());
  updateTray();
}
async function activateAccount(id) {
  const target = String(id);
  const current = accountProfiles.get(activeAccountId);
  if (current && current.id !== target && current.pending) await removePendingAccount(current.id);
  const p = accountProfiles.get(target);
  if (!p) throw new Error('Telegram account not found.');
  activeAccountId = target;
  engine = p.engine;
  config = p.config;
  sendActiveState();
  return accountState();
}
function createAccountProfile(id, profileConfig, profileDir, profileConfigFile) {
  const unreadSession = Boolean((naoLidos.get(profileConfigFile) || {}).session);
  const profile = {
    id, config: profileConfig, dir: profileDir, configFile: profileConfigFile, engine: null,
    pending: profileConfig.accountLinked !== true && profileConfig.accountPending === true && !profileConfig.session && !unreadSession && !profileConfig.channel,
    pendingTimer: null, removing: false,
  };
  const alreadyLinked = id !== 'default' && (profileConfig.accountLinked === true || profileConfig.session || unreadSession || profileConfig.channel);
  if (alreadyLinked && profileConfig.accountLinked !== true) {
    profileConfig.accountLinked = true;
    profileConfig.accountPending = false;
    saveConfigFile(profileConfigFile, profileConfig);
  }
  const profileEngine = new Engine({
    dataDir: profileDir, rclonePath, config: profileConfig,
    saveConfig: (c) => {
      profile.config = c;
      if (activeAccountId === id) config = c;
      saveConfigFile(profileConfigFile, c);
    },
    log: (line) => { console.log(`[${id}] ${line}`); registrar(`[${id}] ${line}`); },
    onState: () => { sendActiveState(); },
    onTransfer: (info) => {
      if (profile.config.transferNotifications !== true || info.cancelled || !Notification.isSupported()) return;
      const name = accountLabel(profile, [...accountProfiles.values()].indexOf(profile));
      new Notification({ title: info.success ? `Tele2Drive · ${name}` : `Tele2Drive upload failed · ${name}`, body: info.success ? `${info.name} uploaded.` : `${info.name}: ${info.error || 'upload failed'}` }).show();
    },
  });
  profile.engine = profileEngine;
  accountProfiles.set(id, profile);
  profileEngine.onLoggedIn = () => {
    if (profile.removing) return;
    if (profile.config.accountPending === true || profile.pending) {
      clearTimeout(profile.pendingTimer);
      profile.pendingTimer = null;
      profile.config.accountPending = false;
      profile.config.accountLinked = true;
      profile.pending = false;
      profileEngine.saveConfig(profile.config);
      saveAccountManifest();
    }
    if (profile.config.autoMount !== false) doMount(undefined, profileEngine, profile.config)
      .then(() => profileEngine.refreshLetters()).catch((e) => profileEngine.log('Automatic mount failed:', e.message));
  };
  if (profile.pending) {
    profile.pendingTimer = setTimeout(() => {
      removePendingAccount(id).then((removed) => {
        if (removed) send('erro', 'Account setup expired and the unfinished account was removed. Add it again to retry.');
      }).catch((e) => profileEngine.log('Could not remove unfinished account:', e.message));
    }, PENDING_ACCOUNT_TTL_MS);
  }
  return profile;
}
async function allocateAccountLetter() {
  const available = await freeLetters();
  const reserved = new Set([...accountProfiles.values()].map((p) => p.config.letter).filter(Boolean));
  const order = [...'TUVWXYZ', ...'DEFGHIJKLMNOPQRS'];
  return order.find((letter) => available.includes(letter) && !reserved.has(letter));
}
async function addTelegramAccount() {
  const current = accountProfiles.get(activeAccountId);
  if (current && current.pending) await removePendingAccount(current.id);
  const letter = await allocateAccountLetter();
  if (!letter) throw new Error('No free drive letters are available for another Telegram account.');
  const id = crypto.randomUUID();
  const dir = path.join(dataDir, 'accounts', id);
  const cfgPath = path.join(dir, 'config.json');
  const profileConfig = { ...JSON.parse(JSON.stringify(config)), session: '', channel: null, lastBackupMsgId: null, chaveCifra: '', cifrar: false,
    letter, autoMount: true, accountName: `Account ${accountProfiles.size + 1}`, accountPending: true, accountLinked: false };
  delete profileConfig.pastaCache; // keep each account's cache isolated under its own profile folder
  for (const key of ['syncAuto', 'syncModo', 'syncIntervaloMin', 'syncHorario', 'syncFilter']) delete profileConfig[key];
  fs.mkdirSync(dir, { recursive: true });
  saveConfigFile(cfgPath, profileConfig);
  createAccountProfile(id, profileConfig, dir, cfgPath);
  saveAccountManifest();
  return activateAccount(id);
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.dimzfrantic.tele2drive');
  config = loadConfig();
  config.letter = config.letter || 'T';
  const primary = createAccountProfile('default', config, dataDir, configFile);
  let accountManifestChanged = false;
  for (const item of readAccountManifest()) {
    const dir = path.join(dataDir, 'accounts', item.id);
    const cfgPath = path.join(dir, 'config.json');
    if (!fs.existsSync(cfgPath)) { accountManifestChanged = true; continue; }
    const rawProfileConfig = readStoredConfig(cfgPath);
    const profileConfig = loadConfigFile(cfgPath);
    const unreadSession = Boolean((naoLidos.get(cfgPath) || {}).session);
    if (isUnconnectedAccountProfile(rawProfileConfig, profileConfig, unreadSession)) {
      fs.rmSync(dir, { recursive: true, force: true });
      accountManifestChanged = true;
      continue;
    }
    const duplicatedLetter = [...accountProfiles.values()].some((p) => p.config.letter && p.config.letter === profileConfig.letter);
    if (!profileConfig.letter || duplicatedLetter) {
      profileConfig.letter = await allocateAccountLetter() || 'T';
      saveConfigFile(cfgPath, profileConfig);
    }
    createAccountProfile(item.id, profileConfig, dir, cfgPath);
  }
  if (accountManifestChanged) saveAccountManifest();
  activeAccountId = primary.id;
  engine = primary.engine;
  config = primary.config;
  createWindow();
  if (activeLock().enabled) await lockApp('startup');
  startLockWatcher();
  powerMonitor.on('lock-screen', () => { lockApp('system').catch(() => {}); });
  powerMonitor.on('suspend', () => { lockApp('system').catch(() => {}); });
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.on('click', () => { win.show(); win.focus(); });
  updateTray();
  await Promise.all([...accountProfiles.values()].map(async (profile) => {
    await profile.engine.refreshLetters();
    try { await profile.engine.resume(); }
    catch (e) { profile.engine.log('Did not reconnect:', e.message); }
  }));
  sendActiveState();
});

app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });
app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quitApp(); } });

// ---------- IPC (só invoke; o renderer não tem Node) ----------
const wrap = (fn) => async (_e, ...args) => {
  try { return { ok: true, data: await fn(...args) }; }
  catch (e) { const m = traduz(e); if (engine) engine.log('Error:', m); return { ok: false, error: m }; }
};
function traduz(e) {
  const m = e.errorMessage || e.message || String(e);
  const map = {
    PHONE_NUMBER_INVALID: 'Invalid phone number. Include the country code, e.g. +1 555 000 0000',
    PHONE_CODE_INVALID: 'Wrong code.',
    PHONE_CODE_EXPIRED: 'The code expired. Request another one.',
    PASSWORD_HASH_INVALID: 'Wrong two-step verification password.',
    API_ID_INVALID: 'This Telegram app key is not valid. Check the api_id and api_hash in Options.',
    FLOOD_WAIT: 'Too many attempts. Wait a few minutes.',
    PHONE_NUMBER_BANNED: 'This number is banned by Telegram.',
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m;
}

// While the app is locked only the lock itself and a redacted state snapshot are reachable: every
// other renderer call is refused here, not merely hidden in the interface.
const ALLOWED_WHILE_LOCKED = new Set(['estado', 'lockStatus', 'lockUnlock', 'lockUnlockHello', 'helloInfo', 'lockNow']);
const invokeHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, listener) => invokeHandle(channel, async (e, ...args) => {
  if (lockState.locked && !ALLOWED_WHILE_LOCKED.has(channel)) {
    return { ok: false, error: 'Tele2Drive is locked. Enter your PIN to continue.' };
  }
  return listener(e, ...args);
});

ipcMain.handle('estado', wrap(async () => (lockState.locked ? lockedSnapshot() : accountState())));
ipcMain.handle('accounts', wrap(() => accountSummaries()));
ipcMain.handle('selectAccount', wrap((id) => activateAccount(String(id))));
ipcMain.handle('addAccount', wrap(() => addTelegramAccount()));
ipcMain.handle('enviarCodigo', wrap((phone) => engine.sendCode(phone)));
ipcMain.handle('entrar', wrap((code) => engine.signIn(code)));
ipcMain.handle('senha', wrap((pw) => engine.checkPassword(pw)));
ipcMain.handle('qrIniciar', wrap(() => { engine.startQr().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('qrCancelar', wrap(() => engine.cancelQr()));
ipcMain.handle('pararReconexao', wrap(() => engine.pararReconexao()));
ipcMain.handle('limparPrevias', wrap(() => engine.limparPrevias()));
ipcMain.handle('pauseUploads', wrap(() => engine.pauseUploads()));
ipcMain.handle('resumeUploads', wrap(() => engine.resumeUploads()));
ipcMain.handle('cancelUpload', wrap((id) => engine.cancelUpload(id)));
ipcMain.handle('listFolder', wrap((p) => engine.listFolder(p || '/')));
ipcMain.handle('previewInfo', wrap((p) => engine.previewInfo(p)));
ipcMain.handle('previewText', wrap((p) => engine.previewText(p)));
ipcMain.handle('archiveMembers', wrap((p) => engine.archiveMembers(p)));
ipcMain.handle('searchFiles', wrap((o) => engine.searchFiles(o)));
ipcMain.handle('backupInfo', wrap(() => engine.backupInfo()));
ipcMain.handle('backupSave', wrap((cfg) => engine.salvarBackup(cfg || {})));
ipcMain.handle('backupNow', wrap(() => engine.executarBackup({ motivo: 'manual' })));
ipcMain.handle('chooseBackupFolder', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Folder to back up into Tele2Drive', properties: ['openDirectory'] });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
}));
ipcMain.handle('resolveConflict', wrap((copy, escolha) => engine.resolverConflito(copy, escolha)));
ipcMain.handle('versions', wrap((p) => engine.versions(p)));
ipcMain.handle('restoreVersion', wrap((p, at) => engine.restoreVersion(p, at)));
ipcMain.handle('deleteVersion', wrap((p, at) => engine.deleteVersion(p, at)));
ipcMain.handle('setFavorite', wrap((p, favorite) => engine.setFavorite(p, favorite)));
ipcMain.handle('openDriveFile', wrap((p) => shell.openPath(engine.driveFilePath(p))));
ipcMain.handle('archiveCenter', wrap(() => engine.archiveCenter()));
ipcMain.handle('extractArchive', wrap(async (p) => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose local extraction destination', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  return engine.extractArchive(p, r.filePaths[0]);
}));
ipcMain.handle('testArchive', wrap((p) => engine.testArchive(p)));
ipcMain.handle('pauseArchiveJob', wrap((id) => engine.pauseArchiveJob(id)));
ipcMain.handle('resumeArchiveJob', wrap((id) => engine.resumeArchiveJob(id)));
ipcMain.handle('cancelArchiveJob', wrap((id) => engine.cancelArchiveJob(id)));
ipcMain.handle('restoreTrash', wrap((id) => engine.restoreTrash(id)));
ipcMain.handle('emptyTrash', wrap((id) => engine.emptyTrash(id)));
ipcMain.handle('montar', wrap((letter) => doMount(letter)));
async function changeMountedDriveLetter(letter, targetEngine = engine) {
  const current = targetEngine.mounter.letter;
  if (!current) throw new Error('Mount the drive before changing its letter.');
  const next = String(letter || '').trim().toUpperCase();
  if (!/^[D-Z]$/.test(next)) throw new Error('Choose a drive letter from D: to Z:.');
  if (next === current) return targetEngine.state();
  const reserved = [...accountProfiles.values()].find((p) => p.engine !== targetEngine && p.config.letter === next);
  if (reserved) throw new Error(`Drive ${next}: is assigned to another Telegram account. Choose a different letter first.`);

  const mini = targetEngine.miniaturas && targetEngine.miniaturas.atual ? targetEngine.miniaturas.atual.split('/').pop() : null;
  const busy = targetEngine.server && [...targetEngine.server.active.values()].some((a) =>
    ['enviando', 'queued'].includes(a.type) || (a.type === 'baixando' && a.name !== mini));
  if (busy) throw new Error('Finish active transfers before changing the drive letter.');

  const available = await targetEngine.refreshLetters();
  if (!available.includes(next)) throw new Error(`Drive ${next}: is already in use. Pick another one.`);

  await targetEngine.unmount();
  try {
    await doMount(next, targetEngine, targetEngine.config);
  } catch (e) {
    try {
      await doMount(current, targetEngine, targetEngine.config);
      await targetEngine.refreshLetters().catch(() => {});
    } catch (restoreError) {
      throw new Error(`Could not mount ${next}: (${e.message}). The previous drive ${current}: could not be restored: ${restoreError.message}`);
    }
    throw new Error(`Could not mount ${next}: (${e.message}). The drive was restored to ${current}:.`);
  }
  await targetEngine.refreshLetters().catch(() => {});
  return targetEngine.state();
}
ipcMain.handle('changeDriveLetter', wrap(changeMountedDriveLetter));
ipcMain.handle('desmontar', wrap(() => engine.unmount()));
ipcMain.handle('instalarWinfsp', wrap(async () => {
  const ok = await instalarWinfsp(engine);
  if (!ok) throw new Error('WinFsp was not installed. Try again and click "Yes" when Windows asks for permission.');
  // Switch every active account drive from native mode to full mode after installation.
  await Promise.all([...accountProfiles.values()].map(async (profile) => {
    const accountEngine = profile.engine;
    if (accountEngine.mounter.letter && accountEngine.mounter.mode !== 'rclone') {
      const letter = accountEngine.mounter.letter;
      await accountEngine.unmount();
      await doMount(letter, accountEngine, profile.config);
    }
  }));
  return true;
}));
ipcMain.handle('abrirUnidade', wrap(() => { if (engine.mounter.letter) shell.openPath(`${engine.mounter.letter}:\\`); }));
ipcMain.handle('letras', wrap(async () => {
  const available = await engine.refreshLetters();
  const reserved = new Set([...accountProfiles.values()].filter((p) => p.engine !== engine).map((p) => p.config.letter).filter(Boolean));
  return available.filter((letter) => !reserved.has(letter));
}));
ipcMain.handle('backup', wrap(() => engine.backupNow()));
ipcMain.handle('exportIndexBackup', wrap(async () => {
  const r = await dialog.showSaveDialog(win, { title: 'Export Tele2Drive index backup', defaultPath: 'Tele2Drive-index-backup.json', filters: [{ name: 'JSON backup', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return false;
  const data = { ...engine.index.toJSON(), exportedAt: new Date().toISOString(), note: 'Index metadata only; file contents remain in Telegram.' };
  const tmp = r.filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, r.filePath);
  engine.log('Index backup exported to a local JSON file.');
  return true;
}));
ipcMain.handle('importIndexBackup', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Import Tele2Drive index backup', properties: ['openFile'], filters: [{ name: 'JSON backup', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths[0]) return false;
  const data = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
  return engine.importIndexBackup(data);
}));
ipcMain.handle('verifyIntegrity', wrap(() => engine.verifyIntegrity()));
ipcMain.handle('exportRecoveryKit', wrap(async () => {
  // Recovery kit = the wrapped master key (already password-protected) plus account-free metadata.
  // It never contains the master key in clear: restoring it still requires the encryption password.
  const kit = engine.recoveryKit();
  if (!kit) return false;
  const r = await dialog.showSaveDialog(win, { title: 'Save Tele2Drive encryption recovery kit', defaultPath: 'Tele2Drive-recovery-kit.json', filters: [{ name: 'Recovery kit', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return false;
  const tmp = r.filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(kit, null, 2));
  fs.renameSync(tmp, r.filePath);
  engine.log('Encryption recovery kit saved (wrapped key only, password still required).');
  return true;
}));

ipcMain.handle('exportDiagnostics', wrap(async () => {
  const r = await dialog.showSaveDialog(win, { title: 'Export Tele2Drive diagnostics', defaultPath: 'Tele2Drive-diagnostics.json', filters: [{ name: 'JSON report', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return false;
  const d = engine.diagnostics();
  // Deliberately exclude account identifiers, API credentials, session tokens, file paths, and log lines.
  delete d.recentLog;
  if (d.health) delete d.health.lastTelegramError;
  if (d.operationJournal) delete d.operationJournal.recent;
  if (d.performance && d.performance.webdav && Array.isArray(d.performance.webdav.files)) {
    d.performance.webdav.files = d.performance.webdav.files.map(({ path: _path, ...safeFile }) => safeFile);
  }
  if (d.integrityCheck) {
    const { currentPath, issues, ...safeCheck } = d.integrityCheck;
    d.integrityCheck = { ...safeCheck, issueCount: (issues || []).length };
  }
  const tmp = r.filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ generatedAt: new Date().toISOString(), ...d }, null, 2));
  fs.renameSync(tmp, r.filePath);
  return true;
}));
ipcMain.handle('conversas', wrap(() => engine.listarConversas()));
ipcMain.handle('salvarSync', wrap((o) => engine.salvarSync(o)));
ipcMain.handle('sincronizar', wrap(() => { engine.sincronizar().catch((e) => send('erro', traduz(e))); return true; }));
ipcMain.handle('buscarMudancas', wrap(() => engine.buscarMudancas()));
ipcMain.handle('reativarPasta', wrap((k) => engine.reativarPasta(k)));
ipcMain.handle('esquecerPasta', wrap((k) => engine.esquecerPasta(k)));
ipcMain.handle('sair', wrap(async () => { await engine.logout(); }));
ipcMain.handle('abrirDados', wrap(() => shell.openPath(engine.dataDir)));
ipcMain.handle('validarChaveApi', wrap((id, hash) => validarChave(id, hash)));
ipcMain.handle('salvarChaveApi', wrap((id, hash) => engine.setApiKey(id, hash)));
ipcMain.handle('limparChaveApi', wrap(() => engine.clearApiKey()));
const LOGIN_ITEM = { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--oculto'] };
ipcMain.handle('opcoes', wrap(() => ({
  autoMount: config.autoMount !== false,
  autoStart: app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
  cacheSizeGB: config.cacheSizeGB || 10,
  miniaturas: config.miniaturas !== false,
  modoEnvio: config.modoEnvio === 'cache' ? 'cache' : 'direto',
  uploadLimitKBps: engine._limiteUploadKBps(),
  resourceProfile: engine._resourceProfile(),
  cachePreviasMB: engine._limitePrevias(),
  cacheMaxAgeDays: engine._cacheMaxAgeDays(),
  recycleBinDays: Math.max(1, Math.min(365, Number(config.recycleBinDays) || 30)),
  dedupe: engine._dedupeAtivo(),
  versoesMax: engine._versoesMax(),
  syncRemotoAuto: config.syncRemotoAuto !== false,
  syncRemotoMin: Math.max(1, Math.min(24 * 60, Number(config.syncRemotoMin) || 5)),
  transferNotifications: config.transferNotifications === true,
  theme: config.theme === 'light' ? 'light' : 'dark',
  language: config.language === 'si' ? 'si' : 'en',
  glass: ['low', 'balanced', 'high', 'off'].includes(config.glass) ? config.glass : 'balanced',
  letter: config.letter || 'T',
  pastaCache: engine._pastaCache(),
  pastaCachePadrao: !config.pastaCache,
  portable: !!portableDir,
})));
ipcMain.handle('salvarOpcoes', wrap(async (o) => {
  const targetEngine = engine;
  const targetConfig = config;
  let letterChanged = false;
  if ('letter' in o) {
    const letter = String(o.letter || '').trim().toUpperCase();
    if (!/^[D-Z]$/.test(letter)) throw new Error('Choose a drive letter from D: to Z:.');
    if (targetEngine.mounter.letter && targetEngine.mounter.letter !== letter) {
      await changeMountedDriveLetter(letter, targetEngine);
      letterChanged = true;
    } else if (!targetEngine.mounter.letter) {
      const reserved = [...accountProfiles.values()].find((p) => p.engine !== targetEngine && p.config.letter === letter);
      if (reserved) throw new Error(`Drive ${letter}: is assigned to another Telegram account. Choose a different letter first.`);
      const available = await targetEngine.refreshLetters();
      if (!available.includes(letter)) throw new Error(`Drive ${letter}: is already in use. Pick another one.`);
      targetConfig.letter = letter;
    }
  }
  if ('autoMount' in o) targetConfig.autoMount = !!o.autoMount;
  if ('cacheSizeGB' in o) targetEngine.setCacheSize(o.cacheSizeGB);
  if ('miniaturas' in o) targetEngine.setMiniaturas(o.miniaturas);
  if ('uploadLimitKBps' in o) targetEngine.setUploadLimit(o.uploadLimitKBps);
  if ('resourceProfile' in o) targetEngine.setResourceProfile(o.resourceProfile);
  if ('cacheMaxAgeDays' in o) targetEngine.setCacheMaxAgeDays(o.cacheMaxAgeDays);
  if ('recycleBinDays' in o) {
    targetConfig.recycleBinDays = Math.max(1, Math.min(365, Number(o.recycleBinDays) || 30));
    await targetEngine.purgeTrash();
  }
  if ('syncRemotoAuto' in o) targetConfig.syncRemotoAuto = !!o.syncRemotoAuto;
  if ('syncRemotoMin' in o) targetConfig.syncRemotoMin = Math.max(1, Math.min(24 * 60, Number(o.syncRemotoMin) || 5));
  if ('dedupe' in o) targetEngine.setDedupe(o.dedupe);
  if ('versoesMax' in o) targetEngine.setVersoesMax(o.versoesMax);
  if ('transferNotifications' in o) targetConfig.transferNotifications = !!o.transferNotifications;
  if ('theme' in o) targetConfig.theme = o.theme === 'light' ? 'light' : 'dark';
  if ('language' in o) targetConfig.language = o.language === 'si' ? 'si' : 'en';
  if ('glass' in o) targetConfig.glass = ['low', 'balanced', 'high', 'off'].includes(o.glass) ? o.glass : 'balanced';
  if ('autoStart' in o) app.setLoginItemSettings({ openAtLogin: !!o.autoStart, ...LOGIN_ITEM });
  targetEngine.saveConfig(targetConfig);
  const remontar = targetEngine.setOpcoesCache({ modoEnvio: o.modoEnvio, cachePreviasMB: o.cachePreviasMB, pastaCache: o.pastaCache });
  if (remontar) {
    const ocupado = targetEngine.server && [...targetEngine.server.active.values()].some((a) => a.type === 'enviando');
    if (ocupado) return { remontar: 'depois', letterChanged };
    const L = targetEngine.mounter.letter;
    await targetEngine.unmount();
    await doMount(L, targetEngine, targetConfig);
    return { remontar: 'feito', letterChanged };
  }
  return { letterChanged };
}));
ipcMain.handle('escolherPastaCache', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Tele2Drive cache folder', properties: ['openDirectory', 'createDirectory'], defaultPath: engine._pastaCache() });
  if (r.canceled || !r.filePaths[0]) return null;
  const p = r.filePaths[0];
  if (engine.mounter.letter && p.toUpperCase().startsWith(engine.mounter.letter + ':')) throw new Error('The cache cannot live inside the Tele2Drive drive itself.');
  return path.join(p, 'Tele2Drive-cache');
}));
ipcMain.handle('cifraLigar', wrap((senha) => engine.ligarCifra(senha)));
ipcMain.handle('cifraDesligar', wrap(() => engine.desligarCifra()));
ipcMain.handle('cifraDesbloquear', wrap((senha) => engine.desbloquearCifra(senha)));
ipcMain.handle('cifraTrocar', wrap((atual, nova) => engine.trocarSenhaCifra(atual, nova)));

// --- update check (logic lives in src/atualizacao.js) ----------------------------------------
// Ask GitHub at most once an hour; a failed background attempt still counts as an attempt so
// a machine that is offline or rate limited does not hammer the API.
ipcMain.handle('verificarAtualizacao', wrap(async (forcar) => {
  const atual = app.getVersion();
  if (forcar || atualizacao.precisaChecar(config.atualizacao)) {
    try {
      const r = await atualizacao.buscarRelease();
      config.atualizacao = { checadoEm: Date.now(), ...r };
    } catch (e) {
      registrar(`update check failed: ${e.message}`);
      config.atualizacao = { ...(config.atualizacao || {}), checadoEm: Date.now() };
      engine.saveConfig(config);
      if (forcar) throw e;
    }
    engine.saveConfig(config);
  }
  const nova = atualizacao.avaliar({
    atual,
    cache: config.atualizacao,
    ignorada: forcar ? null : config.atualizacaoIgnorada,
    portable: !!portableDir,
  });
  return nova ? { disponivel: true, atual, ...nova } : { disponivel: false, atual };
}));

ipcMain.handle('ignorarAtualizacao', wrap(async (versao) => {
  if (!atualizacao.parseVersao(versao)) throw new Error('Unknown version.');
  config.atualizacaoIgnorada = String(versao);
  engine.saveConfig(config);
  return true;
}));

ipcMain.handle('abrirAtualizacao', wrap(async () => {
  const cached = config.atualizacao || {};
  const asset = portableDir ? cached.portable : cached.setup;
  const url = (asset && asset.url) || cached.url || '';
  // Open only this repository's release page or its direct published download asset.
  const trusted = url.startsWith(`https://github.com/${atualizacao.REPO}/releases/tag/`)
    || url.startsWith(`https://github.com/${atualizacao.REPO}/releases/download/`);
  if (!trusted) throw new Error('No verified update download is available yet. Check for updates again.');
  await shell.openExternal(url);
  return { downloaded: !!asset, name: asset && asset.name };
}));

// ---------- Connection route (proxy / MTProto) ----------
ipcMain.handle('proxyInfo', wrap(() => engine.conexaoInfo()));
ipcMain.handle('proxySalvar', wrap((settings) => engine.aplicarConexao(settings)));
ipcMain.handle('proxyTestar', wrap((settings) => engine.testarConexao(settings)));
ipcMain.handle('proxyLink', wrap((link) => proxyModule.settingsFromLink(link)));

// ---------- App lock ----------
// ---------- Android / LAN access (docs/ANDROID-API.md) ----------
ipcMain.handle('lanInfo', wrap(() => engine.lanInfo()));
ipcMain.handle('lanSalvar', wrap((o) => engine.salvarLan(o || {})));
ipcMain.handle('lanCopiar', wrap(async () => {
  const c = engine.credenciaisLan();
  clipboard.writeText([
    'Tele2Drive — WebDAV over LAN',
    `Address: ${c.url}`,
    `User: ${c.utilizador}`,
    `Password: ${c.palavraPasse}`,
    'This password changes every time Tele2Drive starts. Turn the LAN listener off in Options when you are done.',
  ].join('\n'));
  return { url: c.url, utilizador: c.utilizador, copiado: true };
}));
ipcMain.handle('lockStatus', wrap(() => lockPublic()));
ipcMain.handle('lockSet', wrap((o) => {
  const opcoes = o || {};
  const atual = activeLock();
  if (atual.enabled && !appLock.verifyPin(atual.record, opcoes.currentPin)) throw new Error('Enter the current PIN to change it.');
  const pub = appLock.writeLock(lockConfig(), { pin: opcoes.pin, autoLockMinutes: opcoes.autoLockMinutes, unmountWhenLocked: opcoes.unmountWhenLocked });
  saveLockConfig();
  lockAttempts.registerSuccess();
  startLockWatcher();
  if (engine) engine.log(`App lock on: ${pub.autoLockMinutes ? `locks after ${pub.autoLockMinutes} min idle` : 'no idle auto-lock'}${pub.unmountWhenLocked ? ', drive unmounts while locked' : ''}.`);
  if (engine) engine._emit();
  return pub;
}));
ipcMain.handle('lockOptions', wrap((o) => {
  const pub = appLock.updateLockOptions(lockConfig(), o || {});
  saveLockConfig();
  if (engine) engine._emit();
  return pub;
}));
ipcMain.handle('lockDisable', wrap((pin) => {
  const atual = activeLock();
  if (atual.enabled && !appLock.verifyPin(atual.record, pin)) throw new Error('Wrong PIN.');
  const pub = appLock.clearLock(lockConfig());
  saveLockConfig();
  lockAttempts.registerSuccess();
  if (engine) { engine.log('App lock off.'); engine._emit(); }
  return pub;
}));
ipcMain.handle('lockNow', wrap(async () => {
  if (!activeLock().enabled) throw new Error('Turn on the app lock first.');
  await lockApp('manual');
  return lockPublic();
}));
// ---------- Android contract (docs/ANDROID-API.md) ----------
ipcMain.handle('androidContract', wrap(() => ({ resumo: androidContrato.resumo(), contrato: androidContrato.descrever() })));
ipcMain.handle('salvarContratoAndroid', wrap(async () => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Save the Android API contract', defaultPath: 'tele2drive-android-contract.json',
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.writeFile(r.filePath, JSON.stringify(androidContrato.descrever(), null, 2), 'utf8');
  return r.filePath;
}));
ipcMain.handle('validarIndice', wrap(async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Check an index snapshot', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const bruto = await fs.promises.readFile(r.filePaths[0], 'utf8');
  let dados;
  try { dados = JSON.parse(bruto); } catch { throw new Error('That file is not valid JSON.'); }
  return { arquivo: r.filePaths[0], ...androidContrato.validar(dados) };
}));
ipcMain.handle('lockUnlock', wrap((pin) => unlockApp(pin)));
ipcMain.handle('lockUnlockHello', wrap(() => unlockAppHello()));
ipcMain.handle('helloInfo', wrap(async (forcar) => {
  helloEstado = await hello.disponibilidade({ forcar: forcar === true });
  return { ...helloEstado, ativo: activeLock().hello };
}));
ipcMain.handle('helloAtivar', wrap(async (pin, ativo) => {
  const l = activeLock();
  if (!l.enabled) throw new Error('Turn on the app lock before using Windows Hello.');
  if (ativo === true) {
    if (!appLock.verifyPin(l.record, pin)) throw new Error('Enter your PIN to turn on Windows Hello unlock.');
    helloEstado = await hello.disponibilidade({ forcar: true });
    if (!helloEstado.disponivel) throw new Error(helloEstado.motivo || 'Windows Hello is not available on this PC.');
  }
  const pub = appLock.setHello(lockConfig(), ativo === true);
  saveLockConfig();
  if (engine) { engine.log(pub.hello ? 'Windows Hello unlock on.' : 'Windows Hello unlock off.'); engine._emit(); }
  return { ...pub, helloDisponivel: !!(helloEstado && helloEstado.disponivel), helloMotivo: helloEstado ? helloEstado.motivo : null };
}));
