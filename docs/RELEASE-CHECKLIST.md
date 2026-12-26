# Release checklist — Tele2Drive 1.0.0

Run from the repository root on the release commit. Every line must pass before the branch is merged
into `main`, and the merge itself needs the owner's explicit authorisation.

## 1. Environment

```bash
npm ci                                     # exact lockfile, no scripts
node -e "require('big-integer'); require('telegram')"   # GramJS loads
```

## 2. Tests and static checks

```bash
npm test                                   # 40 suites; test-icones/test-drive self-skip off Windows
node build/check-wiring.js                 # 45 checks, "missing in html : (none)"
node --check main.js && node --check preload.js
for f in src/*.js renderer/app.js; do node --check "$f"; done
npm run bench:read                         # informational; no assertion
```

Expected: exit code 0 for each command, no `AssertionError`, no `FALHOU`, no unhandled rejection.

## 3. Release gate specifics

* `test/test-fase8-release.js` green (version consistency, CSP/Electron hardening, no `eval`/shell,
  branding, docs, every suite in `npm test`).
* `package.json`, `package-lock.json` and `CHANGELOG.md` all say `1.0.0`.
* `docs/ULTIMATE-UPGRADE.md` has **P1…P8 marked done** and no pending range.
* `CHANGELOG.md` newest section is the version being built.

## 4. Product sanity (manual, Windows machine)

- [ ] Sign in (QR + phone code), mount `T:`, copy a folder in both directions, rename/move.
- [ ] Turn on encryption; upload, download, seek inside a video, verify integrity; legacy file still opens.
- [ ] Turn on versions; overwrite a file; restore the previous version; delete a version.
- [ ] Folder backup: run once, change a file, run again (only the change uploads), preview a restore.
- [ ] Preview an image, a video, a PDF, a Markdown file, a source file; open a DOCX via the fallback.
- [ ] Archive Center: Browse a ZIP and a split RAR; extract one; pause/resume/cancel; integrity test.
- [ ] App lock: PIN unlock, wrong-PIN throttle, idle lock, unmount-while-locked; Windows Hello unlock
      and PIN still working with Hello enabled.
- [ ] Recovery tab: export diagnostics, verify integrity, export/check the Android contract.
- [ ] Dark and light themes, English and Sinhala, glass settings, tray menu, auto-update banner.

## 5. Packaging

> The sandbox used for development cannot download the Electron distribution (network policy), so the
> `electron-builder --dir` pass stops there. That is an environment limit, not a repository defect: the
> manifest is verified statically by `test/test-fase8-release.js`, and the real artifacts are built by
> `.github/workflows/windows-ci.yml` (`Windows tests and build`), which runs `npm ci`, the static wiring
> check, `node --check`, the full 40-suite `npm test` **on Windows** (where `test-icones` and
> `test-drive` really run), then builds the NSIS installer and the portable app, writes
> `dist/SHA256SUMS.txt` and uploads `tele2drive-windows` as a workflow artifact.
>
> Trigger it with **Actions → Windows tests and build → Run workflow**, or push to `main` / a `v*` tag.
> The suites that need tools rather than an OS now skip with a reason instead of failing:
> `test-icones` needs `regedit.exe` and `node_modules/electron/dist/electron.exe`, `test-drive` needs
> `vendor/rclone.exe` and an installed WinFsp. The dispatch-only **Real drive mount** job fetches both and
> runs the mount test for real.


Preferred path (no local Windows needed): run the **Windows tests and build** workflow and download
the `tele2drive-windows` artifact. On a `v*` tag the same workflow also runs the **attach-release** job,
which uploads the installer, the portable app and `SHA256SUMS.txt` to that GitHub release — so the order
is: create the release (pre-release while it is a candidate), then push the tag, and the assets arrive by
themselves. On a Windows machine, the equivalent commands are:

```bash
npm run dist:personal        # Windows: NSIS installer + portable
npm run dist:public          # Windows, public config, no publish
```

* Artifacts named `Tele2Drive-1.0.0-setup.exe` / `Tele2Drive-1.0.0-portable.exe`.
* Install on a clean Windows VM: first run creates the data folder, WinFsp/rclone detection works,
  uninstall leaves the user's data untouched.
* `LICENSE`, `README.md` and the third-party notices are present in the package.

## 6. Licensing and provenance

* No GPL-3.0-or-later source from the reference project is present; each new module states that it was
  implemented independently (`src/previas-conteudo.js`, `src/hello.js`, `src/contrato-android.js`,
  `src/backup.js`, `src/vigia.js`, `src/checkpoints.js`, `src/envio-local.js`, `src/sync-remoto.js`).
* `docs/ULTIMATE-UPGRADE.md` §6 records what was taken (capability names, UX expectations, failure
  modes) and what was not (any Rust/TypeScript source, any GPL file).
* Footer and `productName`/`copyright` keep `Tele2Drive` and
  `Modified by SHASHIKA-M · Based on KINETIX-LAB`.

## 7. Merge (owner authorisation required)

```bash
git log --oneline main..arena/fd7ac293-tele2drive   # review the phase commits
gh pr create --base main --head arena/fd7ac293-tele2drive \
  --title "Tele2Drive 1.0.0: previews, Hello unlock, Android contract, release candidate" \
  --body-file docs/RELEASE-NOTES.md
```

Merge only after the owner approves; then tag `v1.0.0` and publish the artifacts.
