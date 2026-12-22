# Tele2Drive performance and reliability audit

**Scope:** source-level audit of the checked-out application plus the focused tests listed below. This report distinguishes code-verified behavior from Windows/Telegram behavior that could not be exercised in this environment. No claim of full Windows filesystem compatibility is made.

## 1. Current architecture (verified in source)

- Electron's main process owns an `Engine` per account profile (`main.js`, `src/engine.js`). Each engine constructs its own `TelegramStorage`, index, cache and transfer state; selecting another profile switches the active account rather than merging its Telegram session/cache (`main.js`, account profile management).
- `DriveServer` serves the index as authenticated local WebDAV on `127.0.0.1` (`src/webdav.js`). `Mounter` prefers rclone + WinFsp when both are installed and otherwise attempts Windows `net use` (`src/mount.js`). The native fallback is explicitly documented in code as limited to 50 MB per file; the rclone path is the full-mode path.
- rclone's current mount arguments include VFS read chunks starting at 16 MiB with a 256 MiB growth limit, 1 MiB buffer, two transfers, 10-second directory cache and 2-hour request timeout. VFS disk caching is off by default; the optional cache mode enables full VFS caching/write-back. Rclone temp files are directed into the configured cache directory (`src/mount.js`).
- This source audit did not establish that an actual WinFsp file handle count or a Windows application's seek pattern is observable to Tele2Drive. WebDAV GET requests are not equivalent to open file handles.

## 2. Remote read path and chunking

1. WebDAV GET/HEAD resolves an indexed path, advertises byte ranges and streams requested bytes. A single `Range: bytes=start-end` is mapped across multipart message boundaries; a client disconnect aborts the range reader (`src/webdav.js`). Multipart parts are traversed in sequence.
2. `TelegramStorage.readRange()` maps each requested offset to a 1 MiB boundary. Telegram `upload.GetFile` is requested with a 1 MiB limit. The implementation reads the first two chunks serially to avoid over-reading short shell probes, then grows the pipeline according to the remaining requested span up to four chunks; a per-account slot limiter caps remote chunk requests at eight and its queue at 64 (`src/telegram.js`).
3. Exact-part/exact-offset in-flight requests are shared. Each HTTP reader has its own abort signal; queued requests and retry waits are cancelled when the final waiter leaves. GramJS does not expose a cancellation signal through this `invokeWithSender` call, so an already-issued MTProto request may finish in the background and its result is discarded. Returned chunks are retained in a per-account 32 MiB LRU RAM cache.
4. Telegram message metadata is cached for 30 minutes. A `FILE_REFERENCE*` response refreshes the message before retry, and `FILE_MIGRATE*`/`newDc` moves the request to the indicated DC. FloodWait waits honor Telegram's stated delay and are abortable.
5. Folder-list prefetch batches message metadata and may fetch preview/header chunks for supported extensions. The background chunk worker count is three, but the new per-account scheduler allows at most two of those chunk reads to occupy remote slots at once. Batched `getMessages` metadata calls still bypass that chunk scheduler and are not priority-ordered.

### Verified changes in this upgrade

- Range chunk scheduling now generates offsets lazily, so memory used by the scheduler is proportional to active concurrency rather than the number of chunks in the requested range.
- Foreground reads receive priority in the per-account queue. Background prefetch is capped at two active slots, preserving capacity for user-initiated reads; queued foreground work can promote a not-yet-started deduplicated request.
- Transient transport/server failures now use bounded exponential backoff with jitter. Known permanent Telegram read errors are not blindly retried. FloodWait, expired-reference refresh, DC migration, cancellation and the permanent-error no-retry path have focused tests.
- Telegram read metrics report actual successful GetFile response bytes, active/queued reads, RAM-cache lookups/hit ratio, errors and active FloodWait status. WebDAV additionally records actual remote bytes delivered to its read requests and bounded per-path read counters.

## 3. Cache audit

- RAM: 32 MiB per account, exact-offset LRU; exact in-flight reads are deduplicated. Active consumers retain their returned `Buffer` even if its map entry is evicted.
- Disk preview cache (`src/previas.js`): configurable size (default 1 GiB, option-controlled), optional age cleanup; existing selection targets file starts, ends, and discovered PE icon regions. It is not a general full-file cache.
- Optional rclone VFS cache is a separate disk cache for mounted-drive behavior and can store complete file data in full mode. It is off in the default direct mode.
- Existing risks found: same-key concurrent disk-cache writes shared a fixed `.tmp` name; cached entries had no content integrity check; expected chunk length was not checked. These are addressed with per-key write deduplication, unique atomic temp names, SHA-256 sidecars, expected-length validation, stale/corrupt cache removal, and lazy checksum migration for old cache entries. Existing preview cache files without sidecars remain readable and gain a checksum on their first valid read.
- Cache cleanup pins entries with active disk reads. Explicit cache clearing waits for active reads/writes. Cache byte limits and age behavior remain configurable through existing options; no new setting or dependency was added.

## 4. WebDAV / Windows compatibility observations

- WebDAV implements the application's existing directory and file operations (including PROPFIND, MKCOL, PUT, MOVE, DELETE and byte-range GET) in `src/webdav.js`; existing `test/test-drive.js` covers several operations. The range parser previously accepted a partial match of a multi-range header and could silently serve only the first segment. It now accepts only a single valid byte range and returns 416 for unsupported multi-range syntax rather than misparsing it.
- Focused tests now verify arbitrary byte ranges crossing multipart volumes, suffix ranges, concurrent GETs, transfer counters and disconnect cancellation.
- Actual Explorer, WinRAR/7-Zip, WinFsp, native WebDAV mode, mount/unmount under load, rename/delete concurrency and large-file copying were **not** run on Windows here. The Linux test environment cannot establish those results.
- Existing rclone settings can read ahead beyond the bytes ultimately used by an application. The VFS starts at 16 MiB and can grow to 256 MiB; this is an upstream VFS setting, not an exact Tele2Drive network-byte guarantee. No unsupported claim that every application causes only byte-for-byte demand fetching is made.

## 5. Queueing, multiple accounts, uploads and IPC

- Read slots and upload queues live inside each `TelegramStorage`/`DriveServer`, so concurrency limits are per account. Each account has an independent profile and cache. There is no global cross-account scheduler/fairness mechanism; isolated per-account limits are verified in source, but fairness under several accounts active simultaneously has not been benchmarked.
- WebDAV uploads are streamed into Telegram parts. The index is updated only after the request has completed and the uploaded byte count has been checked; on failure, the in-progress upload is cancelled and already-created messages are deleted before the PUT fails where possible; cleanup failures are logged and counted. Existing uploads are limited to two active jobs with a bounded UI-managed queue, pause/resume/cancel, SHA-256 calculation and an optional shared upload rate limiter (`src/webdav.js`, `src/telegram.js`).
- Same-path simultaneous PUTs are not guarded by a dedicated idempotency key; index/orphan handling reduces damage but does not prove that duplicate user writes are coalesced. That is a remaining concurrency risk.
- `Engine.resume()` reconnects with the saved session and backs off from 5 seconds up to a repeated 30-second delay; a Telegram-revoked session is cleared and requires login again (`src/engine.js`). The read adapter adds a separate bounded retry policy for transient chunk failures. Existing main-process IPC wrappers and preload exposure remain the app's boundary. Account sessions/API keys stay in their existing account profile/config mechanisms. New performance diagnostics do not include credentials; diagnostics export redacts per-file paths.

## 6. Performance/reliability bottlenecks and status

| Finding | Evidence / effect | Status |
|---|---|---|
| Fixed 1 MiB Telegram chunk and 8-request per-account limit | `src/telegram.js`; may trade request overhead against parallelism, but no live Telegram benchmark is available | Preserved; scheduler is foreground-prioritized and bounded |
| rclone VFS asks for 16 MiB initial ranges and may grow to 256 MiB | `src/mount.js`; can read more than a small application probe | Documented; no mount tuning without Windows workload measurements |
| Eager range-offset array | Previously proportional memory cost for very large byte ranges | Fixed with lazy scheduling; tested at `Number.MAX_SAFE_INTEGER` range size using a bounded iterator consumer |
| Background prefetch competed with active reads | Prefetch used the same read slots | Fixed for file-chunk reads through reserved background capacity and priority queue. Batched `getMessages` metadata prefetch is not yet scheduled through this queue |
| Cache disk write collisions / undetected same-length corruption | Fixed `.tmp` path and no digest metadata | Fixed with write dedupe, unique temps, checksums and tests; no protection against a source message being replaced with different bytes of identical size when the index contains no source revision/hash |
| Cache statistics absent from the user-facing profiler | Existing state exposed basic RAM-cache counts only | Added live read/upload rates, remote bytes, cache hit/miss counters, queued/active requests, errors, FloodWait and top per-path reads in the diagnostics view |
| WinFsp handle lifecycle and app-specific seek behavior | Not exposed by the WebDAV API and not exercised on this host | Not claimed; UI explicitly distinguishes active WebDAV requests from WinFsp handles |
| Duplicate simultaneous uploads of the same destination path | No explicit upload idempotency/serialization key found | Remains for follow-up; avoid changing write semantics without targeted Windows tests |

## 7. Automated tests and benchmark conditions

Focused tests added/updated cover remote-range cache hits/misses, simultaneous exact-offset dedupe, cancellation, lazy large-range scheduling, background-vs-foreground scheduling, FloodWait, transient/permanent error policy, file-reference refresh, DC migration, cache digest verification/legacy compatibility, WebDAV cross-volume ranges and read metrics. Archive integrity-test and pause/cancel behavior remain covered by the existing archive-focused tests.

`npm run bench:read` is deliberately an **in-process scheduler/cache fixture**: 1 MiB chunks, mocked 2 ms GetFile latency, Node v22.22.3. It measures the actual range/cache/scheduling code but does not measure internet, Telegram, rclone, Windows or WinFsp performance. A representative run during this task produced:

- Cold sequential, 16 MiB: 25.04 ms, 16 mocked remote requests.
- Warm sequential, 16 MiB: 0.28 ms, zero additional mocked remote requests (about 89x faster in this fixture only).
- Cold random, eight 128-byte reads at previously uncached offsets: 23.52 ms, eight requests.
- Warm random replay: 0.17 ms, zero additional requests (about 138x faster in this fixture only).
- Eight concurrent consumers across four identical offsets: 6.13 ms, four remote requests (exact-offset deduplication).
- RAM cache after this workload: 28 MiB of 32 MiB limit; process RSS increased by 38,031,360 bytes (about 36.3 MiB), with 39,898,525 bytes reported external after GC.

These are fixture-specific measurements, not a real-world speedup claim. No cold/warm Telegram network, Windows memory, WinFsp, Explorer or archive-extractor benchmark was possible here.

## 8. Remaining validation limits

- The Linux host lacks WinFsp/Windows registry paths and an installed 7-Zip/WinRAR extractor. Existing full-suite execution reaches Windows-specific tests that cannot complete here.
- Electron's binary could not be downloaded in this sandbox, so Electron UI tests and the Windows packaging build were not run.
- Telegram credentials/account/network are not available for live API tests; retry/recovery behavior is tested with controlled unit fixtures.
- Windows Explorer, file copying/seeking, remount recovery and multiple real applications remain required before declaring final Windows compatibility.
