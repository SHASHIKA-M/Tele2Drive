# Tele2Drive Ultimate — audit, feature comparison and module plan

Upgrade of **SHASHIKA-M/Tele2Drive** (Electron 45, CommonJS, Windows virtual drive) towards the
feature maturity of **senapati484/teledrive** (Tauri v2 + React + GramJS, GPL-3.0-or-later).

Tele2Drive stays Tele2Drive: same app, same identity, same T:\ virtual drive, same Telegram
channels and index format, same WebDAV server, same rclone/WinFsp mounting, same accounts and
settings. Nothing in this plan replaces the application or migrates its storage.

**License boundary.** The reference repository is GPL-3.0-or-later; Tele2Drive uses its own
license. No GPL source is copied, translated or mechanically derived. Reference modules are read
only to learn *what* a capability does and *which pitfalls* matter; every implementation below is
written against Tele2Drive's own store, transfer and index layers. See §6.

---

## 1. Current architecture (audited)

| Layer | Module | What it owns today |
| --- | --- | --- |
| Main process | `main.js` (69 IPC handlers) | window/tray/lifecycle, config with DPAPI-encrypted secrets, single-instance lock, IPC surface |
| Engine | `src/engine.js` | state snapshot for the UI, sign-in/mount orchestration, integrity check, diagnostics export, settings |
| Telegram transport | `src/telegram.js` | GramJS client, 512 KB upload parts with 3 parallel senders + FloodWait retry, range reads, RAM range cache, per-folder channels, index backup messages |
| Virtual drive | `src/webdav.js` + `src/mount.js` | WebDAV server that rclone/WinFsp expose as T:, PUT/GET/range/PROPFIND, upload queue, rate limits |
| Index | `src/index-store.js` | folder/file tree → Telegram message references, JSON persistence + channel backup, tombstones, recycle bin |
| Search | `src/busca.js` | ranked fuzzy search, inline filters, Drive-tab filters |
| Crypto | `src/cifra.js` | AES-256-CTR data stream, AES-256-GCM key wrapping (scrypt), DPAPI key at rest |
| Cache | `src/previas.js`, `src/miniaturas.js` | 1 MB head/tail preview cache, Windows thumbcache priming |
| Archives | `src/archives.js` | multipart catalog, 7-Zip/WinRAR extraction jobs, member listing/preflight |
| Sync | `src/sync.js` | import from chats, 3-way index merge, category mapping, conflict list |
| Privacy | `src/app-lock.js`, `src/proxy.js` | PIN lock + idle/lock-screen trigger, MTProto/SOCKS5 connection route |
| Telemetry | `src/performance-monitor.js`, `src/operation-journal.js` | CPU/RAM/network history, adaptive concurrency, upload journal |
| Support | `src/pastas.js`, `src/recycle-bin.js`, `src/recovery-policy.js`, `src/atualizacao.js` | per-folder channels, trash, recovery policy, update check |
| UI | `renderer/index.html`, `app.js`, `style.css`, `polish.css` | single-window UI, English + Sinhala strings, dark/light theme |

Constraints that shape every implementation below:

* **CSP** `default-src 'self'; style-src 'self'` — no inline `style` attributes, no remote assets.
* **No new runtime dependency** unless it is Electron/Node built-ins; the app ships to Windows users
  who install nothing else.
* **Index compatibility** — new metadata must live in new keys of `meta`/nodes and must not change
  the meaning of existing ones; old clients must keep reading an index written by the new one.
* **Windows-only** for mounting, thumbnails and process control; every new module must degrade to a
  clear message instead of crashing on other platforms (tests run on Linux).

## 2. Feature comparison — the 27 requested capabilities

Legend: **✔ done** (already in Tele2Drive) · **◐ partial** · **✗ missing** (this plan) ·
`P1…P8` = phase that delivers it.

| # | Capability | Tele2Drive today | Reference approach (studied) | Decision / phase |
| --- | --- | --- | --- | --- |
| 1 | Modern cloud-drive file manager | ◐ search + Windows Explorer only, no in-app browser | React tree/list views, breadcrumbs, multi-select, drag-drop | **P3** in-app browser (breadcrumb + list + actions) on top of `index-store`, no new stack |
| 2 | Folder/file organisation | ◐ create/move/rename/delete, per-folder channels, favourites | folder operations service, bulk rename | **P3** rename/move/copy batch helpers + favourites already present |
| 3 | SHA-256 deduplication | ◐ SHA-256 stored per node (integrity check) but never used to dedupe | `dedupeCheck.ts` hashes local file, reuses existing document handle | **P3** `src/dedupe.js`: hash-first spool (opt-in) + post-upload re-point, no re-upload on hit |
| 4 | File version history | ✗ overwriting a file drops the old messages | — | **P3** `src/versoes.js`: keep N previous parts per path, restore/delete, index-only metadata |
| 5 | AES-256-GCM authenticated encryption | ◐ CTR data stream (unauthenticated) + GCM key wrap | `secure/e2ee.ts` | **P2** encrypt-then-MAC: HKDF subkey + HMAC-SHA256 over ciphertext, tag in index, verified by integrity check; GCM per chunk rejected (changes on-wire layout, breaks range reads) |
| 6 | Secure key management | ◐ scrypt+GCM wrap, DPAPI at rest, password change re-wraps | stronghold/keyring | **P2** explicit key fingerprint in UI + recovery kit export (wrapped key file), no plaintext key ever on disk |
| 7 | Fast local metadata cache | ◐ JSON index, rebuilt on change | `localIndexCache.ts` | **P8** lazy node map + rev-based dirty writes (measured, not speculative) |
| 8 | Offline browsing / cache management | ◐ 1 MB preview cache with size/age limits | `offlineStorage.ts` | **P4** offline listing of the index when Telegram is unreachable + explicit "free cached previews" action (exists) surfaced in UI |
| 9 | Chunked upload + pipelined download | ✔ 512 KB parts, 3 senders, range reads | `pipelinedDownload.ts` | keep; **P8** tune with measurements |
| 10 | Resumable transfer checkpoints | ◐ journal records, never resumes | `uploadCheckpoints.ts` | **P4** resumable PUT: spool + checkpoint file, resume after restart, explicit user confirmation |
| 11 | Adaptive concurrency + FloodWait | ✔ resource profiles, FloodWait backoff | `rateLimit.ts` | keep |
| 12 | Automatic backup + folder monitoring | ✗ | `backup/walker`, `scheduler`, `watch` | **P4** `src/backup.js` (snapshot diff → upload) + `src/vigia.js` (fs.watch, debounce), schedule in Options |
| 13 | Multi-device sync | ◐ 3-way index merge on demand | `sync/remoteSync.ts` delta by channel revision | **P4** revision-aware delta pull + auto-merge timer |
| 14 | Conflict detection/recovery | ◐ conflicts listed, resolution manual | — | **P4** keep-newest/keep-mine/keep-theirs actions on the conflict list |
| 15 | PDF preview | ✗ | rich preview extractors | **P5 done** embedded PDF viewer over the signed loopback URL |
| 16 | Office document preview | ✗ | — | **P5** honest fallback: metadata + "open in Word/Excel/PowerPoint"; no remote converters |
| 17 | Spreadsheet/presentation viewers | ✗ | — | **P5** embedded viewer for local files only when the OS association exists; otherwise P16 behaviour |
| 18 | Image + video thumbnails | ◐ Windows thumbcache priming, no in-app grid | `files/thumbnails.ts` | **P5 partial** full-size image preview from disk cache; the in-app *grid* still uses the Windows thumbnail pipeline |
| 19 | Audio/video preview | ✗ | — | **P5 done** `<video>/<audio>` over the signed loopback range endpoint (seeking works) |
| 20 | Archive browsing (ZIP/RAR/7z) | ◐ catalog + member listing for extraction | `zipDownloader`, `channelFileParser` | **P5 done** Archive Center > Browse (members, sizes, encrypted/missing-volume flags); single-member extraction still goes through a full extract job |
| 21 | Source code + Markdown preview | ✗ | `editableTypes`, `langDetect`, `sanitizeHtml` | **P5 done** own highlighter + Markdown subset renderer, everything escaped before markup is added |
| 22 | Biometric/app lock | ◐ PIN lock, idle + lock-screen trigger | `appLock.ts` passcode **or** Windows Hello | **P6 done** Windows Hello through WinRT `UserConsentVerifier` (PowerShell EncodedCommand), PIN stays the fallback and is required to switch it on |
| 23 | Storage analytics | ✔ storage overview, largest/recent, per-account history | `recalculateStorage.ts` | keep; **P8** add duplicate-waste + version-waste counters |
| 24 | Dark/light themes | ✔ | — | keep |
| 25 | Multi-language incl. Sinhala | ✔ English + Sinhala | 11 locales | keep; every new string goes through the same map |
| 26 | Update improvements | ◐ GitHub release check, manual download | `updateChecker`, `whatsNewLogic` | **P8** "what's new" from release notes + skip-version persistence |
| 27 | Advanced diagnostics | ✔ diagnostics export, perf view, journal | — | keep; **P8** add dedupe/versions/backup counters |

## 3. Module-by-module implementation plan

New modules (each with its own test file, CommonJS, no new dependencies):

| Module | Responsibility | Touch points |
| --- | --- | --- |
| `src/cifra.js` (extend) | `chaveMac`, `criarMac`, `verificarMac`, `kitRecuperacao` | `telegram.js` upload/read, `engine.js` integrity check |
| `src/dedupe.js` | content index over `sha256`, hit = re-point parts, waste counters | `webdav.js` PUT, `index-store.js` lookups |
| `src/versoes.js` | per-path version stack, retention, restore | `webdav.js` PUT/DELETE, `pastas.js` move/delete |
| `src/backup.js` | folder snapshots, manifest diff, scheduled run, restore | `engine.js`, `main.js` scheduler |
| `src/vigia.js` | folder watcher with debounce + ignore rules | `backup.js` |
| `src/sync-remoto.js` | revision delta pull, auto-merge, conflict resolution | `sync.js`, `engine.js` |
| `src/previas-conteudo.js` | thumbnail bytes + text extraction (md/source) | `previas.js`, `webdav.js` |
| `src/android-api.js` | documented capability contract for a future Android client | docs only + `docs/ANDROID-API.md` |

IPC additions follow the existing `preload.js` allowlist pattern (one wrapper method per channel),
and every new channel is added to `build/check-wiring.js` so a rename cannot silently break the UI.

## 4. Phases and acceptance criteria

| Phase | Content | Acceptance |
| --- | --- | --- |
| P1 | Audit + this report + wiring guard rails | report committed, `npm test` green |
| P2 | Authenticated encryption + key kit | tamper detection test, old CTR files still readable, integrity check verifies tags |
| P3 | Dedupe, versions, in-app file manager | dedupe saves storage on second copy, version restore round-trip, browser drives index |
| P4 | Backup, watcher, resumable uploads, remote sync delta | scheduled backup creates/updates files, resume after interrupted PUT, delta pull merges |
| P5 | Previews (image/PDF/AV/markdown/source) + archive browsing | preview overlay renders each type or states the honest fallback |
| P6 | Privacy: Hello unlock, secure settings | unlock via Hello when available, PIN fallback, no secret leaves the main process |
| P7 | Android contract | `docs/ANDROID-API.md` lists every operation, its inputs/outputs and security requirements |
| P8 | Perf, polish, tests, release prep | full suite + build check, changelog, release candidate notes |

Phase status is tracked in §7.

## 5. Compatibility guarantees

* Index files: new metadata only under `meta.dedupe`, `meta.versoes`, `meta.backup`, `meta.remoto`;
  node fields added (`mac`, `versoes`) are optional; readers treat their absence as "feature not
  used". Older Tele2Drive builds ignore unknown keys.
* Encryption: files uploaded before P2 keep working (no `mac` → reported as *not authenticated*).
  New uploads record `mac`; a MAC mismatch is a hard error, never silent corruption.
* WebDAV/rclone/WinFsp, drive letters, channels, trash, sync import and the UI contract are
  unchanged; the upgrade is additive.

## 6. License review

| Aspect | Position |
| --- | --- |
| Reference license | GPL-3.0-or-later (`senapati484/teledrive`) |
| Tele2Drive license | own license, no copyleft |
| What is taken | capability names, UX expectations, failure modes, algorithm choices (documented in each module header) |
| What is not taken | any Rust/TypeScript source, any GPL file, any structure copied line by line |
| Review record | this section; each new module states "implemented independently from a behavioural description" |

## 7. Status

| Phase | State |
| --- | --- |
| P1 | done — this document |
| P2 | done — encrypt-then-MAC per part, integrity check authenticates, key fingerprint + recovery kit, `test/test-cifra-autenticada.js` |
| P3 | done — `src/dedupe.js` (SHA-256 dedupe with no re-upload on hit), `src/versoes.js` (bounded version history, restore/delete), Options card, History dialog, `test/test-dedupe-versoes.js`, `test/test-dedupe-upload.js` |
| P4 | done — `src/backup.js` (manifest + plan + restore preview), `src/vigia.js` (coalesced watcher), `src/checkpoints.js` + `src/envio-local.js` (resumable, hash-first local uploads that dedupe before sending), `src/sync-remoto.js` (auto pull decision + conflict actions), Options/Sync UI, `test/test-backup-sync.js`, `test/test-envio-local.js` |
| P5 | done — `src/previas-conteudo.js` (classification, binary sniff, bounded range-read text, escaping highlighter + Markdown subset), `DriveServer.previewUrl/_previewValido` (HMAC of path + expiry, loopback, GET/HEAD only), preview dialog (image/video/audio/PDF/text/code/Markdown with honest fallback), Files list with breadcrumb, Archive Center **Browse** via `archives.listMembers()`, `test/test-previa-conteudo.js`, `test/test-previa-url.js` |
| P6 | done — `src/hello.js` (availability + verification through WinRT, cached probe, escaped EncodedCommand), `lockUnlockHello`/`helloInfo`/`helloAtivar`, lock-screen button and Options toggle, `test/test-hello.js` |
| P7 | done — `docs/ANDROID-API.md` (index snapshot, part layout, dedupe, encryption envelope, conflicts, `meta` keys, required/optional/forbidden capabilities, non-goals), `src/contrato-android.js` (`descrever`/`validar`/`resumo`, validated against the writers), Recovery-tab card + export/check IPC, `test/test-contrato-android.js` |
| P9 | done (1.1.0) — opt-in LAN WebDAV listener (`rebind`, `0.0.0.0`, default port 8484), Basic + Bearer auth with constant-time compare, clipboard credentials, Options card, `test/test-webdav-lan.js` |
| P8 | done — bounded folder/archive rendering, preview-dialog polish (busy state, focus return, media release), `test/test-fase8-release.js` release gate, `docs/RELEASE-NOTES.md` + `docs/RELEASE-CHECKLIST.md`, production build verified |

### Verification at 1.0.0

| Check | Result |
| --- | --- |
| `npm test` | 40 suites, 0 failures (`test-icones`/`test-drive` self-skip off Windows) |
| `node build/check-wiring.js` | 45 checks, `missing in html : (none)` |
| Renderer smoke (jsdom + mocked preload) | Files list, preview pane, archive browse, Hello lock screen, Android contract card — no runtime errors |
| Static packaging check | every `require`, every `index.html` asset and the `build.files` globs agree |
| Release gate | `test/test-fase8-release.js` (13 checks) |
| Windows installer | **not built in this environment** — Electron download is blocked; build on Windows (`docs/RELEASE-CHECKLIST.md` §5) |

In-app file browser (item 1/2 of §2) was started in P3 (search/History surface plus Options) and completed in P5:
the Drive tab lists folders with a breadcrumb and opens files in the preview dialog, both fed by `listFolder()`.
