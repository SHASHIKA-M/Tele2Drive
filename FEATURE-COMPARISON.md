# Feature comparison: Tele2Drive ↔ TeleDrive (`senapati484/teledrive`)

Living document: what the reference project does, what Tele2Drive does, and what was deliberately
taken, matched or skipped. The rows marked **done (C8/C9/C12)** and the 0.17.0–1.0.0 phases in
[`docs/ULTIMATE-UPGRADE.md`](docs/ULTIMATE-UPGRADE.md) are implemented; the remaining `candidate (C…)`
rows are future work.

- Reference: <https://github.com/senapati484/teledrive> — Tauri v2 + React 19, in-app file browser, v0.1.7
- Ours: Tele2Drive — Electron + vanilla JS, **Windows drive letter** (WinFsp + rclone + local WebDAV), v1.0.0 (release candidate)

## 1. Why not everything maps 1:1

The reference is a self-contained file manager: every file operation happens inside its own window.
Tele2Drive is a **filesystem**: the user works in Windows Explorer, and the app supplies the drive,
the index, the transport and the settings. That changes the value of each idea:

| Reference does | Tele2Drive equivalent |
|---|---|
| In-app folder tree, drag & drop, move dialog, batch retry | Native Explorer operations, mapped to index-only changes (no re-upload) |
| In-app previews (PDF, Office, CSV, code, images, archives) | Explorer + the user's own applications, fed by range reads through WebDAV |
| Grid/list thumbnails inside the app | Windows thumbnail/icon pipeline, filled by the preview disk cache |
| IndexedDB local cache + pinned channel index | `dados/indice.json` + pinned channel index + three-way merge between PCs |
| Backup folders (local folder → channel) | **Missing** — this is the real gap (see C3) |
| Mobile/Android/iOS background transfers | Out of scope: this fork is Windows-only |

## 2. At-a-glance matrix

### Transport, accounts, sign-in

| Capability | TeleDrive (ref) | Tele2Drive (ours) | Verdict |
|---|---|---|---|
| QR + phone sign-in, 2FA | Yes | Yes | equal |
| Multi-account | Yes, switch in Settings | Yes, per-account channel/index/cache/letter + auto-mount | **ours stronger** |
| MTProto (MTProxy) proxy | Yes, incl. Fake-TLS `ee` in Rust | Yes (0.16.0), `ee` reduced to padded form → often refused | ours partial |
| SOCKS5 proxy | Yes | Yes (0.16.0) | equal |
| HTTP CONNECT proxy | Yes (Rust) | **No** — GramJS sockets cannot | gap (C4) |
| Route link import (`tg://proxy`, `t.me/socks`, …) | Yes | Yes (0.16.0) | equal |
| Route test before saving | Yes | Yes (0.16.0): TCP probe + real Telegram handshake | equal |
| Auto route discovery / fallback | Yes (`discover_telegram_route`) | No | gap (C5) |
| Session restore after reboot | Yes | Yes, capped jittered backoff, never clears saved login | equal |
| List/terminate other Telegram sessions | No | No | candidate (C16) |
| Proxy status in diagnostics | partial | Yes (`connectionRoute`) | ours |

### Storage, index, recovery

| Capability | TeleDrive (ref) | Tele2Drive (ours) | Verdict |
|---|---|---|---|
| Channel-scoped index, pinned, compressed | Yes (gzip, schema v3, IndexedDB cache) | Yes (JSON in channel + local file + 3-way merge) | equal |
| Index readiness gate before writes | Yes | No (writes go through the drive) | low value here |
| Single-writer coalescing index queue | Yes | Debounced local save + channel backup | equal enough |
| Tombstones / deletion journal | Yes | Yes (`meta.tombstones`, recycle bin) | equal |
| Orphan message cleanup | Yes, with recovery UI | Yes, automatic when nothing else uses a part | recovery UI = C11 |
| Index export/import + merge | Yes (recovery dialog) | Yes (export/import, merge instead of overwrite) | equal |
| Integrity of stored files | Verifies message references still exist (`recovery.ts`); hashes on upload | **SHA-256 content verify pass** re-reading from Telegram | different: ours checks bytes, theirs checks references |
| Duplicate detection / zero-upload cloning | Yes (≤2 GiB, message cloning) | No | candidate (C2) |
| Resumable upload checkpoints | Yes | No — journal marks interrupted uploads, no replay | candidate (C1) |
| Storage analytics (sizes, largest, recent) | Yes + recalculateStorage | Yes + largest/recent | equal |
| Duplicate finder / type breakdown | No | No | candidate (C10) |

### Files, transfers, previews

| Capability | TeleDrive (ref) | Tele2Drive (ours) | Verdict |
|---|---|---|---|
| Drive letter in Explorer / any Windows app | No | **Yes** (WinFsp, Direct or cache mode) | **ours stronger** |
| Streaming upload, no temp file | Yes (512 KiB chunks) | Yes (512 KiB parts, 6 parallel) | equal |
| Pipelined ranged download | Yes (3 workers) | Yes (4–8 workers, adaptive, exact-offset sharing) | **ours stronger** |
| Upload pause/resume/cancel, queue, rate limit | Queue, retries | Global pause, per-upload cancel, 2 active + queue, KB/s cap | ours |
| Download throttle / scheduled bandwidth window | No | Upload only | candidate (C17) |
| Automatic splitting > 2 GB | Yes | Yes (>1.9 GB parts) | equal |
| Optional E2E encryption | `TDE1` AES-256-GCM chunked, PBKDF2 | AES-256-CTR + scrypt/GCM-wrapped key, DPAPI, range-friendly | different trade-offs |
| HEIC / UTF-16 / Office / CSV / code preview | Yes (in-app) | CSV, logs, source and Markdown in-app (0.18.0); Office/HEIC still open in the installed app | still behind for Office/HEIC (a converter would be a new dependency; decided against) |
| In-app viewer over the local WebDAV URL | n/a | **Yes** — image/video/audio/PDF/text/code/Markdown over a signed, expiring loopback URL (10 min, GET/HEAD, path-bound) | done (C8) |
| Archive browse without extracting | Yes (ArchiveExplorer) | **Yes** — member list from the 7-Zip/WinRAR listing, nothing extracted (single-member extraction still needs a job) | done (C9) |
| Drag & drop upload into the app window | Yes | No (Explorer drag & drop only) | candidate (C15) |
| Move-to picker, batch ops | Yes | Native Explorer | skip |
| Folder = private channel (two-way) | No | **Yes** (each drive folder can be its own channel) | **ours stronger** |
| Import from Saved Messages / chats / channels | No | **Yes** with categories + filters | **ours stronger** |
| Multi-PC sync of index changes | Yes (read-only delta polling) | Yes (merge + conflict copies + change polling) | equal |
| Scheduled local folder → drive backup | Yes (journaled manifests, watch) | No | candidate (C3) |
| Recycle bin / restore | Trash + archive | Recycle bin with 7–365 day retention | equal |

### Security, UX, platform

| Capability | TeleDrive (ref) | Tele2Drive (ours) | Verdict |
|---|---|---|---|
| App lock | PIN **or** device biometrics (Windows Hello, Touch ID) | PIN (0.16.0) + Windows Hello as an extra path (0.19.0), scrypt, throttle, IPC redaction, drive unmount | equal (Touch ID would need a macOS build) |
| Idle auto-lock / lock on OS lock | Yes | Yes (0.16.0) | equal |
| Local secret storage | Tauri Stronghold vault | Windows DPAPI (or local AES-GCM fallback) | equal |
| Biometric unlock | Yes | **Yes** — Windows Hello (fingerprint/face/Windows PIN) as an extra path next to the app-lock PIN (0.19.0) | done (C12) |
| Keyboard shortcuts | Yes (hook) | No | candidate (C7) |
| Command palette | No | No | candidate (C7) |
| Ranked fuzzy search + filters | Yes | **Yes (0.16.0)**, inline filters too | equal |
| Favorites/starred | Yes | Yes | equal |
| "What's new" dialog | Yes | No (update banner only) | candidate (C14) |
| Update check | Yes (SourceForge assets) | Yes (GitHub release assets) | equal |
| Activity timeline | Stub (empty list) | Log + transfers, not a timeline | low value (C13) |
| Accessibility doc/targets | WCAG 2.2 AA pass, 44 px targets | Focus styles + aria-live, no formal pass | candidate (C19) |
| Languages | 11 (JSON bundles) | 2 (EN, partial SI, inline map) | candidate (C6) |
| Platforms | Win/macOS/Linux/Android/iOS | Windows only | out of scope |
| Resource profiles / adaptive concurrency | No | **Yes** (measured CPU/RAM pressure) | **ours stronger** |
| Diagnostics export | Yes | Yes, private-safe | equal |

## 3. Candidate backlog (pick from here)

Effort: **S** ≈ half a day, **M** ≈ 1–2 days, **L** ≈ 3–5 days of focused work on this tree.
Value is judged for *this* product (a Windows drive), not in the abstract.

| ID | Candidate | Why it is worth it here | Value | Effort | Risk / notes |
|---|---|---|---|---|---|
| **C1** | Upload resume checkpoints | A crash or reboot mid-copy currently means copying again | Medium | L | Only meaningful when bytes exist locally (cache-on-disk mode) or for part-level retry; direct streaming cannot rewind an Explorer copy |
| **C2** | SHA-256 duplicate detection / zero-upload cloning | Copying the same 1 GB file twice costs 1 GB of Telegram traffic today | **High** | M | Practical in cache mode (`hash → lookup index → clone part references`); needs a clear rule for favorites/conflicts |
| **C3** | Scheduled local-folder backup (folder → drive) | The reference's strongest idea we lack: "back up `D:\Photos` nightly" | **High** | L | Manifest + hash diff + journal, watch mode, per-folder schedule, "backup versions" list |
| **C4** | HTTP CONNECT proxy + Fake-TLS (`ee`) MTProxy | Many censored networks only give an HTTP proxy or an `ee` MTProxy link | Medium | M | Needs a custom GramJS `networkSocket` (HTTP) and a TLS-wrapped MTProxy socket; test with real proxies before shipping |
| **C5** | Route discovery / automatic fallback | Users do not know which route works; try direct, then saved, then probed candidates | Medium | M | Must never silently downgrade security; show what was chosen |
| **C6** | Locale bundles + more languages (finish Sinhala) | Whole UI in Sinhala is a differentiator locally; adding languages becomes cheap | Medium | M | Move `siText` map out of `app.js` into `renderer/locales/*.json` |
| **C7** | Keyboard shortcuts + command palette | Desktop app with none; `Ctrl+K` search, `Ctrl+L` lock, `Ctrl+M` mount, `Ctrl+O` open in Explorer | Medium | S | Keep focus-visible behaviour and screen-reader announcements |
| **C8** | In-app preview window over the local token URL | PDF/image/text/code/CSV visible without leaving the app; our server already streams ranges | Medium | M | Serve from `127.0.0.1` with the mount token, strict CSP, no remote content |
| **C9** | Archive browse + selective extract | "What is inside this 40 GB split RAR" without extracting everything | Medium | M | Parse `7z l` / `WinRAR lt` output; reuse the job queue and cleanup rules |
| **C10** | Duplicate finder + type/folder size breakdown | Real wins for people near Telegram limits; complements storage overview | Medium | M | Uses existing SHA-256 where present; legacy files need size+name heuristics |
| **C11** | Index health & recovery panel | Trust: pending index, tombstones, orphan review, retry timers, "rebuild from channel" | **High** | L | Actions must be reversible; never silently discard local changes |
| **C12** | Windows Hello unlock for app lock | The PIN is the weak part of the new lock; Hello is what people expect | Medium | M | No Electron API; needs a native helper or Credential UI interop — proof-of-concept first |
| **C13** | Persisted activity timeline | "What changed yesterday?" (the reference's version is a stub) | Low | S | Our log events already exist; add persistence + a readable view |
| **C14** | "What's new" dialog after an update | Fewer "nothing changed" reports; shows proxy/lock/search work | Low | S | Read release notes, show once per version |
| **C15** | Drag & drop into the app window | Faster than navigating Explorer to the drive | Medium | M | Copy into the mounted drive (or cache mode); progress + cancel |
| **C16** | Telegram session management | See and terminate other active sessions from Options | Medium | S | `account.getAuthorizations` / `resetAuthorization`; confirm before terminating |
| **C17** | Download throttle / bandwidth schedule | Data-capped users (mobile tethering) reading big videos | Medium | M | Toll on the read path; must not stall active streams badly |
| **C18** | FloodWait / queue countdown in the UI | Explains "why is it slow right now" | Low | S | We already count flood waits; surface the timer |
| **C19** | Accessibility pass + `ACCESSIBILITY.md` | Keyboard-only and screen-reader users; cheap credibility | Medium | S | Focus order in the new dialog/lock screen, contrast, 44 px targets |
| **C20** | Offline pinning (keep chosen files on disk) | Open a video with no connection | Medium | L | New cache policy + eviction rules + UI; interacts with preview cache |

## 4. Deliberately not ported

| Reference feature | Reason |
|---|---|
| In-app file browser, folder tree, move-to dialog, batch retry | Duplicates Windows Explorer; our value is being *in* Explorer |
| Grid thumbnails, PDF/Office/CSV/code viewers **inside a browser UI** | The user's own PDF/Office/code apps already open these from the drive (C8 covers the "quick peek" case cheaply) |
| 5-platform builds, mobile background transfers, wake locks | Windows-only product decision; large surface for little gain here |
| Tauri Stronghold vault | DPAPI + optional file encryption already cover local secrets |
| Star/rating prompt, Pro gating, telemetry events | Not wanted in this fork |
| Trash vs "archive" as two concepts | Our recycle bin with retention is simpler and already tested |

## 5. License boundary (read before reusing code)

- The reference is **GPL-3.0-or-later**. This fork ships its own **free-use license** (`LICENSE`, authoritative `LICENCA.txt`) which forbids selling and redistributing modified versions as the original.
- Copying GPL source into this tree would put the whole fork under GPL-3.0. Keep every port at the level of **behaviour, file formats and published algorithms**, and write the implementation here.
- 0.16.0 followed that rule: MTProxy secret formats and proxy link shapes are public Telegram conventions; the trigram/Dice similarity is a standard algorithm; the code in `src/proxy.js`, `src/app-lock.js` and `src/busca.js` was written for this tree (different scoring weights, storage format, IPC and UI).

## 6. Suggested batches

| Batch | Contents | Why together |
|---|---|---|
| **A — Quick wins (≈1–2 days)** | C7 shortcuts/palette, C14 what's new, C16 session management, C18 flood-wait countdown, C19 accessibility pass | Small, independent, immediate polish on what 0.16.0 added |
| **B — Transfer reliability** | C2 dedupe, C1 resume checkpoints, C17 throttle, C10 duplicate finder | All touch the upload/read path; do them in one pass and benchmark together |
| **C — Data safety & backups** | C3 folder backup, C11 index health, C13 timeline | "Never lose data" story, heaviest but highest trust payoff |
| **D — Reachability** | C4 HTTP/Fake-TLS proxy, C5 route discovery, C6 locales | For blocked networks + non-English users |
| **E — Inside the app** | C8 preview window, C9 archive browse, C15 drag & drop, C12 Hello unlock | Makes the app useful without Explorer |

## 7. Selection checklist

Tick what should be built (IDs are enough):

- [ ] C1 upload resume checkpoints
- [ ] C2 SHA-256 dedupe / zero-upload cloning
- [ ] C3 scheduled local-folder backup
- [ ] C4 HTTP CONNECT + Fake-TLS MTProxy
- [ ] C5 route discovery / fallback
- [ ] C6 locale bundles + more languages
- [ ] C7 keyboard shortcuts + command palette
- [x] C8 in-app preview window (0.18.0)
- [ ] C9 archive browse + selective extract
- [ ] C10 duplicate finder + size breakdown
- [ ] C11 index health & recovery panel
- [x] C12 Windows Hello unlock (0.19.0)
- [ ] C13 persisted activity timeline
- [ ] C14 "what's new" dialog
- [ ] C15 drag & drop into the app window
- [ ] C16 Telegram session management
- [ ] C17 download throttle / bandwidth schedule
- [ ] C18 FloodWait countdown in the UI
- [ ] C19 accessibility pass + doc
- [ ] C20 offline pinning

## 8. Method

- Reference: full `src/lib`, `src/hooks`, `src/components`, `src-tauri/src`, `locales/` and `README`/`PRODUCT.md` inventory; each claim above is backed by a file (e.g. `src/lib/upload/dedupeCheck.ts`, `src/lib/upload/uploadCheckpoints.ts`, `src/lib/backup/*`, `src/lib/telegram/proxy.ts`, `src/lib/secure/appLock.ts`).
- Ours: `src/*`, `main.js`, `preload.js`, `renderer/*`, `test/*` and the 0.16.0 additions, cross-checked with `node build/check-wiring.js` and the offline suites.
- Two reference features are weaker than they look and are marked accordingly: the activity log (`useActivityLog.ts` returns an empty list) and the app lock (PIN hashing is PBKDF2-SHA256 with a canary value, not a device-bound secret).
