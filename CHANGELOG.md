# Changelog

## 1.1.0 (release candidate)

- **Use the drive from a phone or another computer (opt-in LAN WebDAV).** Options › *Android and other devices* can move the local WebDAV server from `127.0.0.1` to the network on a port you choose (default 8484). It is off by default, the address is shown (`http://<your-ip>:8484/`), and *Copy connection details* puts the URL, the user name `tele2drive` and this session's token on the clipboard so they can be typed once into the phone. Turning the switch off (or restarting) puts the server back on loopback; the token is regenerated on every start, and it never reaches the renderer.
- **Basic authentication.** Android WebDAV clients only speak Basic, so the server now accepts `Basic base64(user:token)` as well as `Bearer <token>`; the password is compared in constant time, the user name is ignored, and a wrong or missing password gets a `401` with `WWW-Authenticate: Basic`. Signed preview links still work for `GET`/`HEAD` only, so a link on a photo can never be used to write.
- **Honest limits in the UI**: plain HTTP on the local network is not encrypted, ports below 1024 need administrator rights, and the listener reverts to loopback if the port cannot be bound (with a log line and the switch turned off).
- New IPC channels `lanInfo`, `lanSalvar`, `lanCopiar`, state field `lan`, `src/webdav.js` (`host`, `listen(port, host)`, `rebind`, `_autorizado`, `_segredoConfere`), `test/test-webdav-lan.js` (11 checks) and two wiring checks.

## 1.0.0 (release candidate)

First release candidate of the upgrade series. It contains everything from 0.16.0–0.20.0 plus the
polish pass below; nothing was removed and no storage format changed (index files, encrypted files and
versions written by 0.16.x still open).

- **Bounded lists.** A folder renders at most 300 rows and an archive listing at most 500, each saying
  how many entries were left out, so a folder with thousands of files cannot freeze the window.
- **Preview dialog polish.** Opening a preview marks the pane busy and ignores a second request while
  the first is in flight; closing returns focus to the row that opened it, releases the `<video>`/
  `<audio>` element and clears the pane, and `Esc` works because the pane is a real `<dialog>`.
- **Release gate.** `test/test-fase8-release.js` fails the build if the version in `package.json`,
  `package-lock.json` and `CHANGELOG.md` disagree, if a phase is not marked done in the roadmap, if the
  Electron hardening (`contextIsolation`, `sandbox`, no `nodeIntegration`, denied window.open and
  navigation) or the CSP weakens, if a shipped module uses `eval`, `new Function` or a shell, if the
  branding disappears, or if a suite on disk is not part of `npm test`.
- **Release documents.** `docs/RELEASE-NOTES.md` (what is in 1.0.0, how to verify it, known
  limitations) and `docs/RELEASE-CHECKLIST.md` (the exact commands and the merge gate).

## 0.20.0 beta

- **Android API contract.** `docs/ANDROID-API.md` states what a phone client would have to implement to use the same account, the same channels and the same index as this computer: the index snapshot (`teledisco-indice.json`, pinned, `rev`, nodes, parts), the part layout and 512 KiB / 2 GB limits, the deduplication rule, the AES-256-CTR + HMAC envelope and how the master key is wrapped, the `(sync conflict <hash>)` naming, every `meta` key, and what is explicitly out of scope. No Android client ships — the document is the contract.
- **The contract is code, not prose.** `src/contrato-android.js` describes the same thing as JSON, validates any index snapshot against the rules it enforces (`validar`), and `test/test-contrato-android.js` fails when the document, the module, `IndexStore.toJSON`, `sync.js`, `telegram.js`, `dedupe.js` or `cifra.js` disagree. New IPC channels `androidContract`, `salvarContratoAndroid` and `validarIndice`, and a **Android API contract** card in the Recovery tab that shows the summary, exports `tele2drive-android-contract.json` and checks a snapshot file.
- The validator reports legacy encrypted parts without a MAC as *unauthenticated* rather than verified, so an exported index is judged the same way the app judges it.

## 0.19.0 beta

- **Windows Hello unlock.** With the app lock on, Options › App lock can turn on fingerprint, face or Windows PIN unlock; the lock screen then offers **Unlock with Windows Hello** next to the Tele2Drive PIN. Hello is an extra way in, never the only one: the PIN record stays, is still verified in constant time, and still works when Hello is missing, not set up, disabled by policy, busy or out of retries. Turning Hello on requires the current PIN, and the window never learns anything about the biometric data — only the OS verdict ("Verified", "Canceled", …).
- **How it is called.** Electron has no WinRT binding, so `src/hello.js` asks `Windows.Security.Credentials.UI.UserConsentVerifier` through Windows PowerShell with `-NoProfile -NonInteractive -EncodedCommand` (base64 UTF-16LE), `windowsHide`, a 15 s probe timeout and a 90 s prompt timeout. The prompt text is escaped (single quotes doubled, control characters removed) and never assembled from file names at call time, so no input can become script code. Availability is cached for a minute and concurrent probes share one process.
- **Failure modes are explicit.** A helper that hangs or throws, an empty answer, an unknown enum value, a cancelled prompt or exhausted retries all leave the window locked with the reason shown; the PIN throttle is untouched, and the PIN entry stays enabled throughout.
- New IPC channels `lockUnlockHello`, `helloInfo` and `helloAtivar` (all three allowed while locked, because the lock screen is the only caller), new `test/test-hello.js` (12 checks) and two wiring checks.

## 0.18.0 beta

- **Preview pane.** A file in the new Files list opens in a preview dialog that reads only what it needs from Telegram through the existing range reader: images, video (seekable) and audio play in place, PDFs render in the embedded viewer, and Markdown, plain text, CSV/logs and source code appear as text. Nothing is uploaded, converted or sent to a third-party service. Office documents, archives and executables keep the honest fallback — metadata plus "Open in the default app".
- **Signed, expiring loopback URLs.** `<img>`, `<video>` and `<iframe>` cannot send an `Authorization` header, so previews never reuse the WebDAV token. `DriveServer.previewUrl()` signs the exact path plus an expiry (HMAC-SHA256, per-process random secret, 10 minutes) and the server accepts that signature only for `GET`/`HEAD`, on `127.0.0.1`, for that one path. Changing the path or the expiry invalidates it; a new process cannot verify an old link. The window's CSP was opened for loopback media only (`img-src`/`media-src`/`frame-src`/`connect-src http://127.0.0.1:*`), not for the wider web.
- **Bounded, escaped text previews.** `src/previas-conteudo.js` classifies a file, sniffs binary content (NUL byte in the head), reads at most 512 KB through range reads, and renders through a small highlighter and a Markdown subset renderer that escape every byte of the file before adding their own tags — a document can never inject markup, and links are limited to `http(s)`.
- **Files list in the app.** The Drive tab now has a folder list with a breadcrumb, so the drive can be browsed without Explorer. Folders open in place, files offer Preview / Open / History, and the search and favorites surface is unchanged.
- **Archive browsing.** Archive Center rows gained **Browse**: the member list of a ZIP/RAR/7z set is read from the existing 7-Zip `-slt` (or WinRAR `lb`) listing without extracting anything — name, size, packed size, folder flag, encryption flag, missing volumes — capped at 2,000 rows. `src/archives.js` grew `listMembers()`; extraction, pause/resume/cancel and the integrity test are unchanged.
- New IPC channels `listFolder`, `previewInfo`, `previewText` and `archiveMembers` with preload entries, new wiring checks (signed-link rules, CSP scope, archive browse), new suites `test/test-previa-conteudo.js` and `test/test-previa-url.js`, and Sinhala strings for the new surfaces.

## 0.17.0 beta

- **Authenticated encryption.** Encrypted uploads now carry an HMAC-SHA256 of the ciphertext (encrypt-then-MAC, subkey derived with HKDF-SHA256 from the master key), stored per part in the index. AES-256-CTR is unchanged on the wire, so random reads, video seeking and every file uploaded by 0.16.0 keep working; the integrity check now verifies the tag in the same pass that verifies SHA-256 and reports `authentication mismatch` instead of silently returning altered bytes. Legacy encrypted files (no tag) are reported as "without a MAC" rather than as verified.
- **Encryption key management.** Options > File encryption shows the key fingerprint (the same code on every computer using that key) and can save a recovery kit: the key wrapped with the user's password, useful when the index on the channel is lost. The kit is useless without the password; the master key is never written in clear.
- **SHA-256 duplicate detection.** When an upload has the same size and SHA-256 as a file already in the account and the same part layout, the new file points at the existing Telegram messages and the fresh copy is deleted again, so identical content is stored once. Files under 4 MB are skipped, and each file keeps its own part list so deleting one copy never breaks the other. Options > Duplicates and file versions toggles it and shows how much space the stored duplicates occupy.
- **File version history.** Overwriting a file keeps the previous content as a version (default 5 per file, oldest pruned first, with a total budget and a cap on the number of tracked paths). Versions only reference messages — nothing is re-uploaded — and their messages are protected from the orphan cleaner until the version is dropped. A **History** button next to every search result lists the versions with size and date, restores one (the current content becomes a version too, so restoring is reversible) or deletes one.
- **New modules** `src/dedupe.js` and `src/versoes.js`, new IPC channels (`versions`, `restoreVersion`, `deleteVersion`, `exportRecoveryKit`) with preload entries, wiring checks and three new test suites (`test-cifra-autenticada`, `test-dedupe-versoes`, `test-dedupe-upload`).
- **Folder backup with SHA-256 manifests.** Options > Folder backup mirrors a local folder into a drive folder. The first run uploads everything; later runs compare size and date and confirm changed files by SHA-256, so only real changes are sent. Junk is ignored (`Thumbs.db`, `~$` lock files, `.tmp`, `.git`, `node_modules`, our own cache), deletions are never applied silently (optional "move removed files to the Recycle Bin"), and the manifest is stored in the index so another computer can preview a restore. Local files are hashed *before* uploading, so content already in the account is never sent twice.
- **Folder watching.** The folder is watched (Windows recursive `fs.watch`) and changes are coalesced in a debounce window before a run starts, so editors and extractors that write in bursts do not trigger an upload each time. When the platform cannot watch, the schedule still works.
- **Resumable uploads.** `src/checkpoints.js` records the Telegram file id and how many parts were accepted for an interrupted upload; the next attempt reuses them and only sends the rest, while the MAC and the size check still cover the whole file. A checkpoint is only reused when the source still has the same size and hash, and entries expire after seven days.
- **Multi-device sync without pressing a button.** A newer index written by another computer is pulled on its own schedule (1–60 minutes, off switch in Sync > Other computers); the pull is cheap — nothing is uploaded and nothing is merged unless the channel really has a newer snapshot.
- **Sync conflict actions.** Each preserved copy can now be settled from the Sync tab: *Keep original*, *Use the copy* (the replaced content stays in History, so it is reversible) or *Keep both*. Version lists are merged across computers so another PC's versions are not treated as orphans.
- New modules `src/backup.js`, `src/vigia.js`, `src/checkpoints.js`, `src/envio-local.js`, `src/sync-remoto.js`; new IPC channels (`backupInfo`, `backupSave`, `backupNow`, `chooseBackupFolder`, `resolveConflict`); new suites `test/test-backup-sync.js` and `test/test-envio-local.js`.
- Added `docs/ULTIMATE-UPGRADE.md`: audit of the current architecture, capability-by-capability comparison with the reference project, module plan and the GPL boundary.

## 0.16.0 beta

- Added a configurable connection route for the Telegram transport: MTProto (MTProxy) and SOCKS5 proxies, with `tg://proxy`, `t.me/proxy`, `tg://socks`, `t.me/socks` and `socks5://` link import, per-route reachability testing (plus a real Telegram handshake when an app key is available), and route status on the Drive dashboard and login screen. The route applies before sign-in; while a drive is mounted the saved route takes effect on the next connect because the local server keeps the Telegram client it was created with. HTTP CONNECT proxies are rejected explicitly (unsupported by the GramJS sockets), and Fake-TLS (`ee…`) secrets are reduced to their padded form, which those servers usually refuse.
- Proxy secrets and passwords are stored under their own config keys and encrypted with Windows DPAPI (or the local AES-256-GCM fallback), like the session string, and are never returned to the window; the interface only learns whether a secret is saved.
- Added an optional app lock: a 4–6 digit PIN (scrypt hash + constant-time check, in-memory wrong-PIN throttle that survives a restart only as a wait, not as a stored counter), idle auto-lock from 1 to 30 minutes via OS idle time, lock on Windows lock/suspend, and an option to unmount the drive while locked. While locked, every other IPC channel is refused and the state snapshot is redacted; the tray hides account names and drive letters.
- Replaced the substring-only drive search with ranked fuzzy search (exact/token/prefix/substring scoring plus a trigram fallback for typos), strict folder-name matching, inline filters (`ext:`, `type:`, `size>`, `size<`, `after:`, `before:`) and Drive-tab filters for kind, size and last change. Results are capped at 200 and report the total number of matches.
- Added `test/test-proxy.js`, `test/test-app-lock.js` and `test/test-busca-fuzzy.js`, and extended `build/check-wiring.js` with proxy, app-lock and search wiring checks.
- Fixed three interface defects found while capturing the 0.16.0 screenshots: the Connection-route dialog stayed visible over every tab and swallowed clicks (its `display: flex` overrode the browser's `dialog:not([open])` hiding), transfer progress bars rendered empty because the CSP blocks inline `style` attributes (the width is now set through the CSSOM), and the route chip on the Drive dashboard never got its "in use" highlight. The Options preview-cache line also no longer throws when a state snapshot has no `previas` count.
- Added rendered 0.16.0 interface screenshots with captions in `docs/ui/`.

## 0.15.0 beta

- Added measured app/system CPU and memory trends, per-account bandwidth history, WebDAV request latency/access-pattern counters, Telegram request/cache telemetry, and adaptive per-account read/prefetch/upload concurrency with configurable resource profiles. High measured system CPU or memory pressure reduces optional work and pauses thumbnail preloading; active foreground I/O is preserved. Global cross-account bandwidth/download caps and Windows handle/worker CPU attribution are not implemented.
- Added a Low RAM & CPU profile with a 4 MB per-account RAM chunk-cache limit, bounded 64-entry message metadata cache, no optional prefetch/background reads or thumbnail preloading, at most two new parallel reads, and one new upload at a time; this is not a hard limit on Electron or Windows baseline resource use.
- Added account-local durable tracking for streamed uploads, explicit interrupted-upload review state without automatic replay, capped jittered saved-session reconnect delays, bounded categorized/redacted in-memory logs, and diagnostics for observed service health. Journal persistence failures stop uploads before Telegram transfer; Windows/WinFsp accessibility is still not probed. General RPC scheduling, automatic drive reconnect, index repair, and broad crash-consistent sync journaling remain out of scope/unimplemented.
- Improved WebDAV file metadata with expanded media/document MIME types, stable ETag/Last-Modified handling, conditional GETs and If-Range fallback; added request-level media range/cache-byte/latency diagnostics and deferred Telegram orphan deletion until active reads close. Added Linux HTTP fixtures and an explicit Windows application compatibility matrix; real Windows app tests remain unrun.
- Improved multipart catalog grouping and reporting for split ZIPs, duplicate/conflicting sequence names, and invalid indexed Telegram part references; added safe 7-Zip metadata preflight, encrypted-member rejection, conditional free-space checks, and measured extracted-output byte telemetry. These catalog checks do not substitute for actual Windows/Telegram acceptance testing.
- Added pause/resume controls for archive operations and isolated extraction output in a unique subfolder so cancellation can remove partial files safely.
- Added an optional remote archive integrity test, per-job mounted-drive read totals, and clearer missing-volume/read-error details without staging the compressed archive.
- Made remote range scheduling lazy and foreground-prioritized, with bounded background prefetch, adaptive range pipelining, transient retry backoff, and real read/cache/FloodWait counters.
- Hardened the preview disk cache with deduplicated atomic writes, SHA-256 verification, active-read pinning, expected-length/stale-entry checks, and cache metrics.
- Added a live performance diagnostics view and repeatable in-process read/cache benchmark; the benchmark explicitly does not represent real Telegram or Windows throughput.
- Tightened WebDAV single-range validation and surfaced bounded partial-upload cleanup failures rather than silently hiding them.

## 0.14.0 beta

- Added an Archive Center that detects and groups common multipart RAR, split 7-Zip, and split ZIP names without duplicating indexed Telegram files.
- Added optional 7-Zip/WinRAR extraction jobs that preflight member paths, avoid overwriting destination files, read archives through the mounted drive and write to a user-selected local folder, with progress, cancellation, and surfaced tool errors.
- Added visible missing-volume sequence warnings, plus bounded per-account RAM range caching, exact-offset request sharing, and client-disconnect cancellation of future/retry range reads.
- Kept newly synced subtitle sidecars beside videos and added their WebDAV content types.
- Added persisted Glass intensity options, including a blur-free performance setting and opaque fallback surfaces for unsupported blur.
- Improved Drive dashboard grouping, responsive account/navigation controls, search feedback, keyboard focus visibility, and screen-reader status announcements.

## 0.13.5 beta

- Updated Windows copyright metadata and generated release notes to SHASHIKA-M · Based on KINETIX-LAB.

## 0.13.4 beta

- Replaced the app and Windows executable icon with the new premium Tele2Drive drive/upload mark.

## 0.13.3 beta

- Updated the app footer and README maintainer branding to SHASHIKA-M · Based on KINETIX-LAB.
- Kept copyright and original-source license notices intact.

## 0.13.2 beta

- Refreshed the Drive screen with a premium midnight dashboard, responsive layout, updated storage cards, and integrated drive metrics.
- Collapsed both Largest files and Recently added or changed to one row initially, with independent See more/Show less controls.

## 0.13.1 beta

- Updated Windows application author/publisher metadata to SHASHIKA-M.
- Kept the original-program attribution required by the project's license.

## 0.13.0 beta

- Added SHA-256 checksums for newly uploaded files and an integrity verification report for available stored content.
- Added local index export/import with merge-based recovery; imported backups do not overwrite the current index.
- Added a two-upload queue with visible queued state and queued-upload cancellation.
- Preserved both sides of concurrent multi-PC edits as deterministic sync-conflict copies.
- Added diagnostics export that excludes credentials, session tokens, file paths, and logs.
- Added one-click access to the matching public installer/portable download when a newer GitHub release is available, with fallback release lookup on API 404.
- Simplified Storage overview: show the latest changed file first, with an expandable recent-files list.

### Notes

- Integrity checks read full files and consume bandwidth. Files imported before checksums were added are reported as unverifiable; damaged files need a good local copy to re-upload.
- Local index backups contain private filenames and Telegram references; store them securely.
- The update check offers a download but does not install it automatically.

## 0.12.0 beta

- Added combined upload-speed limits plus pause, resume, and cancel controls for active uploads.
- Added optional desktop notifications for completed and failed uploads.
- Added drive-index search, local favorites, and one-click file opening.
- Added a Recycle Bin with configurable retention, restore, and permanent deletion; linked private-folder channels remain protected.
- Added sync import filters by category and maximum file size.
- Added largest/recent-file storage overview and automatic preview-cache cleanup by age.
- Added light theme and basic Sinhala translations alongside English.
- Added regression tests for transfer controls, filters, favorites, cache cleanup, and Recycle Bin behavior.

### Notes

- The Sinhala option translates navigation and common feature labels; some longer existing help text remains in English.
- Telegram retries individual upload parts on transient errors. A failed whole-file copy is not stored as a persistent retry job.
