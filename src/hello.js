'use strict';
// Windows Hello unlock for the app lock (phase 6).
//
// Implemented independently from a behavioural description: Windows exposes Face/fingerprint/PIN
// consent through WinRT `UserConsentVerifier`. Electron has no binding for it, so this module calls
// the WinRT type from PowerShell (Windows PowerShell 5.1, which is present on every supported
// Windows 10/11 install). Nothing here is a Tauri/Rust port and no GPL source was consulted.
//
// Rules that keep this safe:
//   * Hello is only an *additional* unlock path. The PIN record stays in config and keeps working
//     when Hello is missing, disabled by policy, out of retries or busy.
//   * The result is a tri-state from the OS ("Verified", "Canceled", ...), never a PIN we invent.
//     Anything other than "Verified" leaves the window locked.
//   * The prompt text is escaped and handed to PowerShell as an EncodedCommand (base64 UTF-16LE), so
//     no user or file name can become script code.
//   * The availability probe is cached for a short time; a failed probe never blocks the PIN.

const POWERSHELL = 'powershell.exe';
const TIMEOUT_PROBE_MS = 15_000;
const TIMEOUT_PROMPT_MS = 90_000;   // the user has to look at the camera / touch the reader
const CACHE_MS = 60_000;

const DISPONIBILIDADE = {
  Available: { disponivel: true, motivo: null },
  DeviceNotPresent: { disponivel: false, motivo: 'This PC has no Windows Hello device (fingerprint reader, face camera or security key).' },
  NotConfiguredForUser: { disponivel: false, motivo: 'Windows Hello is not set up for your Windows user. Set up a PIN, fingerprint or face in Windows Settings first.' },
  DisabledByPolicy: { disponivel: false, motivo: 'Windows Hello is disabled by a policy on this PC.' },
  DeviceBusy: { disponivel: false, motivo: 'The Windows Hello device is busy.' },
};

const RESULTADO = {
  Verified: { ok: true, motivo: null },
  DeviceNotPresent: { ok: false, motivo: 'Windows Hello device not found.' },
  NotConfiguredForUser: { ok: false, motivo: 'Windows Hello is not set up for this Windows user.' },
  DisabledByPolicy: { ok: false, motivo: 'Windows Hello is disabled by policy.' },
  DeviceBusy: { ok: false, motivo: 'The Windows Hello device is busy. Try again.' },
  RetriesExhausted: { ok: false, motivo: 'Too many Windows Hello attempts. Use your Tele2Drive PIN.' },
  Canceled: { ok: false, motivo: 'Windows Hello verification was cancelled.' },
};

/** Single quotes are the only escape PowerShell needs inside a single-quoted literal. */
function aspas(texto) {
  return String(texto == null ? '' : texto)
    .replace(/[\r\n\u0000-\u001f\u007f]/g, ' ')
    .replace(/'/g, "''")
    .slice(0, 200);
}

function scriptDisponibilidade() {
  return `
$null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
$op = [Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()
$task = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]).Invoke($null, @($op))
$task.Wait(10000) | Out-Null
Write-Output ('T2D:AVAILABILITY=' + $task.Result.ToString())
`;
}

function scriptVerificacao(mensagem) {
  return `
$null = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
$op = [Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync('${aspas(mensagem)}')
$task = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerificationResult]).Invoke($null, @($op))
$task.Wait(80000) | Out-Null
Write-Output ('T2D:RESULT=' + $task.Result.ToString())
`;
}

/** PowerShell's EncodedCommand form: base64 of UTF-16LE, so no shell quoting is involved at all. */
function encodedCommand(script) {
  return Buffer.from(String(script), 'utf16le').toString('base64');
}

function lerEtiqueta(saida, etiqueta) {
  const m = new RegExp(`T2D:${etiqueta}=([A-Za-z]+)`).exec(String(saida || ''));
  return m ? m[1] : null;
}

function interpretarDisponibilidade(saida) {
  const valor = lerEtiqueta(saida, 'AVAILABILITY');
  const r = valor && DISPONIBILIDADE[valor];
  if (r) return { disponivel: r.disponivel, motivo: r.motivo, estado: valor };
  return { disponivel: false, motivo: 'Windows Hello could not be checked on this PC.', estado: valor || 'unknown' };
}

function interpretarVerificacao(saida) {
  const valor = lerEtiqueta(saida, 'RESULT');
  const r = valor && RESULTADO[valor];
  if (r) return { ok: r.ok, motivo: r.motivo, estado: valor };
  return { ok: false, motivo: 'Windows Hello did not answer. Use your Tele2Drive PIN.', estado: valor || 'unknown' };
}

/**
 * Builds the Hello client.
 * `exec(arquivo, argumentos, opcoes)` must return a promise of `{ stdout, stderr }` (child_process.execFile).
 */
function criar({ plataforma = process.platform, exec, timeoutProbe = TIMEOUT_PROBE_MS, timeoutPrompt = TIMEOUT_PROMPT_MS, cacheMs = CACHE_MS, agora = () => Date.now(), log = () => {} } = {}) {
  let cache = null;      // { at, resultado }
  let emAndamento = null; // a probe running right now

  const rodar = async (script, timeout) => {
    if (typeof exec !== 'function') throw new Error('Windows Hello is unavailable in this build.');
    try {
      const r = await exec(POWERSHELL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodedCommand(script)], { windowsHide: true, timeout, maxBuffer: 64 * 1024 });
      return `${(r && r.stdout) || ''}${(r && r.stderr) || ''}`;
    } catch (e) {
      // A timeout kills powershell.exe; treated as "no answer", never as success.
      log(`Windows Hello helper failed: ${e && e.message}`);
      return '';
    }
  };

  /** { disponivel, motivo, estado } — cached briefly, never throws. */
  async function disponibilidade({ forcar = false } = {}) {
    if (plataforma !== 'win32') return { disponivel: false, motivo: 'Windows Hello is only available on Windows.', estado: 'not-windows' };
    if (!forcar && cache && agora() - cache.at < cacheMs) return cache.resultado;
    if (!forcar && emAndamento) return emAndamento;
    emAndamento = (async () => {
      const saida = await rodar(scriptDisponibilidade(), timeoutProbe);
      const resultado = interpretarDisponibilidade(saida);
      cache = { at: agora(), resultado };
      return resultado;
    })();
    try { return await emAndamento; } finally { emAndamento = null; }
  }

  /** Asks Windows to verify the user. Resolves { ok, motivo, estado }; never throws. */
  async function verificar(mensagem = 'Unlock Tele2Drive') {
    if (plataforma !== 'win32') return { ok: false, motivo: 'Windows Hello is only available on Windows.', estado: 'not-windows' };
    const disp = await disponibilidade();
    if (!disp.disponivel) return { ok: false, motivo: disp.motivo, estado: disp.estado };
    const saida = await rodar(scriptVerificacao(mensagem), timeoutPrompt);
    const r = interpretarVerificacao(saida);
    if (!r.ok) log(`Windows Hello verification: ${r.estado}`);
    return r;
  }

  return { disponibilidade, verificar };
}

module.exports = {
  criar, interpretarDisponibilidade, interpretarVerificacao, aspas, encodedCommand,
  scriptDisponibilidade, scriptVerificacao, POWERSHELL, DISPONIBILIDADE, RESULTADO,
};
