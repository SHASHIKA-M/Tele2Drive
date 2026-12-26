// Tele2Drive interface (no Node: only window.api via preload)
const $ = (id) => document.getElementById(id);
const api = window.api;
let estado = null;
const translatedOriginals = new WeakMap();
const siText = {
  'Duplicates and file versions': 'අනුපිටපත් සහ ගොනු අනුවාද',
  'Skip storing identical content twice': 'සමාන අන්තර්ගතය දෙවරක් ගබඩා නොකරන්න',
  'Keep previous versions of an overwritten file': 'ප්‍රතිස්ථාපනය වූ ගොනුවක පෙර අනුවාද තබා ගන්න',
  'History': 'ඉතිහාසය', 'File versions': 'ගොනු අනුවාද', 'Save': 'සුරකින්න',
  'Current content': 'වර්තමාන අන්තර්ගතය', 'Restore': 'ප්‍රතිස්ථාපනය', 'Delete': 'මකන්න',
  'Connection route': 'සම්බන්ධතා මාර්ගය', 'App lock': 'යෙදුම් අගුළුව',
  'Drive': 'ඩ්‍රයිව්', 'Sync': 'සමමුහුර්තකරණය', 'Options': 'සැකසුම්', 'Log': 'ලොග්', '+ Account': '+ ගිණුම',
  'Search & favorites': 'සෙවීම සහ ප්‍රියතම', 'Search files...': 'ගොනු සොයන්න...',
  'Favorites only': 'ප්‍රියතම පමණක්', 'Transfers': 'මාරු කිරීම්',
  'Pause uploads': 'උඩුගත කිරීම් නවත්වන්න', 'Resume uploads': 'උඩුගත කිරීම් නැවත අරඹන්න',
  'Upload speed limit': 'උඩුගත කිරීමේ වේග සීමාව', 'Maximum upload speed': 'උපරිම උඩුගත කිරීමේ වේගය',
  'No limit': 'සීමාවක් නැත', 'Recycle Bin': 'ප්‍රතිචක්‍රීකරණ බඳුන',
  'Keep deleted files for': 'මකා දැමූ ගොනු තබාගන්න', 'Empty Recycle Bin': 'ප්‍රතිචක්‍රීකරණ බඳුන හිස් කරන්න',
  'Restore': 'ප්‍රතිසාධනය කරන්න', 'Delete': 'මකන්න', 'Open': 'විවෘත කරන්න', 'Cancel': 'අවලංගු කරන්න',
  'Appearance & notifications': 'පෙනුම සහ දැනුම්දීම්', 'Theme': 'තේමාව', 'Dark': 'අඳුරු', 'Light': 'ආලෝකමත්', 'Glass intensity': 'වීදුරු බලපෑමේ තීව්‍රතාව', 'Balanced': 'සමබර', 'Strong': 'ප්‍රබල', 'Off (performance)': 'අක්‍රිය (කාර්යක්ෂමතාව)', 'Glass intensity controls blur and transparency. Choose Off for reduced GPU use or when transparency effects are difficult to read.': 'වීදුරු බලපෑමේ බොඳවීම සහ පාරදෘශ්‍යතාව මෙයින් පාලනය වේ. GPU භාවිතය අඩු කිරීමට හෝ කියවීමට අපහසු නම් අක්‍රිය කරන්න.',
  'Language': 'භාෂාව', 'English': 'ඉංග්‍රීසි', 'Sinhala': 'සිංහල',
  'Notify when uploads finish or fail': 'උඩුගත කිරීම අවසන් වූ විට හෝ අසාර්ථක වූ විට දැනුම් දෙන්න',
  'Automatically remove cached previews older than': 'පැරණි පෙරදසුන් හැඹිලි ස්වයංක්‍රීයව ඉවත් කරන්න',
  'Never (use the size limit only)': 'කිසිදා නැත (ප්‍රමාණ සීමාව පමණක්)',
  'Import filters': 'ආයාත පෙරහන්', 'Photos': 'ඡායාරූප', 'Videos': 'වීඩියෝ', 'Music': 'සංගීතය',
  'Documents': 'ලේඛන', 'Programs': 'වැඩසටහන්', 'Archives': 'සම්පීඩිත ගොනු', 'Other': 'වෙනත්',
  'No files found.': 'ගොනු හමු නොවීය.', 'No transfers right now.': 'දැනට මාරු කිරීම් නැත.',
  'Recycle Bin is empty.': 'ප්‍රතිචක්‍රීකරණ බඳුන හිස්ය.', 'Search your drive index or mark files as favorites.': 'ඩ්‍රයිව් එකේ සොයන්න හෝ ගොනු ප්‍රියතම ලෙස සලකුණු කරන්න.',
  'Storage overview': 'ගබඩා සාරාංශය', 'Largest files': 'විශාලතම ගොනු', 'Recently added or changed': 'අලුතින් එක් කළ හෝ වෙනස් කළ ගොනු',
  'See more...': 'තවත් බලන්න...', 'Show less': 'අඩුවෙන් පෙන්වන්න', 'Pause': 'විරාම කරන්න', 'Resume': 'නැවත අරඹන්න', 'Cancel': 'අවලංගු කරන්න', 'Extraction paused': 'Extract කිරීම විරාම කර ඇත', 'Extraction resumed': 'Extract කිරීම නැවත ආරම්භ විය', 'Extraction cancelled. Partial output removed.': 'Extract කිරීම අවලංගු කර අර්ධ ගොනු ඉවත් කළා.', 'Archive test cancelled.': 'Archive පරීක්ෂාව අවලංගු කළා.', 'Filter archives': 'සම්පීඩිත ගොනු පෙරහන් කරන්න', 'Extraction uses the installed 7-Zip/WinRAR command-line interface. Choose a local destination folder for each job; extracted files go into a new subfolder there. Pausing/resuming is supported, and cancelling removes that job\'s partial-output folder. The archive tool must support the archive format and split convention.': 'Extract කිරීම සඳහා ස්ථාපිත 7-Zip/WinRAR භාවිතා වේ. එක් එක් කාර්යයට පරිගණකයේ destination folder එකක් තෝරන්න; ගොනු එහි අලුත් subfolder එකකට යයි. Pause/resume කළ හැකි අතර cancel කළ විට එම කාර්යයේ අර්ධ ගොනු ඉවත් වේ. Archive tool එක එම format සහ split ක්‍රමයට සහාය විය යුතුය.', 'Search archives...': 'සම්පීඩිත ගොනු සොයන්න...', 'No archives match your filter.': 'ඔබේ පෙරහනට ගැළපෙන සම්පීඩිත ගොනු නැත.', 'No supported archives detected in the current index.': 'වත්මන් දර්ශකයේ සහාය දක්වන සම්පීඩිත ගොනු හමු නොවීය.',
  'files': 'ගොනු', 'folders': 'ෆෝල්ඩර', 'on Telegram': 'Telegram හි', 'mode': 'මාදිලිය',
  'Direct upload (recommended)': 'කෙළින්ම උඩුගත කිරීම (නිර්දේශිත)', 'With disk cache': 'ඩිස්ක් හැඹිලිය සමඟ',
  'How copies go to Telegram': 'ගොනු Telegram වෙත පිටපත් වන ආකාරය', 'Read cache (icons and thumbnails)': 'කියවීමේ හැඹිලිය (අයිකන සහ පෙරදසුන්)',
  'Icons and thumbnails': 'අයිකන සහ පෙරදසුන්', 'File encryption (optional)': 'ගොනු සංකේතනය (විකල්ප)',
  'Account and data': 'ගිණුම සහ දත්ත', 'Telegram app key': 'Telegram යෙදුම් යතුර',
  'Start with Windows (minimized to the tray)': 'Windows සමඟ ආරම්භ කරන්න (tray වෙත කුඩා කර)',
  'Mount the drive automatically on startup': 'ආරම්භයේදී ඩ්‍රයිව් ස්වයංක්‍රීයව සම්බන්ධ කරන්න',
  'Save': 'සුරකින්න', 'Save filters': 'පෙරහන් සුරකින්න', 'Save selection': 'තේරීම සුරකින්න',
  'Connection route (proxy)': 'සම්බන්ධතා මාර්ගය (proxy)', 'Route': 'මාර්ගය', 'Save route': 'මාර්ගය සුරකින්න',
  'Test route': 'මාර්ගය පරීක්ෂා කරන්න', 'Close': 'වසන්න', 'PIN (4 to 6 digits)': 'PIN (අංක 4ත් 6ත් අතර)',
  'Repeat the PIN': 'PIN එක නැවත ලියන්න', 'Lock automatically after': 'ස්වයංක්‍රීයව අගුලු දමන්න',
  'Unmount the drive while the window is locked': 'යෙදුම අගුලු දමා ඇති විට ඩ්‍රයිව් විසන්ධි කරන්න',
  'Turn on app lock': 'යෙදුම් අගුල සක්‍රීය කරන්න', 'Turn off app lock': 'යෙදුම් අගුල අක්‍රීය කරන්න',
  'Change PIN': 'PIN වෙනස් කරන්න', 'Save lock options': 'අගුල් සැකසුම් සුරකින්න',
  'Show': 'පෙන්වන්න', 'Size': 'ප්‍රමාණය', 'Changed': 'වෙනස් වූයේ',
  'Files and folders': 'ගොනු සහ ෆෝල්ඩර', 'Files only': 'ගොනු පමණක්', 'Folders only': 'ෆෝල්ඩර පමණක්',
  'Any size': 'ඕනෑම ප්‍රමාණයක්', 'Any time': 'ඕනෑම වේලාවක',
  'Connection route': 'සම්බන්ධතා මාර්ගය', 'App lock': 'යෙදුම් අගුල', 'Lock now': 'දැන් අගුලු දමන්න',
  'Unlock': 'අගුල හරින්න', 'Tele2Drive is locked': 'Tele2Drive අගුලු දමා ඇත', 'Change connection route...': 'සම්බන්ධතා මාර්ගය වෙනස් කරන්න...',
  'Sync now': 'දැන් සමමුහුර්ත කරන්න', 'Schedule': 'කාලසටහන', 'Chats to sync': 'සමමුහුර්ත කළ යුතු සංවාද',
  'Other computers': 'වෙනත් පරිගණක', 'How it looks in the drive': 'ඩ්‍රයිව් එකේ පෙනෙන ආකාරය',
  'When': 'කවදාද', 'Interval': 'කාල පරතරය', 'Every day at a time': 'සෑම දිනකම නියමිත වේලාවක',
  'At an interval': 'කාල පරතරයකින්', 'Skip files larger than': 'මෙයට වඩා විශාල ගොනු මඟහරින්න',
  'No size limit': 'ප්‍රමාණ සීමාවක් නැත', 'Notify when uploads finish or fail': 'උඩුගත කිරීම අවසන් වූ විට හෝ අසාර්ථක වූ විට දැනුම් දෙන්න',
  'No files yet.': 'තවම ගොනු නැත.', 'Uploading': 'උඩුගත වෙමින්', 'Downloading': 'බාගත වෙමින්', 'Queued': 'පෝලිමේ', 'Paused': 'විරාම කර ඇත',
  'Unlock with Windows Hello': 'Windows Hello සමඟ අගුල හරින්න', 'Windows Hello': 'Windows Hello',
  'Save Windows Hello': 'Windows Hello සුරකින්න',
  'Unlock with Windows Hello (fingerprint, face or Windows PIN)': 'Windows Hello සමඟ අගුල හරින්න (ඇඟිලි සලකුණ, මුහුණ හෝ Windows PIN)',
  'Files': 'ගොනු', 'Preview': 'පෙරදසුන', 'Open in the default app': 'පෙරනිමි යෙදුමෙන් විවෘත කරන්න',
  'This folder is empty.': 'මෙම ෆෝල්ඩරය හිස්ය.', 'Nothing selected.': 'කිසිවක් තෝරා නැත.',
  'No inline preview for this file': 'මෙම ගොනුව සඳහා යෙදුම තුළ පෙරදසුනක් නැත',
  'Open it with the app that owns this format. Nothing is uploaded or converted to make a preview.': 'මෙම ආකෘතියට අයත් යෙදුමෙන් එය විවෘත කරන්න. පෙරදසුනක් සඳහා කිසිවක් උඩුගත හෝ පරිවර්තනය නොවේ.',
  'The text could not be read.': 'පෙළ කියවිය නොහැකි විය.', 'Loading text…': 'පෙළ පූරණය වෙමින්…',
  'This file looks binary, so it is not shown as text.': 'මෙම ගොනුව binary ලෙස පෙනේ, එබැවින් පෙළ ලෙස නොපෙන්වයි.',
  'Folders are opened in the Files list, not previewed.': 'ෆෝල්ඩර පෙරදසුන් නොවේ; ඒවා ගොනු ලැයිස්තුවේ විවෘත වේ.',
  'The archive contents could not be listed.': 'සම්පීඩිත ගොනුවේ අන්තර්ගතය ලැයිස්තුගත කළ නොහැකි විය.',
  'Browse': 'බලන්න', 'Member': 'අංගය', 'Packed': 'සම්පීඩිත',
  'The image could not be decoded here. The signed link may have expired — reopen the file.': 'රූපය මෙහි විවෘත කළ නොහැකි විය. අත්සන් කළ සබැඳිය කල් ඉකුත් වන්නට ඇත — නැවත විවෘත කරන්න.',
  'This format is not decodable by the built-in player. Open it with the default app instead.': 'මෙම ආකෘතිය යෙදුමේ වාදකයට විවෘත කළ නොහැක. පෙරනිමි යෙදුමෙන් විවෘත කරන්න.',
  'Disconnected': 'විසන්ධි වී ඇත', 'Ready to mount': 'සම්බන්ධ කිරීමට සූදානම්', 'Open in Explorer': 'Explorer හි විවෘත කරන්න',
  'Mount drive': 'ඩ්‍රයිව් සම්බන්ධ කරන්න', 'Unmount': 'විසන්ධි කරන්න', 'Letter': 'අකුර', 'Drive letter': 'ඩ්‍රයිව් අකුර', 'The default drive letter is T:. Change it here. If the drive is already mounted, saving will briefly remount it using the new letter.': 'පෙරනිමි ඩ්‍රයිව් අකුර T: යි. එය මෙහි වෙනස් කරන්න. ඩ්‍රයිව් එක දැනට සම්බන්ධ කර ඇත්නම්, සුරැකීමේදී නව අකුරෙන් නැවත සම්බන්ධ වේ.', 'Open': 'විවෘත කරන්න'

};
function setLanguage(locale) {
  document.documentElement.lang = locale === 'si' ? 'si' : 'en';
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (!translatedOriginals.has(node)) translatedOriginals.set(node, node.nodeValue);
    const original = translatedOriginals.get(node);
    const trimmed = original.trim();
    if (!trimmed) continue;
    const translated = locale === 'si' ? siText[trimmed] : null;
    if (translated) node.nodeValue = original.replace(trimmed, translated);
    else node.nodeValue = original;
  }
  for (const el of document.querySelectorAll('[placeholder]')) {
    if (!el.dataset.originalPlaceholder) el.dataset.originalPlaceholder = el.getAttribute('placeholder');
    const raw = el.dataset.originalPlaceholder;
    el.setAttribute('placeholder', locale === 'si' ? (siText[raw] || raw) : raw);
  }
}

let telaAtual = 'unidade';
let aba = 'qr';
let qrPedido = false;
let editandoChave = false;   // public build: user asked to change the key from the login screen

const fmt = (b) => {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), u.length - 1);
  return (b / 1024 ** i).toFixed(i ? 1 : 0) + ' ' + u[i];
};

function toast(msg, erro) {
  const t = $('toast');
  t.textContent = msg; t.className = 'toast' + (erro ? ' erro' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('oculto'), erro ? 7000 : 3500);
}

async function chamar(botao, fn, ...args) {
  if (botao) botao.disabled = true;
  const erroEl = botao && botao.closest('.cartao') ? botao.closest('.cartao').querySelector('.erro-inline') : null;
  if (erroEl) erroEl.classList.add('oculto');
  try {
    const r = await api[fn](...args);
    if (!r.ok) { toast(r.error, true); if (erroEl) { erroEl.textContent = r.error; erroEl.classList.remove('oculto'); } return null; }
    return r.data === undefined ? true : r.data;
  } finally { if (botao) botao.disabled = false; }
}

function mostrar(id) {
  for (const s of document.querySelectorAll('.tela')) s.classList.toggle('oculto', s.id !== id);
}

function drawTrend(canvas, series, maxValue, suffix = '') {
  if (!canvas) return;
  const width = Math.max(280, canvas.clientWidth || 280), height = 150, ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d'); if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width, height);
  const left = 64, right = width - 12, top = 18, bottom = height - 24;
  ctx.font = '11px sans-serif'; ctx.fillStyle = '#9aa6b2'; ctx.strokeStyle = 'rgba(150, 165, 180, .18)';
  for (let i = 0; i <= 4; i++) { const y = top + (bottom - top) * i / 4; ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke(); ctx.fillText(`${Math.round(maxValue * (4 - i) / 4)}${suffix}`, 4, y + 4); }
  for (const item of series) {
    const points = item.values || [];
    if (!points.length) continue;
    ctx.strokeStyle = item.color; ctx.lineWidth = 2; ctx.beginPath(); let started = false;
    points.forEach((value, index) => {
      if (!Number.isFinite(value)) { started = false; return; }
      const x = left + (right - left) * (points.length <= 1 ? 1 : index / (points.length - 1));
      const y = bottom - (bottom - top) * Math.max(0, Math.min(1, value / (maxValue || 1)));
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  let legendX = left;
  for (const item of series) { ctx.fillStyle = item.color; ctx.fillText(item.label, legendX, 12); legendX += ctx.measureText(item.label).width + 18; }
}

function renderPerformanceAnalytics(s) {
  const perf = s.performance || {}, system = perf.system || {}, account = perf.accountHistory || [];
  const sysHistory = system.history || [];
  const currentCpu = system.appCpuPercent;
  $('performanceSummary').textContent = `Tele2Drive main-process CPU ${Number.isFinite(currentCpu) ? `${currentCpu.toFixed(1)}%` : 'measuring'} · system CPU ${Number.isFinite(system.systemCpuPercent) ? `${system.systemCpuPercent.toFixed(1)}%` : 'measuring'} · process RAM ${fmt(system.rssBytes || 0)} (peak ${fmt(system.peakRssBytes || 0)}) · heap ${fmt(system.heapUsedBytes || 0)} · external/buffers ${fmt(system.externalBytes || 0)} / ${fmt(system.arrayBuffersBytes || 0)} · system memory used ${Number.isFinite(system.systemMemoryUsedPercent) ? `${system.systemMemoryUsedPercent.toFixed(1)}%` : 'n/a'}. OS-wide values use Node OS/process counters; history is bounded to the latest samples.`;
  const cpuValues = (key) => sysHistory.map((x) => x[key]);
  drawTrend($('performanceCpuChart'), [
    { label: 'App CPU', color: '#34d399', values: cpuValues('appCpuPercent') },
    { label: 'System CPU', color: '#f59e0b', values: cpuValues('systemCpuPercent') },
  ], 100, '%');
  const memoryMaxMB = Math.max(1, ...sysHistory.map((x) => Math.max(x.rssBytes || 0, x.heapUsedBytes || 0) / 1048576));
  drawTrend($('performanceMemoryChart'), [
    { label: 'Process RSS', color: '#38bdf8', values: sysHistory.map((x) => (x.rssBytes || 0) / 1048576) },
    { label: 'JS heap', color: '#fb7185', values: sysHistory.map((x) => (x.heapUsedBytes || 0) / 1048576) },
  ], memoryMaxMB, ' MB');
  const rates = account.map((x) => Math.max(0, x.uploadBytesPerSecond || 0, x.remoteReadBytesPerSecond || 0) / 1024);
  const maxRate = Math.max(1, ...rates);
  drawTrend($('performanceNetworkChart'), [
    { label: 'Telegram upload', color: '#60a5fa', values: account.map((x) => (x.uploadBytesPerSecond || 0) / 1024) },
    { label: 'Remote read', color: '#c084fc', values: account.map((x) => (x.remoteReadBytesPerSecond || 0) / 1024) },
  ], maxRate, ' KB/s');
  const w = perf.webdav || {}, request = w.requests || {}, t = perf.telegramReads || {}, rc = perf.previewCache || {}, policy = perf.resourcePolicy || {};
  $('performanceActivitySummary').textContent = `Telegram data measured: ${fmt(t.remoteBytes || 0)} fetched (all account readers, including prefetch) / ${fmt(request.write?.totalBytes || 0)} uploaded · observed requests: ${request.read?.active || 0} active WebDAV reads / ${t.active || 0} Telegram chunk reads (${t.queued || 0} queued) · ${request.write?.active || 0} active PUTs (${w.queuedUploads || 0} queued) · HTTP read latency ${request.read?.averageLatencyMs == null ? 'n/a' : `${Math.round(request.read.averageLatencyMs)} ms avg`} / write ${request.write?.averageLatencyMs == null ? 'n/a' : `${Math.round(request.write.averageLatencyMs)} ms avg`} · Telegram chunk latency ${t.remoteReadLatencyMs == null ? 'n/a' : `${Math.round(t.remoteReadLatencyMs)} ms avg (${t.remoteReadLatencySamples} samples)`} · read size ${fmt(request.read?.averageBytes || 0)} avg · access pattern ${request.read?.sequential || 0} sequential / ${request.read?.random || 0} random · RAM cache ${fmt(t.bytes || 0)} (evicted ${fmt(t.ramEvictedBytes || 0)}) · preview-cache evictions ${rc?.evictions || 0} (${fmt(rc?.evictedBytes || 0)}) · prefetch ${t.prefetch?.active || 0} active / ${t.prefetch?.queued || 0} queued · ${t.prefetch?.completed || 0} done / ${t.prefetch?.failed || 0} failed / ${t.prefetch?.cancelled || 0} cancelled; efficiency ${((t.prefetchEfficiency || 0) * 100).toFixed(1)}% · archive jobs ${account.at(-1)?.archiveJobs || 0} · sync ${account.at(-1)?.syncActive ? 'active' : 'idle'} · resource policy ${policy.profile || 'balanced'} / ${policy.pressure || 'normal'} · OS file handles not exposed by this WebDAV API.`;
}

async function resolverConflito(copy, escolha) {
  const rotulo = escolha === 'usar-copia' ? 'Use the copy' : escolha === 'manter-original' ? 'Keep the original' : 'Keep both';
  if (!confirm(`${rotulo} for ${copy}?`)) return;
  const r = await chamar(null, 'resolveConflict', copy, escolha);
  if (r) { toast('Conflict settled.'); searchLibrary(); }
}

function renderRecovery(s) {
  renderPerformanceAnalytics(s);
  const d = s.diagnostics || {};
  const p = s.performance || {}, tgRead = p.telegramReads || {}, webdav = p.webdav || {}, media = webdav.media || {}, preview = p.previewCache;
  const floodSeconds = tgRead.floodWaitUntil ? Math.max(0, Math.ceil((tgRead.floodWaitUntil - Date.now()) / 1000)) : 0;
  const driveStatus = !p.mountedDrive?.mounted ? 'not mounted' : p.mountedDrive.mode === 'rclone'
    ? (p.mountedDrive.rcloneProcessAlive ? 'rclone process running (OS-level health not probed)' : 'rclone process unavailable')
    : 'native WebDAV mount reported (OS-level health not probed)';
  const lines = [
    `Version: ${d.version || '—'}`, `Telegram: ${d.connection || '—'} · API key: ${d.apiKeySource || '—'}`,
    `Drive: ${d.mounted || 'No'} · WinFsp: ${d.winfsp ? 'installed' : 'missing'} · rclone: ${d.rclone ? 'available' : 'missing'} · health: ${driveStatus}`,
    `Encryption: ${d.encryptionEnabled ? (d.encryptionUnlocked ? 'on / unlocked' : 'on / locked') : 'off'}`,
    `Index: ${d.files || 0} file(s), ${fmt(d.bytes || 0)} · checksums: ${d.integrityCoverage?.verified || 0} verified / ${d.integrityCoverage?.legacy || 0} older files without checksum`,
    `Sync conflicts preserved: ${(s.syncConflicts || []).length} · active uploads: ${d.transfers?.active || 0} · queued uploads: ${d.transfers?.queued || 0}`,
    `Remote reads: ${fmt(tgRead.remoteBytes || 0)} Telegram bytes fetched · ${fmt(tgRead.remoteBytesPerSecond || 0)}/s · ${webdav.activeReadRequests || 0} active WebDAV reads · ${tgRead.active || 0} active Telegram chunk reads / ${tgRead.queued || 0} queued`,
    `Read cache: ${fmt(webdav.cacheBytesServed || 0)} WebDAV bytes served from chunk cache · ${((tgRead.cacheHitRatio || 0) * 100).toFixed(1)}% Telegram chunk lookups hit (${tgRead.cacheHits || 0} / ${tgRead.cacheMisses || 0} misses) · RAM ${fmt(tgRead.bytes || 0)} / ${fmt(tgRead.limit || 0)} · message metadata ${tgRead.messageEntries || 0} / ${tgRead.messageLimit || 0} entries · disk previews ${preview ? `${fmt(preview.bytes)} / ${fmt(preview.limite)} (${preview.hits || 0} hits, ${preview.misses || 0} misses)` : 'off'}`,
    `Media range reads: ${media.activeRequests || 0} active / ${media.requests || 0} observed · ${fmt(media.remoteBytesFetched || 0)} Telegram bytes fetched (${fmt(media.remoteBytesPerSecond || 0)}/s) · ${fmt(media.responseBytes || 0)} response bytes · ${fmt(media.cacheBytesServed || 0)} cache-served (${((media.cacheByteRatio || 0) * 100).toFixed(1)}% bytes) · ${((media.cacheHitRatio || 0) * 100).toFixed(1)}% chunk lookups cached · ${media.seekRequests || 0} nonzero-offset requests · first-byte ${media.firstByteLatencyMs === null || media.firstByteLatencyMs === undefined ? 'n/a' : `${Math.round(media.firstByteLatencyMs)} ms`} · range-first-byte ${media.seekFirstByteLatencyMs === null || media.seekFirstByteLatencyMs === undefined ? 'n/a' : `${Math.round(media.seekFirstByteLatencyMs)} ms`} · ${media.errors || 0} read errors. Request-level only; shared Telegram chunks are attributed to the fetch initiator and playback buffering is not observable here.`,
    `Uploads: ${fmt(webdav.uploadBytesPerSecond || 0)}/s · ${webdav.activeUploads || 0} active / ${webdav.queuedUploads || 0} queued · failures ${webdav.uploadFailures || 0} uploads / ${webdav.uploadCleanupErrors || 0} cleanup · read errors ${tgRead.networkErrors || 0} Telegram / ${webdav.networkErrors || 0} WebDAV`,
    `WebDAV requests: ${webdav.requests?.read?.requests || 0} reads · ${webdav.requests?.read?.averageLatencyMs == null ? 'n/a' : `${Math.round(webdav.requests.read.averageLatencyMs)} ms average latency`} · avg size ${fmt(webdav.requests?.read?.averageBytes || 0)} · ${webdav.requests?.read?.sequential || 0} sequential / ${webdav.requests?.read?.random || 0} random · writes ${webdav.requests?.write?.requests || 0} (${webdav.requests?.write?.failed || 0} failed) · handles unavailable`,
    `Resource policy: ${p.resourcePolicy?.profile || s.resourceProfile || 'balanced'} · pressure ${p.resourcePolicy?.pressure || 'normal'} · max Telegram reads ${p.resourcePolicy?.maxTelegramReads ?? 'n/a'} · background reads ${p.resourcePolicy?.maxBackgroundReads ?? 'n/a'} · upload slots ${p.resourcePolicy?.maxConcurrentUploads ?? 'n/a'} · optional prefetch ${tgRead.prefetch?.enabled ? 'enabled' : 'disabled'} (${tgRead.prefetch?.dropped || 0} stale queued jobs dropped) · in-flight duplicate requests shared ${tgRead.deduplicatedRequests || 0}`,
    `Telegram FloodWait: ${floodSeconds ? `waiting (${floodSeconds}s remaining)` : 'none active'} · ${tgRead.floodWaits || 0} observed`,
    `Active file handles: not exposed by the WebDAV/rclone API; active WebDAV reads above are request counts, not WinFsp handles.`,
    `Top remote-read files: ${(webdav.files || []).slice(0, 5).map((file) => `${file.path} (${fmt(file.remoteBytes)} remote, ${file.cacheHits} cache hits / ${file.cacheMisses} misses)`).join(' · ') || 'no measured reads yet'}`,
    `Last sync: ${d.lastSync ? quando(d.lastSync) : 'never'}`,
    `Measured health: account ${d.health?.account || 'unknown'} · Telegram transport ${d.health?.telegramTransport || 'not measured'} · WebDAV ${d.health?.webdav || 'not started'} · mount OS accessibility ${d.health?.driveMount?.osAccessibility || 'not probed'} · index ${d.health?.index || 'unknown'}`,
    `Recovery: ${d.health?.reconnectAttempts || 0} current reconnect attempt(s) · last Telegram success ${d.health?.lastTelegramSuccessAt ? quando(d.health.lastTelegramSuccessAt) : 'not observed this run'} · last error ${d.health?.lastTelegramErrorAt ? quando(d.health.lastTelegramErrorAt) + ` (${d.health.lastTelegramError || 'details unavailable'})` : 'none observed'}`,
    `Persistent upload journal: ${d.operationJournal?.available === false ? `unavailable — ${d.operationJournal.warning || 'review required'}` : `${d.operationJournal?.count || 0} retained operation(s) · ${Object.entries(d.operationJournal?.counts || {}).map(([state, count]) => `${state} ${count}`).join(' · ') || 'no entries'}`} · interrupted writes require manual verification; never replayed automatically.`,
  ];
  $('diagnostics').textContent = lines.join('\n');
  const check = s.integrityCheck;
  $('btVerifyIntegrity').disabled = !!check && !check.finishedAt;
  $('integrityStatus').textContent = !check ? 'No integrity check has been run in this session.'
    : check.finishedAt ? `Finished: ${check.verified} verified · ${check.legacy} older/unverifiable · ${check.missing} missing · ${check.mismatched} mismatch · ${check.errors} error(s).`
      : `Checking ${check.checked}/${check.total}: ${check.currentPath || 'starting…'}`;
  const issues = $('integrityIssues');
  issues.replaceChildren();
  for (const issue of (check?.issues || [])) {
    const row = document.createElement('div'); row.className = 'overview-row';
    row.textContent = `${issue.path} — ${issue.status}`;
    issues.appendChild(row);
  }
  if (check?.issues?.length >= 1000) {
    const more = document.createElement('p'); more.className = 'dica'; more.textContent = 'Showing the first 1,000 integrity issues.'; issues.appendChild(more);
  }
  const list = $('syncConflicts');
  const conflicts = s.syncConflicts || [];
  list.replaceChildren();
  if (!conflicts.length) list.innerHTML = '<p class="vazio">No conflicting edits found.</p>';
  else for (const c of conflicts) {
    const row = document.createElement('div'); row.className = 'file-result';
    const nome = document.createElement('span'); nome.className = 'file-path';
    nome.textContent = `${c.original} → ${c.copy}`;
    const usar = document.createElement('button'); usar.className = 'sec'; usar.textContent = 'Use the copy';
    usar.title = 'Replace the original with the other version (the replaced content stays in History)';
    usar.onclick = () => resolverConflito(c.copy, 'usar-copia');
    const manter = document.createElement('button'); manter.className = 'sec'; manter.textContent = 'Keep original';
    manter.onclick = () => resolverConflito(c.copy, 'manter-original');
    const ambos = document.createElement('button'); ambos.className = 'sec'; ambos.textContent = 'Keep both';
    ambos.onclick = () => resolverConflito(c.copy, 'manter-ambos');
    row.append(nome, usar, manter, ambos);
    list.appendChild(row);
  }
}

let libraryTimer = null;
let librarySearchId = 0;
async function searchLibrary() {
  const requestId = ++librarySearchId;
  const el = $('driveResults');
  el.setAttribute('aria-busy', 'true');
  el.innerHTML = '<p class="vazio">Searching your drive…</p>';
  const r = await chamar(null, 'searchFiles', {
    query: $('driveSearch').value,
    favoritesOnly: $('favoritesOnly').checked,
    kind: $('searchKind') ? $('searchKind').value : 'all',
    sizeRange: $('searchSize') ? $('searchSize').value : 'all',
    dateRange: $('searchDate') ? $('searchDate').value : 'all',
  });
  if (requestId !== librarySearchId) return;
  el.setAttribute('aria-busy', 'false');
  if (!r) { el.innerHTML = '<p class="vazio">Search failed. Check the connection and try again.</p>'; return; }
  el.innerHTML = '';
  if (!r.length) { el.innerHTML = '<p class="vazio">No files found.</p>'; return; }
  const total = r[0] && Number.isFinite(r[0].total) ? r[0].total : r.length;
  const resumo = document.createElement('p'); resumo.className = 'dica';
  resumo.textContent = total > r.length ? `Showing ${r.length} of ${total} match(es), best match first.` : `${total} match(es), best match first.`;
  el.appendChild(resumo);
  for (const f of r) {
    const row = document.createElement('div'); row.className = 'file-result';
    const name = document.createElement('span'); name.className = 'file-path'; name.textContent = f.path;
    const size = document.createElement('small'); size.textContent = f.type === 'dir' ? 'folder' : fmt(f.size);
    const fav = document.createElement('button'); fav.className = 'sec'; fav.textContent = f.favorite ? '★' : '☆'; fav.title = f.favorite ? 'Remove favorite' : 'Add favorite';
    fav.onclick = async () => { if (await chamar(fav, 'setFavorite', f.path, !f.favorite)) searchLibrary(); };
    const open = document.createElement('button'); open.className = 'sec'; open.textContent = 'Open';
    open.onclick = async () => { const x = await chamar(open, 'openDriveFile', f.path); if (x && typeof x === 'string') toast(x, true); };
    if (f.type === 'dir') { row.append(name, size, fav, open); el.appendChild(row); continue; }
    const hist = document.createElement('button'); hist.className = 'sec'; hist.textContent = 'History';
    hist.title = 'See and restore earlier versions of this file';
    hist.onclick = () => abrirVersoes(f.path);
    row.append(name, size, fav, hist, open); el.appendChild(row);
  }
}
let archiveExtractor = null;
let archiveListExpanded = false;
function renderArchives(s) {
  const list = $('archiveList'); if (!list) return;
  list.classList.toggle('expanded', archiveListExpanded);
  const allArchives = s.archives || [];
  const query = $('archiveSearch').value.trim().toLocaleLowerCase();
  const archives = allArchives.filter((archive) => !query || [archive.name, archive.family, archive.entryPath, ...archive.parts.map((p) => p.name)]
    .some((value) => String(value || '').toLocaleLowerCase().includes(query)));
  const visibleArchives = archiveListExpanded ? archives : archives.slice(0, 4);
  const rc = s.rangeCache;
  const cacheLabel = rc ? ` · RAM range cache ${fmt(rc.bytes)} / ${fmt(rc.limit)} · remote reads ${rc.active} active, ${rc.queued} queued` : '';
  $('archiveToolStatus').textContent = (archiveExtractor
    ? `Ready: ${archiveExtractor.kind === 'winrar' ? 'WinRAR' : '7-Zip'} · remote reads use the mounted drive.`
    : 'No supported 7-Zip or WinRAR command-line extractor was found. Install one and reopen this view.') + cacheLabel;
  list.replaceChildren();
  if (!archives.length) {
    const empty = document.createElement('p'); empty.className = 'vazio';
    const message = allArchives.length ? 'No archives match your filter.' : 'No supported archives detected in the current index.';
    empty.textContent = s.language === 'si' ? siText[message] : message;
    list.appendChild(empty);
  }
  for (const archive of visibleArchives) {
    const row = document.createElement('div'); row.className = 'archive-row';
    const info = document.createElement('div'); info.className = 'archive-info';
    const title = document.createElement('b'); title.textContent = archive.name;
    const missingText = archive.missingVolumes?.length ? ` · ⚠ Missing volume(s): ${archive.missingVolumes.map((n) => n === 0 ? (archive.scheme === 'zip-z' ? '.zip' : '.rar') : `${archive.scheme === 'rar-part' ? 'part ' : 'volume '}${String(n).padStart(3, '0')}`).join(', ')}` : '';
    const sourceText = archive.sourceIssues?.length ? ` · ⚠ Source index issue: ${archive.sourceIssues[0].reason}` : '';
    const ambiguousText = archive.ambiguous ? ' · ⚠ Duplicate/conflicting volume names' : '';
    const details = document.createElement('small'); details.textContent = `${archive.family} · ${archive.count} volume${archive.count === 1 ? '' : 's'} · ${fmt(archive.size)}${missingText}${sourceText}${ambiguousText} · ${archive.parts.map((p) => p.name).join(', ')}`;
    info.append(title, details);
    const actions = document.createElement('div'); actions.className = 'archive-actions';
    const test = document.createElement('button'); test.className = 'sec'; test.textContent = 'Test';
    test.disabled = !archiveExtractor || !s.mounted; test.title = !s.mounted ? 'Mount the drive first' : (!archiveExtractor ? 'Install 7-Zip or WinRAR' : 'Read the archive remotely and check its integrity without extracting it');
    test.onclick = async () => {
      if (!confirm('Testing reads the archive data from Telegram and may use network data close to the archive size. It does not create extracted files. Continue?')) return;
      const job = await chamar(test, 'testArchive', archive.entryPath);
      if (job) toast('Archive integrity test started.');
    };
    const open = document.createElement('button'); open.className = 'sec'; open.textContent = 'Open';
    open.disabled = !s.mounted; open.title = 'Open the first archive volume with its Windows file association';
    open.onclick = async () => { const result = await chamar(open, 'openDriveFile', archive.entryPath); if (typeof result === 'string' && result) toast(result, true); };
    const extract = document.createElement('button'); extract.className = 'prim'; extract.textContent = 'Extract…';
    extract.disabled = !archiveExtractor || !s.mounted || !archive.complete;
    extract.title = !archive.complete ? (archive.missingVolumes?.length ? 'One or more archive volumes are missing' : archive.ambiguous ? 'Duplicate or conflicting volume names make this set ambiguous' : 'One or more indexed volume sources could not be verified') : (!s.mounted ? 'Mount the drive first' : (!archiveExtractor ? 'Install 7-Zip or WinRAR' : 'Choose a local extraction destination'));
    extract.onclick = async () => {
      const job = await chamar(extract, 'extractArchive', archive.entryPath);
      if (job) toast(`Extraction started: ${archive.name}`);
    };
    const browse = document.createElement('button'); browse.className = 'sec'; browse.textContent = 'Browse';
    browse.disabled = !archiveExtractor || !s.mounted;
    browse.title = !s.mounted ? 'Mount the drive first' : (!archiveExtractor ? 'Install 7-Zip or WinRAR' : 'List the archive members without extracting anything');
    browse.onclick = () => abrirMembros(archive);
    actions.append(browse, test, open, extract); row.append(info, actions); list.appendChild(row);
  }
  const more = $('archiveMore');
  more.classList.toggle('oculto', archives.length <= 4);
  if (archives.length > 4) {
    const moreText = archiveListExpanded ? 'Show less' : 'See more...';
    more.textContent = s.language === 'si' ? siText[moreText] : moreText;
    more.setAttribute('aria-expanded', String(archiveListExpanded));
  }
  const jobs = $('archiveJobs'); jobs.replaceChildren();
  const active = s.archiveJobs || [];
  if (!active.length) jobs.innerHTML = '<p class="vazio">No extraction jobs yet.</p>';
  for (const j of active.slice().reverse()) {
    const row = document.createElement('div'); row.className = 'archive-row';
    const info = document.createElement('div'); info.className = 'archive-info';
    const title = document.createElement('b'); title.textContent = `${j.archive.split(/[\\\\/]/).pop()} · ${j.status}`;
    const details = document.createElement('small');
    details.title = 'Telegram read counts remote bytes fetched for this archive job; repeated reads served from RAM are excluded. A remote chunk shared by concurrent readers is attributed to the request that started the fetch.';
    const readStats = j.readStats ? ` · Telegram read ${fmt(j.readStats.bytes)} · ${fmt(j.readStats.bytesPerSecond)}/s · ${j.readStats.active} active${j.readStats.errors?.length ? ` · Read error: ${j.readStats.errors[j.readStats.errors.length - 1].message}` : ''}` : '';
    const archiveMetrics = [
      j.operation !== 'test' && Number.isFinite(j.outputBytes) ? `Output written ${fmt(j.outputBytes)}` : '',
      j.operation !== 'test' && Number.isFinite(j.estimatedOutputBytes) ? `Estimated unpacked ${fmt(j.estimatedOutputBytes)}` : '',
      Number.isFinite(j.availableBytesBefore) ? `${fmt(j.availableBytesBefore)} free before extraction` : '',
    ].filter(Boolean).join(' · ');
    const jobMetrics = `${archiveMetrics ? ` · ${archiveMetrics}` : ''}${readStats}`;
    if (j.status === 'failed') details.textContent = [j.error || 'Archive operation failed', j.cleanupError, archiveMetrics, readStats].filter(Boolean).join(' · ');
    else if (j.status === 'cancelling') details.textContent = `Stopping operation and removing partial output…${jobMetrics}`;
    else if (j.status === 'cancelled') details.textContent = `${j.cleanupError || (j.outputDirectory ? 'Cancelled; partial output removed.' : 'Cancelled before output was created.')}${jobMetrics}`;
    else if (j.operation === 'test' && j.status === 'completed') details.textContent = `Integrity test passed · no extracted files${readStats}`;
    else if (j.operation === 'test') details.textContent = `Integrity test ${j.status}${readStats}`;
    else details.textContent = `${j.outputDirectory || j.destination} · ${j.status}${jobMetrics}`;
    info.append(title, details); row.append(info);
    const actions = document.createElement('div'); actions.className = 'archive-actions';
    const activeJob = ['running', 'testing', 'paused', 'validating', 'cancelling'].includes(j.status);
    if (j.status === 'running' || j.status === 'testing' || j.status === 'paused') {
      const control = document.createElement('button'); control.className = 'sec';
      const label = j.status === 'paused' ? 'Resume' : 'Pause';
      control.textContent = s.language === 'si' ? siText[label] : label;
      control.disabled = !!j.controlBusy;
      control.onclick = async () => {
        const changed = await chamar(control, j.status === 'paused' ? 'resumeArchiveJob' : 'pauseArchiveJob', j.id);
        if (changed) {
          const message = j.status === 'paused' ? 'Extraction resumed' : 'Extraction paused';
          toast(s.language === 'si' ? siText[message] : message);
        }
      };
      actions.appendChild(control);
    }
    if (activeJob && j.status !== 'cancelling') {
      const cancel = document.createElement('button'); cancel.className = 'sec';
      cancel.textContent = s.language === 'si' ? siText.Cancel : 'Cancel';
      cancel.disabled = !!j.controlBusy;
      cancel.onclick = async () => {
        const result = await chamar(cancel, 'cancelArchiveJob', j.id);
        if (result) {
          const message = result.cleanupError ? `Cancelled, but partial output may remain: ${result.cleanupError}` : (j.operation === 'test' ? 'Archive test cancelled.' : 'Extraction cancelled. Partial output removed.');
          toast(s.language === 'si' && !result.cleanupError ? siText[message] : message, !!result.cleanupError);
        }
      };
      actions.appendChild(cancel);
    }
    if (actions.childElementCount) row.appendChild(actions);
    jobs.appendChild(row);
  }
}
$('archiveMore').addEventListener('click', () => {
  archiveListExpanded = !archiveListExpanded;
  if (!archiveListExpanded) $('archiveList').scrollTop = 0;
  if (estado) renderArchives(estado);
});
$('archiveSearch').addEventListener('input', () => {
  archiveListExpanded = false;
  if (estado) renderArchives(estado);
});

// ---------- files browser and previews (phase 5) ----------
let pastaAtual = null;       // path shown in the Files card
let pastaCarregando = false;
let pastaTentada = false;   // a listing was attempted; render() must not retry on every log tick
let previaCaminho = null;    // file open in the preview dialog
let previaCarregando = false;
let previaFoco = null;       // element that opened the dialog, to give focus back on close
const MAX_LISTA_ARQUIVOS = 300;   // rows rendered per folder
const MAX_MEMBROS_ARQUIVO = 500;  // rows rendered per archive listing
const rotuloPrevia = {
  imagem: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF', texto: 'Text',
  codigo: 'Source code', markdown: 'Markdown', arquivo: 'File', pasta: 'Folder',
};

function linhaArquivo(entrada) {
  const row = document.createElement('div');
  row.className = 'file-result';
  const nome = document.createElement('span');
  nome.className = 'file-path';
  nome.textContent = (entrada.type === 'dir' ? '📁 ' : '') + entrada.name;
  const detalhe = document.createElement('small');
  detalhe.textContent = entrada.type === 'dir' ? 'folder' : `${fmt(entrada.size)} · ${rotuloPrevia[entrada.previa] || 'File'}`;
  const botao = document.createElement('button');
  botao.className = entrada.type === 'dir' ? 'sec' : 'prim';
  botao.textContent = entrada.type === 'dir' ? 'Open' : 'Preview';
  botao.onclick = () => (entrada.type === 'dir' ? abrirPasta(entrada.path) : abrirPrevia(entrada.path));
  nome.style.cursor = 'pointer';
  nome.onclick = botao.onclick;
  row.append(nome, detalhe, botao);
  if (entrada.type === 'file') {
    const abrir = document.createElement('button');
    abrir.className = 'sec'; abrir.textContent = 'Open';
    abrir.title = 'Open with the Windows app that owns this file type (needs the drive mounted)';
    abrir.onclick = async () => { const x = await chamar(abrir, 'openDriveFile', entrada.path); if (typeof x === 'string' && x) toast(x, true); };
    const hist = document.createElement('button');
    hist.className = 'sec'; hist.textContent = 'History';
    hist.onclick = () => abrirVersoes(entrada.path);
    row.append(abrir, hist);
  }
  return row;
}

async function abrirPasta(caminho = '/') {
  const lista = $('filesLista');
  if (!lista || pastaCarregando) return;
  pastaCarregando = true;
  pastaTentada = true;
  lista.setAttribute('aria-busy', 'true');
  const r = await chamar(null, 'listFolder', caminho);
  pastaCarregando = false;
  lista.setAttribute('aria-busy', 'false');
  if (!r) { lista.innerHTML = '<p class="vazio">Could not read that folder. Mount the drive or refresh.</p>'; return; }
  pastaAtual = r.path || caminho;
  const trilhaDados = Array.isArray(r.breadcrumb) && r.breadcrumb.length ? r.breadcrumb : [{ name: 'Drive', path: '/' }];
  const trilha = $('filesBreadcrumb');
  trilha.replaceChildren();
  trilhaDados.forEach((parte, i) => {
    if (i) { const sep = document.createElement('span'); sep.textContent = ' / '; sep.className = 'dica'; trilha.appendChild(sep); }
    const b = document.createElement('button');
    b.className = 'link'; b.textContent = parte.name;
    b.onclick = () => abrirPasta(parte.path);
    trilha.appendChild(b);
  });
  lista.replaceChildren();
  const entradas = Array.isArray(r.entries) ? r.entries : [];
  if (!entradas.length) { lista.innerHTML = '<p class="vazio">This folder is empty.</p>'; return; }
  const resumo = document.createElement('p');
  resumo.className = 'dica';
  const total = Number.isFinite(r.total) ? r.total : entradas.length;
  resumo.textContent = `${total} item(s) · ${entradas.filter((x) => x.type === 'dir').length} folder(s)`;
  lista.appendChild(resumo);
  // A folder with thousands of entries must not freeze the window: the list is capped and says so.
  const limite = Math.min(entradas.length, MAX_LISTA_ARQUIVOS);
  for (const entrada of entradas.slice(0, limite)) lista.appendChild(linhaArquivo(entrada));
  if (entradas.length > limite) {
    const aviso = document.createElement('p');
    aviso.className = 'dica';
    aviso.textContent = `Showing the first ${limite} of ${entradas.length}. Use search to narrow it down, or open the folder in Explorer.`;
    lista.appendChild(aviso);
  }
}

function metaPrevia(info) {
  return [rotuloPrevia[info.previa] || 'File', info.mime, info.size ? fmt(info.size) : '',
    info.mtime ? new Date(info.mtime).toLocaleString() : ''].filter(Boolean).join(' · ');
}

function cartaoSemPrevia(info, motivo) {
  const caixa = document.createElement('div');
  caixa.className = 'previa-fallback';
  const titulo = document.createElement('b');
  titulo.textContent = 'No inline preview for this file';
  const texto = document.createElement('p');
  texto.textContent = motivo || 'Open it with the app that owns this format. Nothing is uploaded or converted to make a preview.';
  const meta = document.createElement('p');
  meta.className = 'dica';
  meta.textContent = metaPrevia(info);
  caixa.append(titulo, texto, meta);
  return caixa;
}

async function abrirPrevia(caminho) {
  if (previaCarregando) return;
  previaCarregando = true;
  previaCaminho = caminho;
  previaFoco = document.activeElement;
  const dlg = $('dlgPreview');
  const corpo = $('previewCorpo');
  corpo.setAttribute('aria-busy', 'true');
  $('dlgPreviewTitulo').textContent = caminho.slice(caminho.lastIndexOf('/') + 1);
  $('previewMeta').textContent = 'Reading the preview…';
  corpo.replaceChildren();
  if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
  try {
  const info = await chamar(null, 'previewInfo', caminho);
  if (!info) { corpo.appendChild(cartaoSemPrevia({ previa: 'arquivo', size: 0 }, 'The file could not be read from the index.')); return; }
  $('previewMeta').textContent = metaPrevia(info);
  const tipo = info.previa;
  if (tipo === 'imagem') {
    const img = document.createElement('img');
    img.className = 'previa-imagem'; img.alt = caminho; img.src = info.url;
    img.onerror = () => corpo.replaceChildren(cartaoSemPrevia(info, 'The image could not be decoded here. The signed link may have expired — reopen the file.'));
    corpo.appendChild(img);
    return;
  }
  if (tipo === 'video' || tipo === 'audio') {
    const media = document.createElement(tipo === 'video' ? 'video' : 'audio');
    media.controls = true; media.src = info.url; media.preload = 'metadata';
    if (tipo === 'video') media.className = 'previa-video';
    media.onerror = () => corpo.replaceChildren(cartaoSemPrevia(info, 'This format is not decodable by the built-in player. Open it with the default app instead.'));
    corpo.appendChild(media);
    return;
  }
  if (tipo === 'pdf') {
    const frame = document.createElement('iframe');
    frame.className = 'previa-pdf'; frame.title = caminho; frame.src = info.url;
    corpo.appendChild(frame);
    return;
  }
  if (tipo === 'texto' || tipo === 'codigo' || tipo === 'markdown') {
    corpo.innerHTML = '<p class="vazio">Loading text…</p>';
    const r = await chamar(null, 'previewText', caminho);
    if (!r) { corpo.replaceChildren(cartaoSemPrevia(info, 'The text could not be read.')); return; }
    if (r.binario) { corpo.replaceChildren(cartaoSemPrevia(info, 'This file looks binary, so it is not shown as text.')); return; }
    corpo.replaceChildren();
    const alvo = document.createElement(tipo === 'markdown' ? 'article' : 'pre');
    alvo.className = tipo === 'markdown' ? 'previa-md' : 'previa-codigo';
    // Both helpers escape their input; the renderer never sees raw markup from the file.
    alvo.innerHTML = r.html || '';
    corpo.appendChild(alvo);
    if (r.truncado) {
      const aviso = document.createElement('p');
      aviso.className = 'dica';
      aviso.textContent = `Showing the first ${fmt(r.lido)} of ${fmt(info.size)}. Open the file with the default app to read the rest.`;
      corpo.appendChild(aviso);
    }
    return;
  }
  corpo.appendChild(cartaoSemPrevia(info, tipo === 'pasta' ? 'Folders are opened in the Files list, not previewed.' : ''));
  } finally {
    previaCarregando = false;
    corpo.setAttribute('aria-busy', 'false');
  }
}

function fecharPrevia() {
  const d = $('dlgPreview');
  const v = $('previewCorpo').querySelector('video, audio'); if (v) v.pause();
  if (typeof d.close === 'function') { if (d.open) d.close(); } else d.removeAttribute('open');
  $('previewCorpo').replaceChildren();
  previaCaminho = null;
  previaCarregando = false;
  if (previaFoco && typeof previaFoco.focus === 'function') previaFoco.focus();
  previaFoco = null;
}
$('btPreviewFechar').onclick = fecharPrevia;
$('dlgPreview').addEventListener('close', () => {
  const v = $('previewCorpo').querySelector('video, audio'); if (v) v.pause();
  $('previewCorpo').replaceChildren();
});
$('btPreviewAbrir').onclick = async () => {
  if (!previaCaminho) return;
  const x = await chamar($('btPreviewAbrir'), 'openDriveFile', previaCaminho);
  if (typeof x === 'string' && x) toast(x, true);
};
$('btPreviewHist').onclick = () => { if (previaCaminho) abrirVersoes(previaCaminho); };
$('btFilesRaiz').onclick = () => abrirPasta('/');

/** Archive Center > Browse: member list from the 7-Zip/WinRAR listing, nothing extracted. */
async function abrirMembros(arquivo) {
  const dlg = $('dlgPreview');
  const corpo = $('previewCorpo');
  previaCaminho = null;
  $('dlgPreviewTitulo').textContent = arquivo.name;
  $('previewMeta').textContent = 'Reading the archive index…';
  corpo.replaceChildren();
  if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
  const r = await chamar(null, 'archiveMembers', arquivo.entryPath);
  if (!r) { corpo.innerHTML = '<p class="vazio">The archive contents could not be listed.</p>'; return; }
  $('previewMeta').textContent = `${r.memberCount} member(s) · ${fmt(r.unpackedBytes || 0)} unpacked · ${r.extractor === 'winrar' ? 'WinRAR' : '7-Zip'} listing${r.encrypted ? ' · encrypted' : ''}`;
  corpo.replaceChildren();
  const tabela = document.createElement('table');
  tabela.className = 'previa-tabela';
  const cab = document.createElement('tr');
  for (const titulo of ['Member', 'Size', 'Packed']) {
    const th = document.createElement('th'); th.textContent = titulo; cab.appendChild(th);
  }
  tabela.appendChild(cab);
  const membros = r.members.slice(0, MAX_MEMBROS_ARQUIVO);
  for (const m of membros) {
    const tr = document.createElement('tr');
    const nome = document.createElement('td'); nome.textContent = m.path;
    const tam = document.createElement('td'); tam.textContent = m.folder ? 'folder' : fmt(m.size || 0);
    const pack = document.createElement('td'); pack.textContent = Number.isFinite(m.packedSize) ? fmt(m.packedSize) : '';
    tr.append(nome, tam, pack); tabela.appendChild(tr);
  }
  corpo.appendChild(tabela);
  if (r.memberCount > membros.length) {
    const aviso = document.createElement('p');
    aviso.className = 'dica';
    aviso.textContent = `Showing the first ${membros.length} of ${r.memberCount} members. Extract the archive to see them all.`;
    corpo.appendChild(aviso);
  }
  if (r.missingVolumes && r.missingVolumes.length) {
    const aviso = document.createElement('p');
    aviso.className = 'dica';
    aviso.textContent = 'This set is missing at least one volume, so the listing may be incomplete.';
    corpo.appendChild(aviso);
  }
}

// ---------- Android / LAN access (phase 9) ----------
function renderLan(lan) {
  if (!lan || !$('lanEstado')) return;
  if (document.activeElement !== $('lanAtivo')) $('lanAtivo').checked = !!lan.ativo;
  if (document.activeElement !== $('lanPorta')) $('lanPorta').value = String(lan.porta || 8484);
  const partes = [];
  partes.push(lan.ativo ? 'On' : 'Off (the server answers on 127.0.0.1 only)');
  if (lan.ativo) {
    if (!lan.ip) partes.push('no network address: connect to Wi-Fi or Ethernet first');
    else if (lan.ligado) partes.push(`address ${lan.url} · user ${lan.utilizador} · password = this session's token`);
    else partes.push(`will answer on ${lan.url} once the drive/server is running`);
    if (lan.ativo && lan.porta < 1024) partes.push('ports below 1024 need administrator rights');
  }
  $('lanEstado').textContent = partes.join(' · ');
}
$('btLanSalvar').onclick = async () => {
  const ativo = $('lanAtivo').checked;
  const porta = Number($('lanPorta').value) || 8484;
  if (ativo && !confirm(`Allow any device on this network to reach the drive on port ${porta}? Every request needs the session password, and the traffic is not encrypted.`)) return;
  const r = await chamar($('btLanSalvar'), 'lanSalvar', { ativo, porta });
  if (!r) return;
  renderLan(r);
  if (estado) estado.lan = r;
  toast(ativo ? `LAN access on: ${r.url || 'no address yet'}` : 'LAN access off.');
};
$('btLanCopiar').onclick = async () => {
  const r = await chamar($('btLanCopiar'), 'lanCopiar');
  if (r) toast(`Connection details copied (${r.url}). Paste them into the phone app.`);
};

// ---------- Android contract (phase 7) ----------
let contratoCache = null;
async function carregarContratoAndroid() {
  const alvo = $('andResumo');
  if (!alvo) return;
  if (!contratoCache) contratoCache = await chamar(null, 'androidContract');
  const r = contratoCache;
  if (!r) { alvo.textContent = 'The contract could not be read.'; return; }
  const s = r.resumo;
  alvo.textContent = `Contract v${s.contrato} · index v${s.versaoIndice} (${s.arquivoIndice}) · ${s.cifra} · parts up to ${(s.pedacoMaximoBytes / 1024).toFixed(0)} KiB · dedupe from ${(s.dedupeMinimoBytes / 1048576).toFixed(0)} MiB. ${s.nota}`;
  $('andDetalhe').textContent = JSON.stringify(r.contrato, null, 2);
}
$('btAndSalvar').onclick = async () => {
  const caminho = await chamar($('btAndSalvar'), 'salvarContratoAndroid');
  if (caminho) toast(`Contract saved to ${caminho}`);
};
$('btAndValidar').onclick = async () => {
  const r = await chamar($('btAndValidar'), 'validarIndice');
  if (!r) return;
  const alvo = $('andResultado');
  if (r.ok) {
    alvo.textContent = `${r.arquivo} matches contract v${(contratoCache && contratoCache.resumo.contrato) || 1}.`;
    toast('The snapshot follows the contract.');
  } else {
    const amostra = r.problemas.slice(0, 5).map((p) => `${p.caminho || '(root)'}: ${p.motivo}`).join(' · ');
    alvo.textContent = `${r.problemas.length} problem(s): ${amostra}`;
    toast('The snapshot does not follow the contract.', true);
  }
};

function renderTrash(items = []) {
  const el = $('recycleList'); if (!el) return;
  const sig = JSON.stringify(items);
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig; el.innerHTML = '';
  if (!items.length) { el.innerHTML = '<p class="vazio">Recycle Bin is empty.</p>'; return; }
  for (const item of items) {
    const row = document.createElement('div'); row.className = 'file-result';
    const label = document.createElement('span'); label.className = 'file-path'; label.textContent = item.path;
    const meta = document.createElement('small'); meta.textContent = `${item.files} file(s) · deleted ${new Date(item.deletedAt).toLocaleDateString()}`;
    const restore = document.createElement('button'); restore.className = 'sec'; restore.textContent = 'Restore';
    restore.onclick = async () => { if (await chamar(restore, 'restoreTrash', item.id)) { toast('Restored from Recycle Bin.'); el.dataset.sig = ''; } };
    const del = document.createElement('button'); del.className = 'perigo'; del.textContent = 'Delete';
    del.onclick = async () => { if (confirm(`Permanently delete ${item.path}?`)) { if (await chamar(del, 'emptyTrash', item.id)) { toast('Permanently deleted.'); el.dataset.sig = ''; } } };
    row.append(label, meta, restore, del); el.appendChild(row);
  }
}

const overviewExpanded = { largestFiles: false, recentFiles: false };
function renderOverview(id, items, collapsedLimit = Infinity) {
  const el = $(id); el.innerHTML = '';
  if (!items || !items.length) { el.textContent = 'No files yet.'; return; }
  const expandable = Number.isFinite(collapsedLimit) && items.length > collapsedLimit;
  const expanded = overviewExpanded[id] === true;
  const visible = expandable && !expanded ? items.slice(0, collapsedLimit) : items;
  for (const f of visible) {
    const row = document.createElement('div'); row.className = 'overview-row';
    const p = document.createElement('span'); p.textContent = f.path;
    const size = document.createElement('span'); size.textContent = fmt(f.size);
    row.append(p, size); el.appendChild(row);
  }
  if (expandable) {
    const more = document.createElement('button');
    more.className = 'sec overview-more';
    more.textContent = expanded ? 'Show less' : 'See more...';
    more.setAttribute('aria-expanded', String(expanded));
    more.onclick = () => { overviewExpanded[id] = !expanded; renderOverview(id, items, collapsedLimit); };
    el.appendChild(more);
  }
}

function renderAccountSelector(s) {
  const select = $('accountSelect');
  const accounts = s.accounts || [];
  const signature = accounts.map((a) => `${a.id}:${a.name}:${a.letter}:${a.mounted}`).join('|');
  if (select.dataset.signature !== signature) {
    select.replaceChildren(...accounts.map((a) => new Option(`${a.name} · ${a.letter}:${a.mounted ? ' mounted' : ''}`, a.id)));
    select.dataset.signature = signature;
  }
  if (s.accountId && accounts.some((a) => a.id === s.accountId)) select.value = s.accountId;
  $('accountSelect').classList.toggle('oculto', accounts.length < 2);
}

let helloPedido = false;
/** Asks the main process for the cached Windows Hello state; render() stays synchronous. */
function pedirHelloInfo(forcar = false) {
  if (helloPedido && !forcar) return;
  helloPedido = true;
  chamar(null, 'helloInfo', forcar).then((r) => {
    if (!r || !estado) return;
    if (estado.lock) { estado.lock.helloDisponivel = !!r.disponivel; estado.lock.helloMotivo = r.motivo || null; }
    if (estado.locked) mostrarBloqueio(estado.lock || {});
    else renderLock(estado.lock);
  }).catch(() => {});
}

function render(s) {
  estado = s;
  if (s && s.locked) {
    mostrarBloqueio(s.lock || { locked: true });
    if (s.lock && s.lock.hello) pedirHelloInfo();
    return;
  }
  esconderBloqueio();
  renderAccountSelector(s);
  document.body.classList.toggle('light', s.theme === 'light');
  document.documentElement.dataset.glass = ['low', 'balanced', 'high', 'off'].includes(s.glass) ? s.glass : (document.documentElement.dataset.glass || 'balanced');
  setLanguage(s.language || 'en');
  renderTrash(s.recycleBin || []);
  renderRecovery(s);
  const logado = s.status === 'conectado' || s.status === 'montado';
  renderRota(s.connection);
  renderLock(s.lock);
  if (s.lock && s.lock.enabled) pedirHelloInfo();
  if (s.versao) $('versaoApp').textContent = 'v' + s.versao;
  // The header carries navigation only after sign-in. Before that the window has a single job —
  // take the app key (public build) or show the QR code — so Options and Log stay out of the way.
  document.querySelector('nav').classList.toggle('oculto', !logado);
  document.querySelectorAll('.nav').forEach((b) => b.classList.remove('oculto'));
  $('usuario').innerHTML = s.user ? `Signed in as<br><b></b>` : '';
  if (s.user) $('usuario').querySelector('b').textContent = s.user.name || s.user.phone;

  const semChave = !s.hasApi;
  const publico = s.variante === 'public';
  // The key form owns the screen when there is no key yet (first run of the public build) or when
  // the user asked to change it from the login screen.
  const formChave = semChave || editandoChave;
  $('semChave').classList.toggle('oculto', !semChave);
  $('telaLogin').classList.toggle('modo-chave', semChave);
  if (!logado) {
    telaAtual = 'unidade';   // nav is hidden while signed out: never leave a dead screen open
    mostrar('telaLogin');
    $('passoChave').classList.toggle('oculto', !formChave);
    $('btCancelarChave').classList.toggle('oculto', !editandoChave);
    $('linhaTrocarChave').classList.toggle('oculto', !(publico && !formChave));
    const reconectando = s.status === 'reconectando';
    $('passoReconectando').classList.toggle('oculto', !reconectando);
    $('dicaReconectando').textContent = s.semRede ? 'No internet, or Telegram did not answer. Retrying on its own... (your login is still saved)' : 'Using your saved login. No need to scan again.';
    const inicio = s.status === 'desconectado' || s.status === 'aguardando-qr';
    $('abas').classList.toggle('oculto', !inicio || formChave);
    $('passoQr').classList.toggle('oculto', formChave || !(inicio && aba === 'qr'));
    $('passoTel').classList.toggle('oculto', formChave || !(inicio && aba === 'tel'));
    $('passoCod').classList.toggle('oculto', s.status !== 'aguardando-codigo');
    $('passoSenha').classList.toggle('oculto', s.status !== 'aguardando-senha');
    document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x.dataset.aba === aba));
    if (s.qr) { $('qrImg').src = s.qr.dataUrl; $('qrCarregando').classList.add('oculto'); }
    else { $('qrImg').removeAttribute('src'); $('qrCarregando').classList.remove('oculto'); }
    // QR Code starts by itself, no clicking needed
    if (s.hasApi && !formChave && aba === 'qr' && s.status === 'desconectado' && !qrPedido) { qrPedido = true; api.qrIniciar(); }
    if (s.status === 'aguardando-qr') qrPedido = true;
  } else {
    qrPedido = false;
    mostrar({ unidade: 'telaUnidade', sync: 'telaSync', archives: 'telaArchives', opcoes: 'telaOpcoes', registro: 'telaRegistro' }[telaAtual]);
    renderSync(s.sync);
  }

  // drive panel
  const m = s.mounted;
  $('disco').classList.toggle('montado', !!m);
  $('discoTitulo').textContent = m ? `Tele2Drive (${m.letter}:)` : 'Tele2Drive';
  $('discoSub').textContent = m ? 'Mounted — open it in File Explorer like a normal drive' : (logado ? 'Ready to mount' : 'Disconnected');
  $('discoUso').textContent = `${fmt(s.stats.bytes)} used · unlimited space`;
  $('btMontar').classList.toggle('oculto', !!m);
  $('btAbrir').classList.toggle('oculto', !m);
  $('btDesmontar').classList.toggle('oculto', !m);
  $('nArq').textContent = s.stats.files.toLocaleString('en-US');
  $('nPastas').textContent = s.stats.dirs.toLocaleString('en-US');
  $('nUso').textContent = fmt(s.stats.bytes);
  $('nModo').textContent = m ? (m.mode === 'rclone' ? 'Full' : 'Native') : '—';
  renderOverview('largestFiles', s.largestFiles, 1);
  renderOverview('recentFiles', s.recentFiles, 1);
  renderArchives(s);
  $('avisoWinfsp').classList.toggle('oculto', s.winfsp);
  if (s.channel) $('nomeCanal').textContent = s.channel.title;
  const mi = s.miniaturas;
  $('infoMiniaturas').textContent = !mi || !mi.ligado ? 'Off. Windows can still create thumbnails on demand.' : mi.pausadoPorPerfil ? 'Paused by Low RAM & CPU profile; Windows can still create thumbnails on demand.' : mi.pausadoPorRecursos ? 'Paused while measured system resource pressure is high; it resumes when pressure eases.' : !s.mounted ? 'Available when the drive is mounted.'
    : mi.rodando ? 'Preparing thumbnails from the folder you opened…' : 'Idle; only opened folders are prepared, in small batches.';
  $('infoPrevias').textContent = s.previas ? `In use: ${fmt(s.previas.bytes)} of ${fmt(s.previas.limite)} (${(s.previas.arquivos || 0).toLocaleString('en-US')} previews)` : (s.cachePreviasMB === 0 ? 'Off: nothing is stored on disk.' : '');
  $('infoPastaCache').textContent = s.pastaCache || '';
  renderDedupe(s);
  renderBackup(s.backup);
  renderLan(s.lan);
  renderCifra(s.cifra);
  renderChave(s.apiKey);

  const at = $('atividade');
  $('btPauseUploads').classList.toggle('oculto', !s.activity.some((a) => ['enviando', 'queued'].includes(a.type)) || s.uploadsPaused);
  $('btResumeUploads').classList.toggle('oculto', !s.uploadsPaused);
  if (!s.activity.length) at.innerHTML = '<p class="vazio">No transfers right now.</p>';
  else {
    at.innerHTML = '';
    for (const a of s.activity) {
      const pct = a.total ? Math.min(100, (a.done / a.total) * 100) : 0;
      const el = document.createElement('div');
      el.className = 'item';
      el.innerHTML = '<span class="tipo"></span><span class="nome"></span><span></span>';
      el.children[0].textContent = a.type === 'queued' ? 'Queued' : a.type === 'enviando' ? (s.uploadsPaused ? 'Paused' : 'Uploading') : 'Downloading';
      el.children[1].textContent = a.name;
      el.children[2].textContent = a.total ? `${fmt(a.done)} / ${fmt(a.total)}` : fmt(a.done);
      if (a.type === 'enviando' || a.type === 'queued') {
        const cancel = document.createElement('button'); cancel.className = 'sec cancel-transfer'; cancel.textContent = 'Cancel';
        cancel.onclick = async (e) => { if (await chamar(e.currentTarget, 'cancelUpload', a.id)) toast('Upload cancelled.'); };
        el.appendChild(cancel);
      }
      // CSP (style-src 'self') blocks inline style attributes, so the width goes through the CSSOM.
      const barra = document.createElement('div');
      barra.className = 'barra';
      const preenchido = document.createElement('i');
      preenchido.style.width = `${pct.toFixed(1)}%`;
      barra.appendChild(preenchido);
      el.appendChild(barra);
      at.appendChild(el);
    }
  }
  // The Files card loads on first paint after sign-in (and never fights a folder the user opened).
  if (logado && !pastaAtual && !pastaTentada && !pastaCarregando && telaAtual === 'unidade' && $('filesLista')) abrirPasta('/');
  const log = $('log');
  const fim = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
  log.textContent = s.log.join('\n');
  if (fim) log.scrollTop = log.scrollHeight;
  setLanguage(s.language || 'en');
}

// ---------- events ----------
$('accountSelect').addEventListener('change', async () => {
  const selected = $('accountSelect').value;
  if (!selected || selected === (estado && estado.accountId)) return;
  const s = await chamar(null, 'selectAccount', selected);
  if (!s) return;
  conversas = null;
  syncFilterDirty = false;
  agendaMexida = false;
  qrPedido = false;
  aba = 'qr';
  editandoChave = false;
  pastaAtual = null; pastaTentada = false;
  if (telaAtual === 'opcoes') carregarOpcoes();
  if (telaAtual === 'sync') carregarConversas();
  if (telaAtual === 'archives') renderArchives(s);
  render(s);
});
$('btAddAccount').onclick = async () => {
  const s = await chamar($('btAddAccount'), 'addAccount');
  if (!s) return;
  telaAtual = 'unidade';
  document.querySelectorAll('.nav').forEach((b) => {
    const active = b.dataset.tela === 'unidade';
    b.classList.toggle('ativo', active);
    if (active) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  conversas = null;
  qrPedido = false;
  aba = 'qr';
  editandoChave = false;
  render(s);
  toast('New Telegram account added. Scan its QR code to sign in.');
};
document.querySelectorAll('.nav').forEach((b) => b.addEventListener('click', async () => {
  document.querySelectorAll('.nav').forEach((x) => {
    x.classList.toggle('ativo', x === b);
    if (x === b) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current');
  });
  telaAtual = b.dataset.tela;
  if (telaAtual === 'opcoes') carregarOpcoes();
  if (telaAtual === 'sync' && !conversas) carregarConversas();
  if (telaAtual === 'archives') {
    const data = await chamar(null, 'archiveCenter');
    if (data) { archiveExtractor = data.extractor; if (estado) render(estado); }
  }
  if (telaAtual === 'unidade' && estado && (estado.status === 'conectado' || estado.status === 'montado')) abrirPasta(pastaAtual || '/');
  if (telaAtual === 'registro') carregarContratoAndroid();
  if (estado) render(estado);
}));

function normalizaTelefone(p) {
  let s = String(p || '').trim();
  let d = s.replace(/[^0-9]/g, '');
  if (s.startsWith('00')) d = d.slice(2); // 00xx -> +xx
  if (d.length < 8) return null;
  return '+' + d;
}

const previa = () => { const v = $('tel').value.trim(); const n = normalizaTelefone(v); $('telPrevia').textContent = v ? (n ? 'The code will be sent to: ' + n : 'Incomplete number: include the country code, e.g. +1 555 000 0000.') : ''; };
$('tel').addEventListener('input', previa);
document.querySelectorAll('.aba').forEach((b) => b.addEventListener('click', () => {
  aba = b.dataset.aba;
  document.querySelectorAll('.aba').forEach((x) => x.classList.toggle('ativo', x === b));
  if (aba === 'tel') { api.qrCancelar(); setTimeout(() => $('tel').focus(), 50); }
  else qrPedido = false; // generates the QR again
  if (estado) render(estado);
}));
api.aoErro((m) => { toast(m, true); qrPedido = aba === 'qr'; setTimeout(() => { qrPedido = false; if (estado) render(estado); }, 5000); });
$('btCodigo').onclick = async () => {
  const r = await chamar($('btCodigo'), 'enviarCodigo', $('tel').value);
  if (r) { $('dicaCod').textContent = r.viaApp ? 'The code arrived in the Telegram app (chat "Telegram").' : 'The code was sent by SMS.'; setTimeout(() => $('cod').focus(), 50); }
};
$('btVoltarTel').onclick = () => { aba = 'tel'; render({ ...estado, status: 'desconectado' }); };
$('btEntrar').onclick = async () => {
  const r = await chamar($('btEntrar'), 'entrar', $('cod').value);
  if (r && !r.needPassword) toast('Signed in! Mounting the drive...');
  if (r && r.needPassword) setTimeout(() => $('senha').focus(), 50);
};
$('btSenha').onclick = async () => {
  const r = await chamar($('btSenha'), 'senha', $('senha').value);
  $('senha').value = '';
  if (r) toast('Signed in! Mounting the drive...');
};
for (const [inp, bt] of [['tel', 'btCodigo'], ['cod', 'btEntrar'], ['senha', 'btSenha']]) {
  $(inp).addEventListener('keydown', (e) => { if (e.key === 'Enter') $(bt).click(); });
}

$('btMontar').onclick = async () => {
  toast('Mounting the drive...');
  if (await chamar($('btMontar'), 'montar')) toast('Drive mounted! Open File Explorer.');
};
$('btAbrir').onclick = () => api.abrirUnidade();
$('btOutraConta').onclick = () => { qrPedido = false; api.pararReconexao(); };
$('btWinfsp').onclick = async () => { toast('Installing WinFsp... confirm the Windows prompt.'); if (await chamar($('btWinfsp'), 'instalarWinfsp')) toast('WinFsp installed! The drive now accepts files of any size.'); };
$('btDesmontar').onclick = () => chamar($('btDesmontar'), 'desmontar');
$('driveSearch').addEventListener('input', () => { clearTimeout(libraryTimer); libraryTimer = setTimeout(searchLibrary, 250); });
$('favoritesOnly').addEventListener('change', searchLibrary);
for (const id of ['searchKind', 'searchSize', 'searchDate']) {
  const el = $(id);
  if (el) el.addEventListener('change', searchLibrary);
}
$('driveSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(libraryTimer); searchLibrary(); } });
$('btEmptyTrash').onclick = async () => { if (confirm('Permanently delete everything in the Recycle Bin?')) { if (await chamar($('btEmptyTrash'), 'emptyTrash')) { toast('Recycle Bin emptied.'); $('recycleList').dataset.sig = ''; } } };
$('btPauseUploads').onclick = async () => { if (await chamar($('btPauseUploads'), 'pauseUploads')) toast('Uploads paused.'); };
$('btResumeUploads').onclick = async () => { if (await chamar($('btResumeUploads'), 'resumeUploads')) toast('Uploads resumed.'); };

let pastaCacheEscolhida; // undefined = unchanged; '' = default
const modoEscolhido = () => (document.querySelector('input[name=modoEnvio]:checked') || {}).value || 'direto';
const atualizaModo = () => $('lblCache').classList.toggle('oculto', modoEscolhido() !== 'cache');
document.querySelectorAll('input[name=modoEnvio]').forEach((r) => r.addEventListener('change', atualizaModo));
async function carregarDriveLetterOptions(preferred) {
  const free = await chamar(null, 'letras');
  if (!Array.isArray(free)) return;
  const mounted = estado && estado.mounted ? estado.mounted.letter : null;
  const letters = [...new Set([...(mounted ? [mounted] : []), ...free])].sort();
  const sel = $('optDriveLetter');
  sel.replaceChildren(...letters.map((letter) => new Option(`${letter}:`, letter)));
  const target = letters.includes(preferred) ? preferred
    : mounted && letters.includes(mounted) ? mounted
      : letters.includes('T') ? 'T' : letters[0] || '';
  sel.value = target;
}
$('optDriveLetter').addEventListener('focus', () => carregarDriveLetterOptions($('optDriveLetter').value));
async function carregarOpcoes() {
  const o = await chamar(null, 'opcoes');
  if (!o) return;
  await carregarDriveLetterOptions(estado && estado.mounted ? estado.mounted.letter : (o.letter || 'T'));
  $('optAutoMount').checked = o.autoMount;
  $('optAutoStart').checked = o.autoStart;
  $('optTheme').value = o.theme || 'dark';
  $('optLanguage').value = o.language || 'en';
  $('optGlass').value = o.glass || 'balanced';
  document.documentElement.dataset.glass = $('optGlass').value;
  document.body.classList.toggle('light', o.theme === 'light');
  setLanguage(o.language || 'en');
  $('optNotifications').checked = o.transferNotifications !== false;
  $('optRecycleDays').value = String(o.recycleBinDays || 30);
  $('optCacheAge').value = String(o.cacheMaxAgeDays || 0);
  $('optResourceProfile').value = ['performance', 'balanced', 'data-saver', 'low-memory', 'custom'].includes(o.resourceProfile) ? o.resourceProfile : 'balanced';
  $('optCache').value = o.cacheSizeGB;
  const uploadLimit = $('optUploadLimit');
  if (![...uploadLimit.options].some((x) => Number(x.value) === o.uploadLimitKBps)) {
    uploadLimit.add(new Option(`${o.uploadLimitKBps} KB/s`, String(o.uploadLimitKBps)));
  }
  uploadLimit.value = String(o.uploadLimitKBps);
  $('optMiniaturas').checked = o.miniaturas;
  document.querySelectorAll('input[name=modoEnvio]').forEach((r) => { r.checked = r.value === o.modoEnvio; });
  const sel = $('optPrevias');
  if (![...sel.options].some((x) => Number(x.value) === o.cachePreviasMB)) sel.add(new Option(`${o.cachePreviasMB} MB`, String(o.cachePreviasMB)));
  sel.value = String(o.cachePreviasMB);
  pastaCacheEscolhida = undefined;
  $('infoPastaCache').textContent = o.pastaCache;
  $('optSyncRemoto').checked = o.syncRemotoAuto !== false;
  $('optSyncRemotoMin').value = String(o.syncRemotoMin || 5);
  $('optDedupe').checked = o.dedupe !== false;
  $('optVersoes').value = String(o.versoesMax === undefined ? 5 : o.versoesMax);
  atualizaModo();
}
$('btPastaCache').onclick = async () => {
  const p = await chamar($('btPastaCache'), 'escolherPastaCache');
  if (p) { pastaCacheEscolhida = p; $('infoPastaCache').textContent = p + '  (click Save)'; }
};
$('btPastaPadrao').onclick = () => { pastaCacheEscolhida = ''; $('infoPastaCache').textContent = 'Default folder (click Save)'; };
$('optGlass').addEventListener('change', () => { document.documentElement.dataset.glass = $('optGlass').value; });
$('btSalvarOpc').onclick = async () => {
  const letter = $('optDriveLetter').value;
  const mountedLetter = estado && estado.mounted ? estado.mounted.letter : null;
  if (mountedLetter && letter !== mountedLetter) {
    if ((estado.activity || []).length) return toast('Finish active transfers before changing the drive letter.', true);
    if (!confirm(`Change the drive from ${mountedLetter}: to ${letter}:? Close files open from this drive first. It will briefly unmount and remount.`)) return;
  }
  const o = { autoMount: $('optAutoMount').checked, autoStart: $('optAutoStart').checked, theme: $('optTheme').value, language: $('optLanguage').value, glass: $('optGlass').value, transferNotifications: $('optNotifications').checked, recycleBinDays: Number($('optRecycleDays').value), cacheMaxAgeDays: Number($('optCacheAge').value), resourceProfile: $('optResourceProfile').value, cacheSizeGB: Number($('optCache').value), miniaturas: $('optMiniaturas').checked, modoEnvio: modoEscolhido(), uploadLimitKBps: Number($('optUploadLimit').value), cachePreviasMB: Number($('optPrevias').value) };
  if (letter) o.letter = letter;
  if (pastaCacheEscolhida !== undefined) o.pastaCache = pastaCacheEscolhida;
  const r = await chamar($('btSalvarOpc'), 'salvarOpcoes', o);
  if (!r) return;
  pastaCacheEscolhida = undefined;
  const mensagem = r.remontar === 'feito' ? (r.letterChanged ? `Options saved. Drive letter changed to ${letter}: and the drive was remounted with the new mode.` : 'Options saved. The drive was remounted with the new mode.')
    : r.remontar === 'depois' ? 'Options saved. The new mode applies when the uploads finish and the drive is mounted again.'
      : r.letterChanged ? `Options saved. Drive letter changed to ${letter}:.` : 'Options saved.';
  toast(mensagem);
  carregarOpcoes();
};

// ---------- Telegram app key (api_id / api_hash) ----------
function renderChave(k) {
  if (!k) return;
  $('chaveStatus').textContent = k.source === 'user' ? `Using your own key (api_id ${k.apiId}).`
    : k.source === 'builtin' ? `Using the key built into this copy (api_id ${k.apiId}).`
    : 'No app key yet: enter your own below to be able to sign in.';
  $('chaveIntro').textContent = k.source === 'none'
    ? 'This build does not include an app key. Register your own at my.telegram.org (API development tools) and paste api_id and api_hash below.'
    : 'Tele2Drive talks to Telegram with an app key (api_id and api_hash) registered at my.telegram.org. This build ships with one; you can use your own instead.';
  $('chaveDetalhes').open = k.source !== 'builtin';
  $('btLimparChave').disabled = k.source !== 'user';
}
const recarregarEstado = () => chamar(null, 'estado').then((x) => x && render(x));
async function salvarChave(idEl, hashEl, botao, primeiraVez) {
  const id = $(idEl).value.trim();
  const hash = $(hashEl).value.trim();
  if (!id || !hash) return toast('Fill in both api_id and api_hash.', true);
  if (!primeiraVez && !confirm('Save this app key? If you are signed in, you will be signed out and will have to scan the QR code again.')) return;
  const cartao = $(idEl).closest('.cartao');
  const erroEl = cartao && cartao.querySelector('.erro-inline');
  if (erroEl) erroEl.classList.add('oculto');
  const rotulo = botao && botao.textContent;
  if (primeiraVez && botao) { botao.disabled = true; botao.textContent = 'Checking with Telegram...'; }
  try {
    if (primeiraVez) {
      // Ask Telegram first: a wrong key would otherwise leave the user staring at a QR code
      // that never loads, with no hint about what is wrong.
      const r = await api.validarChaveApi(id, hash);
      if (!r.ok) {
        if (erroEl) { erroEl.textContent = r.error; erroEl.classList.remove('oculto'); }
        toast(r.error, true);
        return;
      }
    }
    if (await chamar(botao, 'salvarChaveApi', id, hash)) {
      $(idEl).value = ''; $(hashEl).value = '';
      toast('App key accepted. Scan the QR code to sign in.');
      editandoChave = false;
      telaAtual = 'unidade';       // the drive screen now shows the QR code
      qrPedido = false;            // let the QR code start on the next update
      carregarOpcoes(); recarregarEstado();
    }
  } finally {
    if (primeiraVez && botao) { botao.disabled = false; if (rotulo) botao.textContent = rotulo; }
  }
}
$('btSalvarChave').onclick = () => salvarChave('apiId', 'apiHash', $('btSalvarChave'), false);
$('btSalvarChaveLogin').onclick = () => salvarChave('apiIdLogin', 'apiHashLogin', $('btSalvarChaveLogin'), !(estado && estado.hasApi));
$('btTrocarChave').onclick = () => { editandoChave = true; recarregarEstado(); };
$('btCancelarChave').onclick = () => { editandoChave = false; qrPedido = false; recarregarEstado(); };
$('btLimparChave').onclick = async () => {
  if (!confirm('Go back to the key built into this copy? You will be signed out if you are logged in.')) return;
  if (await chamar($('btLimparChave'), 'limparChaveApi')) {
    toast('Back to the built-in key.');
    carregarOpcoes(); recarregarEstado();
  }
};

// ---------- optional encryption ----------
function renderBackup(b) {
  if (!b) return;
  if (document.activeElement !== $('optBackupOrigem')) $('optBackupOrigem').value = b.origem || '';
  if (document.activeElement !== $('optBackupDestino')) $('optBackupDestino').value = b.destino || '';
  $('optBackupAtivo').checked = !!b.ativo;
  $('optBackupVigiar').checked = b.vigiar !== false;
  $('optBackupApagar').checked = !!b.apagarRemovidos;
  $('optBackupIntervalo').value = String(b.intervaloMin || 0);
  const partes = [];
  if (!b.origem) partes.push('No folder chosen yet.');
  else if (b.rodando) partes.push('Backing up…');
  else if (b.ultimoResultado) {
    const u = b.ultimoResultado;
    partes.push(`Last run: ${u.novos} new, ${u.alterados} changed, ${u.duplicados} already stored, ${u.removidos} removed, ${u.falhas} failure(s).`);
  } else if (b.manifestoEm) partes.push(`Last snapshot ${new Date(b.manifestoEm).toLocaleString()} with ${b.arquivosNoManifesto} file(s).`);
  else partes.push('Not backed up yet.');
  if (b.vigia && b.origem) partes.push(b.vigia.ativo ? 'Watching the folder for changes.' : (b.vigia.erro || 'Not watching.'));
  if (b.checkpoints && b.checkpoints.pendentes) partes.push(`${b.checkpoints.pendentes} interrupted upload(s) will resume (${fmt(b.checkpoints.bytes)}).`);
  if (b.erro) partes.push(`Error: ${b.erro}`);
  $('infoBackup').textContent = partes.join(' ');
}
$('btEscolherBackup').onclick = async () => {
  const pasta = await chamar($('btEscolherBackup'), 'chooseBackupFolder');
  if (!pasta) return;
  $('optBackupOrigem').value = pasta;
  if (!$('optBackupDestino').value) $('optBackupDestino').value = '/Backup/' + pasta.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
};
$('btSalvarBackup').onclick = async () => {
  const cfg = {
    ativo: $('optBackupAtivo').checked, origem: $('optBackupOrigem').value, destino: $('optBackupDestino').value,
    intervaloMin: Number($('optBackupIntervalo').value), vigiar: $('optBackupVigiar').checked, apagarRemovidos: $('optBackupApagar').checked,
  };
  const r = await chamar($('btSalvarBackup'), 'backupSave', cfg);
  if (r) { toast('Backup settings saved.'); renderBackup(r); }
};
$('btBackupAgora').onclick = async () => {
  const r = await chamar($('btBackupAgora'), 'backupNow');
  if (r) { toast('Backup finished.'); renderBackup(r); }
};
$('btSalvarRemoto').onclick = async () => {
  if (await chamar($('btSalvarRemoto'), 'salvarOpcoes', { syncRemotoAuto: $('optSyncRemoto').checked, syncRemotoMin: Number($('optSyncRemotoMin').value) })) toast('Saved.');
};

function renderDedupe(s) {
  const el = $('infoDedupe');
  if (!el) return;
  const d = s.dedupe || {};
  const v = s.versoes || {};
  const partes = [];
  if (d.ativo !== false) partes.push(d.arquivos ? `Identical content already saved: ${d.arquivos} copy(ies) in ${d.grupos} group(s) — no extra space used.` : 'No identical content detected yet.');
  else partes.push('Duplicate detection is off.');
  partes.push(v.versoes ? `Versions stored: ${v.versoes} for ${v.caminhos} file(s), using ${fmt(v.bytes)}.` : 'No older versions stored.');
  el.textContent = partes.join(' ');
}

let versaoCaminho = null;
async function abrirVersoes(caminho) {
  versaoCaminho = caminho;
  const dlg = $('dlgVersoes');
  $('versoesCaminho').textContent = caminho;
  const lista = $('versoesLista');
  lista.innerHTML = '<p class="vazio">Loading versions…</p>';
  if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
  const r = await chamar(null, 'versions', caminho);
  if (!r) { lista.innerHTML = '<p class="vazio">Could not read the versions.</p>'; return; }
  lista.replaceChildren();
  const atual = document.createElement('div');
  atual.className = 'file-result';
  const nome = document.createElement('span'); nome.className = 'file-path'; nome.textContent = 'Current content';
  const tam = document.createElement('small'); tam.textContent = fmt(r.current.size);
  atual.append(nome, tam);
  lista.appendChild(atual);
  if (!r.versions.length) {
    const vazio = document.createElement('p'); vazio.className = 'vazio';
    vazio.textContent = r.max > 0 ? 'This file was never overwritten since versions were turned on.' : 'Version history is off in Options.';
    lista.appendChild(vazio);
    return;
  }
  for (const v of r.versions) {
    const row = document.createElement('div'); row.className = 'file-result';
    const nomeV = document.createElement('span'); nomeV.className = 'file-path';
    nomeV.textContent = new Date(v.at).toLocaleString();
    const tamV = document.createElement('small'); tamV.textContent = fmt(v.size);
    const restaurar = document.createElement('button'); restaurar.className = 'sec'; restaurar.textContent = 'Restore';
    restaurar.onclick = async () => {
      if (!confirm('Restore this version? The content that is there now becomes a version too, so you can go back.')) return;
      const x = await chamar(restaurar, 'restoreVersion', caminho, v.at);
      if (x) { toast('Version restored.'); abrirVersoes(caminho); if (telaAtual === 'unidade') searchLibrary(); }
    };
    const apagar = document.createElement('button'); apagar.className = 'sec'; apagar.textContent = 'Delete';
    apagar.onclick = async () => {
      if (!confirm('Delete this stored version? Its messages are removed from Telegram.')) return;
      const x = await chamar(apagar, 'deleteVersion', caminho, v.at);
      if (x) { toast('Version deleted.'); abrirVersoes(caminho); }
    };
    row.append(nomeV, tamV, restaurar, apagar);
    lista.appendChild(row);
  }
}
$('btVersoesFechar').onclick = () => { const d = $('dlgVersoes'); if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); };

function renderCifra(c) {
  if (!c) return;
  $('cifraNova').classList.toggle('oculto', c.existe);
  $('cifraDesbloq').classList.toggle('oculto', !c.precisaSenha);
  $('cifraAtiva').classList.toggle('oculto', !(c.existe && c.desbloqueada));
  if (document.activeElement !== $('optCifrar')) $('optCifrar').checked = c.ligado;
  $('cifraDigital').textContent = c.existe && c.id ? `Key fingerprint ${c.id} — the same code appears on every computer that uses this key.` : '';
  $('cifraStatus').textContent = !c.existe ? 'Off.'
    : c.precisaSenha ? 'This account has encrypted files. Enter the password to open them on this computer.'
    : c.ligado ? '🔒 On: the next uploaded files are encrypted.' : 'Off for the next uploads (files already encrypted still open).';
}
const limpaSenhas = () => ['cifraSenha1', 'cifraSenha2', 'cifraSenhaDesbloq', 'cifraAtual', 'cifraNova1', 'cifraNova2'].forEach((id) => { $(id).value = ''; });
$('btSalvarDedupe').onclick = async () => {
  const r = await chamar($('btSalvarDedupe'), 'salvarOpcoes', { dedupe: $('optDedupe').checked, versoesMax: Number($('optVersoes').value) });
  if (r) { toast('Duplicates and versions saved.'); carregarOpcoes(); }
};
$('btCifraLigar').onclick = async () => {
  if ($('cifraSenha1').value.length < 6) return toast('The password must be at least 6 characters.', true);
  if ($('cifraSenha1').value !== $('cifraSenha2').value) return toast('The two passwords are not the same.', true);
  if (!confirm('Write this password down somewhere safe. If you forget it, nobody can open the encrypted files. Turn on encryption?')) return;
  if (await chamar($('btCifraLigar'), 'cifraLigar', $('cifraSenha1').value)) { limpaSenhas(); toast('Encryption on.'); }
};
$('btKitRecuperacao').onclick = async () => {
  if (!confirm('The recovery kit contains your key wrapped with your password. Anyone with the file AND the password can open the encrypted files. Save it somewhere safe?')) return;
  if (await chamar($('btKitRecuperacao'), 'exportRecoveryKit')) toast('Recovery kit saved.');
};
$('btCifraDesbloq').onclick = async () => {
  if (await chamar($('btCifraDesbloq'), 'cifraDesbloquear', $('cifraSenhaDesbloq').value)) { limpaSenhas(); toast('Password accepted: the encrypted files open here now.'); }
};
$('optCifrar').onchange = async () => {
  const r = await chamar(null, $('optCifrar').checked ? 'cifraLigar' : 'cifraDesligar', '');
  if (r) toast($('optCifrar').checked ? 'The next files will be encrypted.' : 'Encryption off for the next uploads.');
};
$('btCifraTrocar').onclick = async () => {
  if ($('cifraNova1').value !== $('cifraNova2').value) return toast('The two new passwords are not the same.', true);
  if (await chamar($('btCifraTrocar'), 'cifraTrocar', $('cifraAtual').value, $('cifraNova1').value)) { limpaSenhas(); toast('Password changed.'); }
};
$('btBackup').onclick = async () => { if (await chamar($('btBackup'), 'backup')) toast('Index saved to the channel.'); };
$('btExportIndex').onclick = async () => { if (await chamar($('btExportIndex'), 'exportIndexBackup')) toast('Index backup exported. It contains metadata, not file contents.'); };
$('btImportIndex').onclick = async () => {
  if (!confirm('Merge the selected index backup with this drive? Existing entries are kept; conflicting versions are preserved as copies.')) return;
  const r = await chamar($('btImportIndex'), 'importIndexBackup');
  if (r) toast(`Backup merged. ${r.conflicts} preserved sync conflict(s).`);
};
$('btExportDiagnostics').onclick = async () => { if (await chamar($('btExportDiagnostics'), 'exportDiagnostics')) toast('Private-safe diagnostics exported.'); };
$('btVerifyIntegrity').onclick = async () => {
  if (!confirm('This downloads every checksummed file from Telegram to verify it and may use substantial bandwidth. Continue?')) return;
  const r = await chamar($('btVerifyIntegrity'), 'verifyIntegrity');
  if (r) toast(`Integrity check done: ${r.verified} verified, ${r.missing + r.mismatched + r.errors} issue(s).`);
};
$('btDados').onclick = () => api.abrirDados();
$('btLimparPrevias').onclick = async () => { if (await chamar($('btLimparPrevias'), 'limparPrevias')) toast('Read cache cleared.'); };
$('btSair').onclick = async () => {
  if (!confirm('Sign out? The drive will be unmounted. The files stay in the Telegram channel.')) return;
  await chamar($('btSair'), 'sair');
};

// ---------- sync ----------
let conversas = null;
let syncFilterDirty = false;
const readSyncFilter = () => ({ categories: [...document.querySelectorAll('[data-filter-category]:checked')].map((x) => x.dataset.filterCategory), maxSizeMB: Number($('syncMaxSize').value) || 0 });
const quando = (t) => (t ? new Date(t).toLocaleString('en-US', { dateStyle: 'short', timeStyle: 'short' }) : '');
function renderSync(sy) {
  if (!sy) return;
  const st = $('syncStatus');
  if (sy.rodando) {
    const p = sy.progresso;
    st.textContent = p ? `Syncing "${p.conversa}"... ${p.vistos} checked, ${p.novos} new` : 'Syncing...';
  } else if (sy.ultimo) st.textContent = `Last sync: ${quando(sy.ultimo)} · ${sy.marcadas} chat(s) selected`;
  else st.textContent = sy.marcadas ? `${sy.marcadas} chat(s) selected. Click Sync now.` : 'Not synced yet. Select the chats below and click Sync now.';
  $('syncBarra').classList.toggle('oculto', !sy.rodando);
  $('btSincronizar').disabled = !!sy.rodando;
  const rem = sy.remoto || null;
  if (rem && $('infoRemoto')) {
    $('infoRemoto').textContent = rem.auto === false
      ? 'Automatic check is off: use Sync now when you switch computers.'
      : `Checking every ${rem.intervaloMin} minute(s)${sy.ultimaBusca ? ` · last check ${quando(sy.ultimaBusca)}` : ''} · ${rem.total || 0} conflict(s) to settle.`;
  }
  if (!syncFilterDirty) {
    const f = sy.filter || { categories: ['Photos', 'Videos', 'Music', 'Documents', 'Programs', 'Archives', 'Other'], maxSizeMB: 0 };
    document.querySelectorAll('[data-filter-category]').forEach((x) => { x.checked = f.categories.includes(x.dataset.filterCategory); });
    $('syncMaxSize').value = String(f.maxSizeMB || 0);
  }
  if (document.activeElement !== $('optSyncAuto')) $('optSyncAuto').checked = sy.auto;
  if (!agendaMexida) {
    $('syncModo').value = sy.modo;
    const si = $('syncIntervalo');
    if (![...si.options].some((x) => Number(x.value) === sy.intervaloMin)) si.add(new Option(`${sy.intervaloMin} minutes`, String(sy.intervaloMin)));
    si.value = String(sy.intervaloMin);
    $('syncHorario').value = sy.horario;
    atualizaAgenda();
  }
  $('syncProxima').textContent = !sy.auto ? 'Automatic sync is off.' : !sy.marcadas ? 'Select at least one chat for automatic sync to work.' : sy.proxima ? `Next sync: ${quando(Math.max(sy.proxima, Date.now()))}` : '';
  desenharPastas(sy.pastas || []);
}
let pastasAssin = '';
function desenharPastas(lista) {
  const assin = JSON.stringify(lista);
  if (assin === pastasAssin) return;
  pastasAssin = assin;
  const el = $('listaPastas');
  if (!lista.length) { el.innerHTML = '<p class="vazio">No folders yet. Create a folder in the drive or a private channel on Telegram.</p>'; return; }
  el.innerHTML = '';
  for (const p of lista) {
    const row = document.createElement('div');
    row.className = 'conv';
    row.innerHTML = '<span class="t"></span><span class="tag"></span>';
    row.querySelector('.t').textContent = p.path.slice(1) + (p.title && p.title !== p.path.slice(1) ? `  (channel "${p.title}")` : '');
    row.querySelector('.tag').textContent = p.apagado ? 'channel deleted on Telegram' : p.off ? 'out of the drive' : `${p.arquivos} file(s) · synced`;
    if (p.off && !p.apagado) {
      const b = document.createElement('button');
      b.className = 'sec'; b.textContent = 'Bring back';
      b.onclick = async () => { if (await chamar(b, 'reativarPasta', p.chave)) toast('Folder back in the drive. The files show up as they load.'); };
      row.appendChild(b);
    }
    if (p.off || p.apagado) {
      const f = document.createElement('button');
      f.className = 'sec'; f.textContent = 'Remove from list';
      f.onclick = async () => {
        if (!confirm(`Remove "${p.path.slice(1)}" from this list? The Telegram channel is not touched: if it still exists with files, they stay there.`)) return;
        if (await chamar(f, 'esquecerPasta', p.chave)) toast('Removed from the list.');
      };
      row.appendChild(f);
    }
    el.appendChild(row);
  }
}
const rotulo = { salvas: 'Saved Messages', canal: 'Channel', grupo: 'Group' };
function desenharConversas() {
  const lista = $('listaConv');
  const f = $('filtroConv').value.trim().toLowerCase();
  lista.innerHTML = '';
  const mostrar = conversas.filter((c) => !f || c.title.toLowerCase().includes(f));
  if (!mostrar.length) { lista.innerHTML = '<p class="vazio">No chats found.</p>'; return; }
  for (const c of mostrar) {
    const el = document.createElement('label');
    el.className = 'conv';
    el.innerHTML = '<input type="checkbox"><span class="t"></span><span class="tag"></span>';
    el.querySelector('input').checked = c.on;
    el.querySelector('input').onchange = (e) => { c.on = e.target.checked; };
    el.querySelector('.t').textContent = c.title;
    el.querySelector('.tag').textContent = [rotulo[c.kind], c.kind !== 'salvas' && c.criador ? 'yours' : '', c.jaSincronizada ? 'synced' : ''].filter(Boolean).join(' · ');
    lista.appendChild(el);
  }
}
async function carregarConversas() {
  $('listaConv').innerHTML = '<p class="vazio">Loading your chats...</p>';
  const r = await chamar(null, 'conversas');
  if (!r) { $('listaConv').innerHTML = '<p class="vazio">Could not load the chats.</p>'; return; }
  conversas = r;
  desenharConversas();
}
const escolha = () => (conversas || []).map(({ key, title, kind, ref, on }) => ({ key, title, kind, ref, on }));
$('filtroConv').addEventListener('input', () => conversas && desenharConversas());
document.querySelectorAll('[data-filter-category]').forEach((x) => x.addEventListener('change', () => { syncFilterDirty = true; }));
$('syncMaxSize').addEventListener('change', () => { syncFilterDirty = true; });
$('btSaveFilters').onclick = async () => {
  const r = await chamar($('btSaveFilters'), 'salvarSync', { conversas: [], filter: readSyncFilter() });
  if (r) { syncFilterDirty = false; toast('Import filters saved.'); }
};
$('btMarcarMeus').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = c.kind === 'salvas' || c.criador; }); desenharConversas(); };
$('btDesmarcar').onclick = () => { if (!conversas) return; conversas.forEach((c) => { c.on = false; }); desenharConversas(); };
$('btSalvarConv').onclick = async () => { if (conversas && await chamar($('btSalvarConv'), 'salvarSync', { conversas: escolha(), filter: readSyncFilter() })) { syncFilterDirty = false; toast('Selection and import filters saved.'); } };
$('optSyncAuto').onchange = () => chamar(null, 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked });
let agendaMexida = false;
function atualizaAgenda() {
  $('lblIntervalo').classList.toggle('oculto', $('syncModo').value !== 'intervalo');
  $('lblHorario').classList.toggle('oculto', $('syncModo').value !== 'horario');
}
for (const id of ['syncModo', 'syncIntervalo', 'syncHorario']) $(id).addEventListener('input', () => { agendaMexida = true; atualizaAgenda(); });
$('btSalvarAgenda').onclick = async () => {
  const r = await chamar($('btSalvarAgenda'), 'salvarSync', { conversas: [], auto: $('optSyncAuto').checked, modo: $('syncModo').value, intervaloMin: Number($('syncIntervalo').value), horario: $('syncHorario').value });
  if (r) { agendaMexida = false; toast($('syncModo').value === 'horario' ? `Schedule saved: every day at ${$('syncHorario').value}.` : 'Schedule saved.'); }
};
$('btSincronizar').onclick = async () => {
  if (conversas && !(await chamar($('btSincronizar'), 'salvarSync', { conversas: escolha(), filter: readSyncFilter() }))) return;
  syncFilterDirty = false;
  if (conversas && !conversas.some((c) => c.on)) return toast('Select at least one chat.', true);
  if (await chamar($('btSincronizar'), 'sincronizar')) toast('Syncing... the files show up in the Telegram folder of the drive.');
};
$('btBuscar').onclick = async () => {
  const r = await chamar($('btBuscar'), 'buscarMudancas');
  if (r !== null) toast(r === true ? 'Changes from the other computer applied.' : 'Everything is already the same.');
};

// ---------- connection route (proxy) ----------
// The same dialog opens before sign-in and from Options, so a user behind a blocked network can
// route the connection before the QR code ever needs Telegram.
const PROXY_DEFAULT_PORTS = { direct: 443, mtproxy: 443, socks5: 1080 };

function proxyCamposVisiveis() {
  const tipo = $('proxyTipo').value;
  if (!$('proxyCampos')) return;
  $('proxyCampos').classList.toggle('oculto', tipo === 'direct');
  $('lblProxySecret').classList.toggle('oculto', tipo !== 'mtproxy');
  $('lblProxyCred').classList.toggle('oculto', tipo !== 'socks5');
  $('proxyAviso').textContent = tipo === 'mtproxy'
    ? 'MTProto: paste the secret exactly as the link shows it (32 hex characters, or dd… / ee…). A Fake-TLS (ee…) proxy needs a TLS wrapper this build does not provide, so it usually refuses the connection.'
    : tipo === 'socks5' ? 'SOCKS5: username and password are optional. HTTP proxies are not supported by the Telegram transport.' : '';
}

function renderRota(c) {
  const ativa = !!(c && c.type && c.type !== 'direct');
  const chip = $('rotaConexao');
  if (chip) {
    chip.classList.toggle('oculto', !ativa);
    chip.classList.toggle('ativa', ativa);
    chip.textContent = ativa ? c.label : '';
  }
  const st = $('rotaStatus');
  if (st) {
    st.textContent = !c ? '' : ativa
      ? `Saved: ${c.label}.${c.inUse && c.inUse !== c.label ? ` The current connection still uses ${c.inUse}; the new route is used on the next connect.` : ''}`
      : 'Saved: direct connection (no proxy).';
  }
  const lg = $('rotaLogin');
  if (lg) lg.textContent = ativa ? `Connection route: ${c.label}` : '';
}

function proxyLerForm() {
  const tipo = $('proxyTipo').value;
  return {
    type: tipo,
    host: $('proxyHost').value.trim(),
    port: Number($('proxyPort').value) || PROXY_DEFAULT_PORTS[tipo] || 443,
    secret: $('proxySecret').value.trim(),
    username: $('proxyUser').value.trim(),
    password: $('proxyPass').value,
  };
}

async function abrirProxy() {
  const info = await chamar(null, 'proxyInfo');
  const tipo = info && info.type ? info.type : 'direct';
  $('proxyTipo').value = ['direct', 'mtproxy', 'socks5'].includes(tipo) ? tipo : 'direct';
  $('proxyHost').value = (info && info.host) || '';
  $('proxyPort').value = String((info && info.port) || 443);
  $('proxyUser').value = (info && info.username) || '';
  $('proxySecret').value = '';
  $('proxyPass').value = '';
  $('proxySecret').placeholder = info && info.hasSecret ? 'saved secret (leave blank to keep it)' : 'hex secret (dd… or ee… accepted)';
  $('proxyPass').placeholder = info && info.hasPassword ? 'saved password (leave blank to keep it)' : 'optional';
  $('proxyLink').value = '';
  $('proxyResultado').textContent = '';
  $('erroProxy').classList.add('oculto');
  proxyCamposVisiveis();
  const dlg = $('dlgProxy');
  if (typeof dlg.showModal === 'function') { if (!dlg.open) dlg.showModal(); } else dlg.setAttribute('open', '');
  setTimeout(() => $('proxyTipo').focus(), 30);
}

$('btProxyLogin').onclick = abrirProxy;
$('btProxyOpcoes').onclick = abrirProxy;
$('btProxyFechar').onclick = () => { const d = $('dlgProxy'); if (typeof d.close === 'function') d.close(); else d.removeAttribute('open'); };
$('proxyTipo').addEventListener('change', () => {
  const tipo = $('proxyTipo').value;
  const atual = Number($('proxyPort').value);
  if (!atual || Object.values(PROXY_DEFAULT_PORTS).includes(atual)) $('proxyPort').value = String(PROXY_DEFAULT_PORTS[tipo] || 443);
  proxyCamposVisiveis();
});
$('btProxyImportar').onclick = async () => {
  const link = $('proxyLink').value.trim();
  if (!link) return toast('Paste a proxy link first.', true);
  const r = await chamar($('btProxyImportar'), 'linkProxy', link);
  if (!r) return;
  $('proxyTipo').value = r.type;
  $('proxyHost').value = r.host;
  $('proxyPort').value = String(r.port);
  $('proxyUser').value = r.username || '';
  $('proxyPass').value = r.password || '';
  $('proxySecret').value = r.secret || '';
  proxyCamposVisiveis();
  toast('Proxy link imported. Test it, then save the route.');
};
$('btProxyTestar').onclick = async () => {
  const tipo = $('proxyTipo').value;
  $('proxyResultado').textContent = 'Testing the route...';
  const r = await chamar($('btProxyTestar'), 'testarProxy', tipo === 'direct' ? { type: 'direct' } : proxyLerForm());
  if (!r) { $('proxyResultado').textContent = ''; return; }
  $('proxyResultado').textContent = r.message;
  toast(r.message, !r.ok);
};
$('btProxySalvar').onclick = async () => {
  const tipo = $('proxyTipo').value;
  const r = await chamar($('btProxySalvar'), 'salvarProxy', tipo === 'direct' ? { type: 'direct' } : proxyLerForm());
  if (!r) return;
  const dlg = $('dlgProxy');
  if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open');
  toast(r.applied === 'now' ? `Route saved: ${r.label}. Reconnecting through it now.`
    : r.applied === 'next-connect' ? `Route saved: ${r.label}. The mounted drive keeps the current route until it is mounted again.`
      : r.applied === 'restarted-qr' ? `Route saved: ${r.label}. The QR code is being generated again through it.`
        : r.applied === 'after-sign-in' ? `Route saved: ${r.label}. It is used once this sign-in finishes.`
          : `Route saved: ${r.label}. It is used on the next sign-in.`);
  carregarOpcoes();
  recarregarEstado();
};

// ---------- app lock ----------
let bloqueioVisivel = false;
function mostrarBloqueio(lock) {
  const el = $('telaBloqueio');
  if (!el) return;
  // State pushes keep arriving while locked, so only the first one may reset the field and steal
  // focus; otherwise the PIN being typed would be wiped mid-entry.
  const jaVisivel = bloqueioVisivel;
  el.classList.remove('oculto');
  bloqueioVisivel = true;
  const espera = Number(lock.retryAfterMs) || 0;
  $('bloqueioDica').textContent = espera > 0
    ? `Too many wrong PINs. Try again in ${Math.ceil(espera / 1000)} seconds.`
    : 'Enter your PIN to continue.';
  $('btDesbloquear').disabled = espera > 0;
  const helloPronto = !!(lock.hello && lock.helloDisponivel);
  $('btDesbloquearHello').classList.toggle('oculto', !helloPronto);
  $('helloEstadoBloqueio').textContent = lock.hello && !lock.helloDisponivel && lock.helloMotivo ? lock.helloMotivo : '';
  if (!jaVisivel) {
    $('pinEntrada').value = '';
    $('erroPin').classList.add('oculto');
    setTimeout(() => $('pinEntrada').focus(), 30);
  }
}
function esconderBloqueio() {
  if (!bloqueioVisivel) return;
  bloqueioVisivel = false;
  $('telaBloqueio').classList.add('oculto');
  $('pinEntrada').value = '';
  $('erroPin').classList.add('oculto');
  $('btDesbloquear').disabled = false;
}
async function tentarDesbloquear() {
  const pin = $('pinEntrada').value.trim();
  const erroEl = $('erroPin');
  erroEl.classList.add('oculto');
  if (!pin) { erroEl.textContent = 'Enter your PIN.'; erroEl.classList.remove('oculto'); return; }
  const botao = $('btDesbloquear');
  botao.disabled = true;
  try {
    const r = await api.lockDesbloquear(pin);
    if (!r.ok) {
      erroEl.textContent = r.error;
      erroEl.classList.remove('oculto');
      $('pinEntrada').value = '';
      $('pinEntrada').focus();
      return;
    }
    esconderBloqueio();
    if (r.data && r.data.remounted) toast('Unlocked. The drive was mounted again.');
    const s = await chamar(null, 'estado');
    if (s) render(s);
  } finally { botao.disabled = false; }
}
$('btDesbloquear').onclick = tentarDesbloquear;
$('btDesbloquearHello').onclick = async () => {
  const botao = $('btDesbloquearHello');
  const erroEl = $('erroPin');
  erroEl.classList.add('oculto');
  botao.disabled = true;
  try {
    const r = await api.lockDesbloquearHello();
    if (!r.ok) {
      erroEl.textContent = r.error;
      erroEl.classList.remove('oculto');
      return;
    }
    esconderBloqueio();
    if (r.data && r.data.remounted) toast('Unlocked. The drive was mounted again.');
    const s = await chamar(null, 'estado');
    if (s) render(s);
  } finally { botao.disabled = false; }
};
$('pinEntrada').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); tentarDesbloquear(); } });
$('pinTeclado').addEventListener('click', (e) => {
  const alvo = e.target.closest('[data-pin]');
  if (!alvo) return;
  const input = $('pinEntrada');
  const valor = alvo.dataset.pin;
  if (valor === 'limpar') input.value = '';
  else if (valor === 'apagar') input.value = input.value.slice(0, -1);
  else if (input.value.length < 6) input.value += valor;
  input.focus();
});

function renderLock(lock) {
  if (!lock || !$('lockDesligado')) return;
  $('lockDesligado').classList.toggle('oculto', lock.enabled);
  $('lockLigado').classList.toggle('oculto', !lock.enabled);
  $('lockStatus').textContent = !lock.enabled
    ? 'Off: the window opens without a PIN.'
    : `On${lock.autoLockMinutes ? ` · locks after ${lock.autoLockMinutes} minute(s) idle` : ' · idle auto-lock off'}${lock.unmountWhenLocked ? ' · the drive is unmounted while locked' : ''}.`;
  if (document.activeElement !== $('lockAutoMinOn')) $('lockAutoMinOn').value = String(lock.autoLockMinutes);
  if (document.activeElement !== $('lockAutoMin')) $('lockAutoMin').value = String(lock.autoLockMinutes || 5);
  if (document.activeElement !== $('lockUnmountOn')) $('lockUnmountOn').checked = !!lock.unmountWhenLocked;
  if (document.activeElement !== $('lockUnmount')) $('lockUnmount').checked = !!lock.unmountWhenLocked;
  if (document.activeElement !== $('lockHelloOn')) $('lockHelloOn').checked = !!lock.hello;
  $('lockHelloEstado').textContent = !lock.helloDisponivel
    ? (lock.helloMotivo || 'Checking Windows Hello on this PC…')
    : (lock.hello ? 'Windows Hello is on: the lock screen offers fingerprint, face or Windows PIN. Your Tele2Drive PIN keeps working as the fallback.' : 'Windows Hello is available on this PC. Turn it on to unlock the window with fingerprint, face or Windows PIN.');
}
$('btLockHelloSalvar').onclick = async () => {
  const ativo = $('lockHelloOn').checked;
  const pin = $('lockHelloPin').value.trim();
  if (ativo && !pin) return toast('Enter your PIN to turn on Windows Hello unlock.', true);
  const r = await chamar($('btLockHelloSalvar'), 'helloAtivar', pin, ativo);
  if (!r) return;
  $('lockHelloPin').value = '';
  toast(ativo ? 'Windows Hello unlock is on.' : 'Windows Hello unlock is off.');
  const s = await chamar(null, 'estado');
  if (s) render(s);
};
const opcoesLock = () => ({ autoLockMinutes: Number($('lockLigado').classList.contains('oculto') ? $('lockAutoMin').value : $('lockAutoMinOn').value), unmountWhenLocked: $('lockLigado').classList.contains('oculto') ? $('lockUnmount').checked : $('lockUnmountOn').checked });
$('btLockLigar').onclick = async () => {
  const pin = $('lockPin1').value.trim();
  const repetir = $('lockPin2').value.trim();
  if (pin !== repetir) return toast('The two PINs are not the same.', true);
  if (!/^\d{4,6}$/.test(pin)) return toast('The PIN must be 4 to 6 digits.', true);
  const o = opcoesLock();
  const r = await chamar($('btLockLigar'), 'lockLigar', { pin, autoLockMinutes: o.autoLockMinutes, unmountWhenLocked: o.unmountWhenLocked });
  if (!r) return;
  $('lockPin1').value = ''; $('lockPin2').value = '';
  toast('App lock is on.');
  recarregarEstado();
};
$('btLockSalvarOpcoes').onclick = async () => {
  const r = await chamar($('btLockSalvarOpcoes'), 'lockOpcoes', opcoesLock());
  if (r) { toast('Lock options saved.'); recarregarEstado(); }
};
$('btLockAgora').onclick = async () => {
  const r = await chamar($('btLockAgora'), 'lockAgora');
  if (!r) return;
  mostrarBloqueio(r);
};
$('btLockTrocar').onclick = async () => {
  const atual = $('lockPinAtual').value.trim();
  const novo = $('lockPinNovo').value.trim();
  if (!/^\d{4,6}$/.test(novo)) return toast('The new PIN must be 4 to 6 digits.', true);
  const o = opcoesLock();
  const r = await chamar($('btLockTrocar'), 'lockLigar', { currentPin: atual, pin: novo, autoLockMinutes: o.autoLockMinutes, unmountWhenLocked: o.unmountWhenLocked });
  if (!r) return;
  $('lockPinAtual').value = ''; $('lockPinNovo').value = '';
  toast('PIN changed.');
  recarregarEstado();
};
$('btLockDesligar').onclick = async () => {
  const pin = $('lockPinAtual').value.trim();
  if (!pin) return toast('Enter the current PIN to turn the lock off.', true);
  if (!confirm('Turn off the app lock? The window will open without a PIN.')) return;
  const r = await chamar($('btLockDesligar'), 'lockDesligar', pin);
  if (!r) return;
  $('lockPinAtual').value = '';
  toast('App lock is off.');
  recarregarEstado();
};

api.aoMudarEstado(render);
chamar(null, 'estado').then((s) => s && render(s));

// --- newer version banner --------------------------------------------------------------------
// The main process asks GitHub at most once an hour and offers the matching installer/portable asset.
function mostrarAtualizacao(r) {
  const caixa = $('avisoAtualizacao');
  if (!caixa) return;
  if (!r || !r.disponivel) { caixa.classList.add('oculto'); return; }
  caixa.dataset.versao = r.versao;
  $('txtAtualizacao').textContent = `Version ${r.versao} is available — you have ${r.atual}. ${r.assetName ? `${r.assetName} is ready to download.` : 'Open the release page to see available files.'}`;
  $('btBaixarAtualizacao').textContent = r.assetName ? 'Download update' : 'Release page';
  caixa.classList.remove('oculto');
}
async function checarAtualizacao(forcar = false, botao = null) {
  const r = await chamar(botao, 'verificarAtualizacao', forcar);
  if (!r) return;
  mostrarAtualizacao(r);
  if (forcar && !r.disponivel) toast(`You are on the latest version (v${r.atual}).`);
}
$('btChecarAtualizacao').onclick = () => checarAtualizacao(true, $('btChecarAtualizacao'));
$('btBaixarAtualizacao').onclick = async () => {
  const r = await chamar($('btBaixarAtualizacao'), 'abrirAtualizacao');
  if (r) toast(r.downloaded ? `${r.name} download opened in your browser.` : 'Opening the project release page.');
};
$('btIgnorarAtualizacao').onclick = async () => {
  const caixa = $('avisoAtualizacao');
  const versao = caixa.dataset.versao;
  caixa.classList.add('oculto');
  if (versao) await chamar(null, 'ignorarAtualizacao', versao);
};
checarAtualizacao();

// Used by build/verify-login-flow.js, which loads this page in a hidden window.
export { render, salvarChave, checarAtualizacao };
