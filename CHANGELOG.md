# Changelog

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
