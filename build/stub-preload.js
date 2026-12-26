// Preload stub for build/verify-login-flow.js: the real UI, but without the engine behind it.
'use strict';
const { contextBridge } = require('electron');

const canais = [
  'estado', 'accounts', 'selectAccount', 'addAccount', 'enviarCodigo', 'entrar', 'senha', 'qrIniciar', 'qrCancelar', 'pararReconexao',
  'limparPrevias', 'pauseUploads', 'resumeUploads', 'cancelUpload', 'searchFiles', 'setFavorite', 'openDriveFile', 'archiveCenter', 'extractArchive', 'testArchive', 'pauseArchiveJob', 'resumeArchiveJob', 'cancelArchiveJob', 'restoreTrash', 'emptyTrash',
  'montar', 'changeDriveLetter', 'desmontar', 'instalarWinfsp', 'abrirUnidade', 'letras', 'backup', 'exportIndexBackup', 'importIndexBackup', 'verifyIntegrity', 'exportDiagnostics',
  'conversas', 'salvarSync', 'sincronizar', 'buscarMudancas', 'reativarPasta', 'esquecerPasta',
  'sair', 'abrirDados', 'opcoes', 'salvarOpcoes', 'escolherPastaCache', 'validarChaveApi',
  'salvarChaveApi', 'limparChaveApi', 'cifraLigar', 'cifraDesligar', 'cifraDesbloquear', 'cifraTrocar',
  'verificarAtualizacao', 'ignorarAtualizacao', 'abrirAtualizacao',
  'proxyInfo', 'proxySalvar', 'proxyTestar', 'proxyLink',
  'lockStatus', 'lockSet', 'lockOptions', 'lockDisable', 'lockNow', 'lockUnlock',
  'lockUnlockHello', 'helloInfo', 'helloAtivar',
  'androidContract', 'salvarContratoAndroid', 'validarIndice',
  'lanInfo', 'lanSalvar', 'lanCopiar',
  'versions', 'restoreVersion', 'deleteVersion',
  'backupInfo', 'backupSave', 'backupNow', 'chooseBackupFolder', 'resolveConflict', 'exportRecoveryKit',
  'listFolder', 'previewInfo', 'previewText', 'archiveMembers',
];

let estadoAtual = { status: 'desconectado', hasApi: false, variante: 'public', accountId: 'default', accounts: [{ id: 'default', name: 'Account 1', letter: 'T', mounted: false }], user: null, qr: null, sync: { pastas: [] }, stats: { bytes: 0, files: 0, dirs: 0 }, freeLetters: ['T', 'U'], letter: 'T', miniaturas: null, previas: null, cifra: null, apiKey: null, winfsp: true, channel: null, activity: [], uploadsPaused: false, recycleBin: [], largestFiles: [], recentFiles: [], theme: 'dark', language: 'en', log: [] };
const api = {};
const respostas = {};
const chamadas = [];
for (const k of canais) api[k] = async (...a) => { chamadas.push({ canal: k, args: a }); return (respostas[k] ? respostas[k] : { ok: true, data: {} }); };
respostas.opcoes = { ok: true, data: { autoMount: true, autoStart: false, cacheSizeGB: 10, miniaturas: true, modoEnvio: 'direto', uploadLimitKBps: 0, cachePreviasMB: 1024, cacheMaxAgeDays: 0, recycleBinDays: 30, transferNotifications: false, theme: 'dark', language: 'en', letter: 'T', pastaCache: 'C:\\Tele2Drive' } };
respostas.letras = { ok: true, data: ['T', 'U'] };
respostas.searchFiles = { ok: true, data: [] };
// contextBridge copies values across worlds, so the call log is handed over through functions
// (a shared array would read as a frozen snapshot inside the page).
api.__chamadas = () => chamadas.map((c) => ({ canal: c.canal, args: c.args.slice() }));
api.__limparChamadas = () => { chamadas.length = 0; };
api.estado = async () => { chamadas.push({ canal: 'estado', args: [] }); return { ok: true, data: estadoAtual }; };
api.__setEstado = (s) => { estadoAtual = s; };
api.__setResposta = (canal, r) => { respostas[canal] = r; };
api.aoMudarEstado = () => {};
api.aoErro = () => {};

contextBridge.exposeInMainWorld('api', api);
