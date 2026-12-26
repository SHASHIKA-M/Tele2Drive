# Tele2Drive 1.1.0 — release candidate

This is the first release candidate of the upgrade series that started from 0.15.0. It keeps the
project's identity and architecture: same Electron/CommonJS app, same Telegram accounts and channels,
same `T:` drive through WinFsp/rclone, same WebDAV server, same config and index files.

## What is in it

| Area | Since | What changed |
| --- | --- | --- |
| Authenticated encryption | 0.17.0 | AES-256-CTR on the wire plus HMAC-SHA256 of the ciphertext per part (`part.mac`), verified in the same pass as SHA-256; key fingerprint and a password-wrapped recovery kit. Wire layout unchanged, so 0.16.x files still open. |
| Deduplication | 0.17.0 | Same size + SHA-256 + part layout → the new path points at existing messages; nothing is uploaded twice. |
| Version history | 0.17.0 | Overwrites keep the previous content as a version (bounded, prunable, restorable, reversible). |
| Backup, watcher, resumable uploads, remote sync | 0.17.0 | SHA-256 manifest folder backup, coalesced watcher, checkpointed uploads, automatic pull of another PC's newer index, three conflict settlements. |
| Previews + in-app browsing | 0.18.0 | Files list with breadcrumb, preview pane for image/video/audio/PDF/text/CSV/logs/code/Markdown, signed 10-minute loopback URLs, archive member browsing. |
| Windows Hello unlock | 0.19.0 | Fingerprint/face/Windows-PIN unlock as an extra path next to the app-lock PIN (PIN required to enable it, PIN always works). |
| Android contract | 0.20.0 | `docs/ANDROID-API.md` + machine-readable `src/contrato-android.js` with an index-snapshot validator, surfaced in the Recovery tab. |
| Polish | 1.0.0 | Bounded list rendering, preview-dialog busy state/focus return/media release, release gate test, these documents. |
| LAN access for phones and other PCs | 1.1.0 | Opt-in network listener for the local WebDAV server (default port 8484), Basic + Bearer auth, connection details on the clipboard, loopback restored when switched off or restarted. |

The full capability-by-capability comparison with the reference project is in
[`FEATURE-COMPARISON.md`](../FEATURE-COMPARISON.md); the module plan and the GPL boundary are in
[`docs/ULTIMATE-UPGRADE.md`](ULTIMATE-UPGRADE.md).

## How to verify this build

```bash
npm ci
npm test                 # 40 suites on Linux/macOS (2 Windows-only suites self-skip), 0 failures
node build/check-wiring.js   # 45 static wiring checks, "missing in html: (none)"
npm run bench:read       # in-process read/cache benchmark (informational)
```

The release gate (`test/test-fase8-release.js`) checks version consistency, the Electron hardening and
CSP, the absence of `eval`/shell usage, branding, documentation, and that every suite on disk runs.

### What was verified in this build environment (Linux sandbox)

* `npm test`: **40 suites**, 0 failures. `test-icones` and `test-drive` self-skip here (they need a
  Windows executable with icon resources and, for the drive test, `vendor/rclone.exe` plus WinFsp);
  both now print why they skipped instead of failing, and the Windows workflow runs them for real.
* `node build/check-wiring.js`: **45 checks**, `missing in html : (none)`.
* The renderer was booted in jsdom against a mocked preload bridge and the flows were exercised:
  Files list → preview (image + Markdown) → archive member table → empty folder → close, the lock
  screen with the Windows Hello button (plus the PIN fallback and the availability probe), and the
  Android contract card (summary, export, snapshot rejection message).
* `npx electron-builder --linux dir` could **not** finish here: the Electron distribution download is
  blocked by the sandbox network policy. The packaging manifest is therefore checked statically by
  `test/test-fase8-release.js` (every `require`, every asset referenced by `index.html`, and the
  `build.files` globs must match), and the actual installer must be produced on Windows.

`npm run dist` builds the Windows installer and portable executable with electron-builder on Windows,
because it needs NSIS and the pinned `vendor/rclone.exe` + `vendor/winfsp.msi`. The new
`.github/workflows/windows-ci.yml` does exactly that on `windows-latest`: it runs `npm ci`, the wiring
check, `node --check`, the full test suite (including the two Windows-only suites), builds the installer
and portable app, writes `dist/SHA256SUMS.txt`, uploads them as the `tele2drive-windows` artifact and —
for a `v*` tag — attaches the same three files to the GitHub release.

## Known limitations

These are deliberate, documented boundaries — not unfinished work:

- **No in-app Office/HEIC/spreadsheet viewer.** DOCX/XLSX/PPTX/HEIC open in the app that owns them.
  Adding a renderer would mean shipping a converter or uploading the file to a third-party service;
  both were rejected for privacy and size reasons.
- **TrueCrypt-style disk encryption is not the goal.** Encryption is per file, client-side, and
  optional; the app lock protects the window, not the bytes on disk.
- **Windows Hello needs Windows 10/11 with Windows PowerShell 5.1.** There is no macOS/Linux biometric
  path; the PIN remains the fallback everywhere.
- **No Android client.** `docs/ANDROID-API.md` defines what one would implement; the validator proves
  a snapshot conforms, not that an app exists.
- **Telegram limits still apply:** 2 GB per file, 512 KiB upload parts, FloodWait on heavy reads.
- **The `T:` drive needs WinFsp (and rclone for cache mode).** WebDAV and the in-app browser work
  without them.
- **No global bandwidth scheduler, no keyboard shortcuts, no drag-and-drop into the window** — listed
  as future candidates in `FEATURE-COMPARISON.md`.

## Merging

`feature/tele2drive-ultimate` (branch `arena/fd7ac293-tele2drive`) is merged into `main` only after the
checklist in [`RELEASE-CHECKLIST.md`](RELEASE-CHECKLIST.md) passes **and** the repository owner
authorises the merge.
