'use strict';
// Windows Hello unlock path (phase 6): WinRT result parsing, the encoded PowerShell command,
// availability caching, and the rule that only "Verified" unlocks — plus the PIN fallback.
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const hello = require('../src/hello');
const appLock = require('../src/app-lock');

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };
const resposta = (saida) => async () => ({ stdout: saida, stderr: '' });

(async () => {
  await ok('availability results map to a reason the user can act on', () => {
    assert.deepStrictEqual(hello.interpretarDisponibilidade('T2D:AVAILABILITY=Available'), { disponivel: true, motivo: null, estado: 'Available' });
    const semLeitor = hello.interpretarDisponibilidade('T2D:AVAILABILITY=DeviceNotPresent');
    assert.strictEqual(semLeitor.disponivel, false);
    assert.ok(/no Windows Hello device/i.test(semLeitor.motivo));
    assert.ok(/Set up|not set up/i.test(hello.interpretarDisponibilidade('T2D:AVAILABILITY=NotConfiguredForUser').motivo));
    assert.ok(/policy/i.test(hello.interpretarDisponibilidade('T2D:AVAILABILITY=DisabledByPolicy').motivo));
    assert.strictEqual(hello.interpretarDisponibilidade('garbage').disponivel, false);
    assert.strictEqual(hello.interpretarDisponibilidade('').disponivel, false);
  });

  await ok('only "Verified" counts as a successful unlock', () => {
    assert.strictEqual(hello.interpretarVerificacao('T2D:RESULT=Verified').ok, true);
    for (const estado of ['Canceled', 'RetriesExhausted', 'DeviceBusy', 'DeviceNotPresent', 'DisabledByPolicy', 'NotConfiguredForUser']) {
      const r = hello.interpretarVerificacao(`noise\nT2D:RESULT=${estado}\n`);
      assert.strictEqual(r.ok, false, `${estado} must not unlock`);
      assert.ok(r.motivo && r.motivo.length > 5);
    }
    assert.strictEqual(hello.interpretarVerificacao('T2D:RESULT=SomethingNew').ok, false);
    assert.strictEqual(hello.interpretarVerificacao('').ok, false);
  });

  await ok('non-Windows platforms never spawn a process', async () => {
    let chamado = 0;
    const cliente = hello.criar({ plataforma: 'linux', exec: async () => { chamado++; return { stdout: 'T2D:AVAILABILITY=Available' }; } });
    const d = await cliente.disponibilidade();
    assert.strictEqual(d.disponivel, false);
    assert.strictEqual(d.estado, 'not-windows');
    const v = await cliente.verificar('test');
    assert.strictEqual(v.ok, false);
    assert.strictEqual(chamado, 0);
  });

  await ok('the agreed PowerShell invocation is encoded, hidden and time-limited', async () => {
    const chamadas = [];
    const cliente = hello.criar({
      plataforma: 'win32',
      exec: async (arquivo, args, opcoes) => { chamadas.push({ arquivo, args, opcoes }); return { stdout: 'T2D:AVAILABILITY=Available' }; },
      timeoutProbe: 1234,
    });
    await cliente.disponibilidade();
    const [c] = chamadas;
    assert.strictEqual(c.arquivo, 'powershell.exe');
    assert.ok(c.args.includes('-NoProfile') && c.args.includes('-NonInteractive'));
    const i = c.args.indexOf('-EncodedCommand');
    assert.ok(i > 0, 'the script must travel as an EncodedCommand');
    const script = Buffer.from(c.args[i + 1], 'base64').toString('utf16le');
    assert.ok(script.includes('UserConsentVerifier'));
    assert.ok(script.includes('CheckAvailabilityAsync'));
    assert.strictEqual(c.opcoes.windowsHide, true);
    assert.strictEqual(c.opcoes.timeout, 1234);
  });

  await ok('the prompt cannot inject PowerShell code', async () => {
    const chamadas = [];
    const cliente = hello.criar({
      plataforma: 'win32',
      exec: async (arquivo, args) => {
        chamadas.push(args);
        const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
        if (script.includes('CheckAvailabilityAsync')) return { stdout: 'T2D:AVAILABILITY=Available' };
        return { stdout: 'T2D:RESULT=Verified' };
      },
    });
    const r = await cliente.verificar("it's'); Start-Process calc; ('x\nRemove-Item C:\\ ");
    assert.strictEqual(r.ok, true);
    const prompt = Buffer.from(chamadas[1][chamadas[1].indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
    assert.ok(prompt.includes("RequestVerificationAsync('it''s''); Start-Process calc; (''x Remove-Item C:\\ ')"), prompt.split('\n').find((l) => l.includes('RequestVerification')));
    assert.ok(!/RequestVerificationAsync\('it's/.test(prompt), 'a single quote must be doubled, not left raw');
  });

  await ok('availability is cached and can be forced', async () => {
    let chamadas = 0;
    let agora = 1000;
    const cliente = hello.criar({
      plataforma: 'win32', agora: () => agora, cacheMs: 500,
      exec: async () => { chamadas++; return { stdout: 'T2D:AVAILABILITY=Available' }; },
    });
    await cliente.disponibilidade(); await cliente.disponibilidade(); await cliente.disponibilidade();
    assert.strictEqual(chamadas, 1);
    agora += 600;
    await cliente.disponibilidade();
    assert.strictEqual(chamadas, 2);
    await cliente.disponibilidade({ forcar: true });
    assert.strictEqual(chamadas, 3);
  });

  await ok('concurrent probes share one process', async () => {
    let chamadas = 0;
    const cliente = hello.criar({
      plataforma: 'win32',
      exec: async () => { chamadas++; await new Promise((r) => setTimeout(r, 30)); return { stdout: 'T2D:AVAILABILITY=Available' }; },
    });
    const [a, b, c] = await Promise.all([cliente.disponibilidade(), cliente.disponibilidade(), cliente.disponibilidade()]);
    assert.strictEqual(chamadas, 1);
    assert.deepStrictEqual(a, b); assert.deepStrictEqual(b, c);
  });

  await ok('a helper that fails or hangs never unlocks anything', async () => {
    const falha = hello.criar({ plataforma: 'win32', exec: async () => { throw new Error('ETIMEDOUT'); } });
    assert.strictEqual((await falha.disponibilidade()).disponivel, false);
    const v = await falha.verificar('x');
    assert.strictEqual(v.ok, false);
    const vazio = hello.criar({ plataforma: 'win32', exec: resposta('') });
    assert.strictEqual((await vazio.verificar('x')).ok, false);
  });

  await ok('unavailable Hello reports the reason instead of prompting', async () => {
    let prompts = 0;
    const cliente = hello.criar({
      plataforma: 'win32',
      exec: async (arquivo, args) => {
        const script = Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
        if (script.includes('RequestVerificationAsync')) prompts++;
        return { stdout: 'T2D:AVAILABILITY=NotConfiguredForUser' };
      },
    });
    const r = await cliente.verificar('unlock');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(prompts, 0);
    assert.ok(/not set up/i.test(r.motivo));
  });

  await ok('the lock keeps the PIN when Hello is on, and Hello needs a PIN record', () => {
    const cfg = {};
    assert.throws(() => appLock.setHello(cfg, true), /Turn on the app lock/);
    appLock.writeLock(cfg, { pin: '4821' });
    assert.strictEqual(appLock.publicLock(cfg).hello, false);
    appLock.setHello(cfg, true);
    const pub = appLock.publicLock(cfg);
    assert.strictEqual(pub.hello, true);
    assert.strictEqual(pub.enabled, true);
    assert.ok(appLock.verifyPin(appLock.readLock(cfg).record, '4821'), 'the PIN still unlocks while Hello is on');
    appLock.setHello(cfg, false);
    assert.strictEqual(appLock.publicLock(cfg).hello, false);
    assert.ok(appLock.verifyPin(appLock.readLock(cfg).record, '4821'));
  });

  await ok('the lock config never exposes the PIN hash to the window', () => {
    const cfg = {};
    appLock.writeLock(cfg, { pin: '9174' });
    appLock.setHello(cfg, true);
    const pub = appLock.publicLock(cfg);
    assert.deepStrictEqual(Object.keys(pub).sort(), ['autoLockMinutes', 'enabled', 'hello', 'unmountWhenLocked']);
    assert.ok(!JSON.stringify(pub).includes(cfg.lock.hash));
  });

  await ok('the main process gates Hello to the lock screen only', () => {
    const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    assert.ok(/ALLOWED_WHILE_LOCKED = new Set\(\[[^\]]*'lockUnlockHello'/.test(main));
    assert.ok(/ALLOWED_WHILE_LOCKED = new Set\(\[[^\]]*'helloInfo'/.test(main));
    assert.ok(main.includes('async function unlockAppHello()'));
    assert.ok(main.includes("if (!l.hello) throw new Error('Windows Hello unlock is off. Enter your PIN.')"));
    assert.ok(main.includes('appLock.verifyPin(l.record, pin)'), 'turning Hello on requires the PIN');
    const preload = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
    assert.ok(preload.includes("lockDesbloquearHello: call('lockUnlockHello')"));
    assert.ok(preload.includes("helloAtivar: call('helloAtivar')"));
  });

  console.log(`\n${n} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
