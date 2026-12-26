# Tele2Drive architecture notes

## Remote reads and archive extraction

1. Telegram message/file references remain the source of truth in `src/index-store.js`; an archive volume is not copied into a synthetic archive object.
2. `src/archives.js` derives display groups by directory and recognized split naming convention. Catalog generation is read-only and never changes indexed nodes. It checks sequence gaps, duplicate/conflicting names, and each volume's indexed Telegram part references/aggregate size; this is index validation, not proof Telegram still serves each message.
3. The Archive Center resolves the selected indexed path through `Engine.driveFilePath()` and asks Electron's main process to display a native local-folder picker.
4. `Engine.extractArchive()` rechecks that the selected path still belongs to a detected archive group, requires a mounted drive, validates the destination folder, rejects the mounted drive as the output destination on Windows, and resolves the extractor from known executable locations/PATH.
5. `ExtractionJobs` first requests a file listing and rejects absolute/traversal/alternate-stream/reserved-device member paths; 7-Zip symbolic/hard links are rejected. Listing output is capped at 16 MiB. Only after validation does it retain 7-Zip unpacked-size/encryption metadata where available, reject encrypted entries, check free space where the runtime exposes filesystem stats, create a unique job-owned output subfolder, and spawn the extractor without a shell. Output bytes are measured from the completed output tree. 7-Zip uses `x -y -aos -o<job-output>`; WinRAR uses `x -y -o- -ibck`. This isolates partial output from existing destination files and allows safe recursive cleanup. Split volumes must remain next to one another in the mounted source tree. Extractor reads traverse rclone/WinFsp → local authenticated WebDAV → `TelegramStorage.readRange()` → GramJS `upload.GetFile` offsets. The compressed archive is not pre-downloaded to a staging file by this feature.
6. A separate optional integrity-test job uses 7-Zip `t` or WinRAR `t` against the mounted archive and writes no extracted output; it reads the archive contents remotely and can consume close to the archive's compressed size in network data. Job progress/status is process-derived. Per-job remote-read totals count Telegram bytes fetched for archive-tool requests; repeated reads served from the RAM cache are excluded. When concurrent readers share one in-flight remote chunk, its bytes are attributed to the request that started the fetch, so another job joining that request may undercount. Nonzero extractor exit status is reported with missing-volume/CRC hints when available. Pause/resume suspends or resumes the extractor process (Windows uses PowerShell P/Invoke to `NtSuspendProcess`/`NtResumeProcess`); cancellation terminates it and removes its job-owned output subfolder.

## Existing read/cache behavior and boundaries

Telegram storage reads inclusive byte ranges using 1 MiB chunk requests. Each range reads the first two chunks serially to avoid over-reading short shell probes, then adapts its pipeline to the remaining requested span (up to four chunks); a per-account scheduler caps active Telegram chunk reads at eight, caps background preview work at two, and prioritizes queued foreground reads. Exact-offset in-flight requests are shared; disconnecting consumers cancel queued work/retry waits once the final waiter leaves. GramJS does not expose an abort signal through this `invokeWithSender` call, so an already-issued MTProto request may finish in the background and its result is discarded. A per-account 32 MiB LRU holds recently read raw chunks in RAM. Telegram-side counters track actual GetFile bytes, cache lookups, errors, queue depth and active FloodWait time. File-reference refresh and DC migration are handled; transient network/server errors use bounded exponential backoff with jitter, while recognized permanent errors stop without retry. Persistent preview cache remains bounded and stores selected preview regions; entries use atomic unique temporary files, concurrent write deduplication, SHA-256 sidecars and expected-length checks. Older cache entries without a digest are read safely and gain one after a valid read. Full-file cache behavior is separately controlled by rclone mount configuration. WebDAV aborts the read signal when a client disconnects and stops scheduling new chunks/retry waits; GramJS's already-issued MTProto request is not passed an abort signal and may finish in the background before its result is discarded. These are shared read-path behaviors, not archive-specific cache tiers.

## Windows WebDAV compatibility and measured media requests

The Windows path is rclone WebDAV + WinFsp when installed, falling back to the Windows WebClient `net use` path; Tele2Drive does not implement a WinFsp filesystem or receive native handle/share-mode callbacks. The loopback server serves HTTP/WebDAV metadata and file operations. GET/HEAD support single byte ranges, ETag/Last-Modified revalidation (`If-None-Match`, `If-Modified-Since`), and `If-Range` fallback to a complete response when the validator is stale or weak. ETags use an indexed SHA-256 when present; files without a content checksum receive a weak ETag derived from indexed Telegram references and size. PROPFIND reports size, timestamps, extension-derived MIME type and ETag. Common video/audio, image, PDF, Office, text and archive MIME types are explicit; unknown extensions use `application/octet-stream`.

Remote Telegram message references for a file are pinned for the lifetime of each active WebDAV read request. Deleting or overwriting a file defers orphan-message deletion while a read is active and drains it after the final request closes. This does not model native Windows open handles or prove every client closes promptly. PUT remains streamed to Telegram and commits the index only after the request completes; existing content is replaced only at commit, with failed multipart upload cleanup attempted. `_fail` maps storage-full, busy, timeout and connection errors to HTTP 507, 423, 504 and 503 where they occur before response headers. Existing WebDAV LOCK is only a compatibility placeholder: tokens are neither persisted nor enforced; Office safe editing and share-mode semantics are not certified.

The dashboard's `media` statistics are derived from requests to recognized media extensions: active/total HTTP GET range requests, response bytes accepted by the WebDAV server, Telegram bytes fetched, exact requested bytes returned from RAM/disk chunk cache, cache hit/miss lookup counts, nonzero-offset requests, first-body-byte and nonzero-range-to-first-body-byte latencies, and read failures. These measurements are not media-player sessions, decoded playback, buffering events, user-visible seek completion or codec support. Rates use a rolling 10-second read-byte sample window. No progress or playback metrics are simulated. The existing preview cache keeps selected head/tail chunks for applicable formats; video metadata-at-end support depends on the container and player.

The archive program controls its own read-ahead and seek pattern. Nonzero process exit status reports extractor-detected CRC or volume errors, but Tele2Drive does not independently hash archive contents. No guarantee is made that every installed extractor will use small range reads for every format. The feature itself does not stage archive inputs, but the existing optional rclone full-cache mode may cache file content within its configured bounds. Output is written under a unique subfolder inside the selected local destination, so adequate destination space is required. Listing validation is defense in depth, not a sandbox; use trusted current extractors and only open archives you trust. WinRAR bare-name listings do not expose all link metadata, so link checks are strongest with 7-Zip.

## Phase 4 reliability additions and limits

Each Engine owns an account-local `operations-journal.json`, atomically replaced on state changes and capped at 500 records. Streamed WebDAV PUTs persist a Running entry before any Telegram upload begins; failure to persist rejects the request. After Telegram parts are uploaded and the index commit succeeds, the journal becomes Completed; failed/cancelled requests get terminal states. At startup, leftover Running entries become `RequiresUserAction` and are never replayed, because Telegram may already have accepted parts before a crash. The journal is local, contains a basename (not full drive path) and byte count, and its recent names/IDs are excluded from diagnostics export. This is not a transaction across Telegram and the local index; it does not journal sync/index mutations, perform remote reconciliation, or prove/repair the remote outcome. Users must verify interrupted transfers themselves.

Saved-session reconnect uses per-account capped exponential delay with jitter (approximately 4–6 seconds initially, capped around 24–36 seconds), and retries continue until the connection succeeds or the user stops reconnecting. Recognized API/session/account errors stop retrying without clearing the saved session; only the existing explicit `sessaoValida() === false` path clears a revoked session. Telegram FloodWait handling remains in the Telegram read path. Health diagnostics report observed connection state, local WebDAV listener state, rclone process state where applicable, index-file presence, retry timestamps/errors and journal counts. In-memory logs are capped at 300 events/2,000 characters per event and include timestamp, level and coarse category; obvious phone numbers, 32-character hex credentials and long token-like strings are redacted. This is pattern-based redaction, not a guarantee against every sensitive string. Full log content is excluded from diagnostic export. A reported mount letter/process does not establish Windows drive accessibility; OS/WinFsp health is explicitly not probed.

Phase 4 is partial: there is no general scheduler across every Telegram RPC, no global recovery coordinator, no automated drive reconnect, no persistent index repair/reconstruction, and no confirmed-only repair UI because the app does not offer such a repair. Existing per-account read and upload queues remain. No index/session/data is automatically rebuilt, deleted or overwritten by these additions.

## Phase 5 performance telemetry and resource policy

A process-wide sampler uses Node `process.cpuUsage()`/`process.memoryUsage()` and OS `os.cpus()`/`os.totalmem()`/`os.freemem()` counters every five seconds. It keeps at most 120 timestamped samples (ten minutes): main-process CPU normalized against logical cores, overall system CPU, RSS, sampled peak RSS, heap, external/ArrayBuffer memory, and system memory used. These are actual sampled counters, not simulated estimates. CPU is only the Electron main process; Electron renderers and archive child-process CPU are not attributed separately. The sampled peak can miss short spikes. The renderer plots process/system CPU, RSS/heap, and per-account Telegram upload/read rates from measured rolling counters.

Each account Engine retains 120 five-second activity samples. WebDAV separately counts active/completed/failed/cancelled GET/PUT requests, HTTP latency samples (last 100), bytes/average request size, and observed range-offset patterns. The sequential/random label is inferred from adjacent ranges for the same indexed path within 60 seconds; it is a request-pattern heuristic, not a native filesystem trace. Telegram read telemetry includes remote chunk latency (last 100), cache hit/miss, in-flight deduplication, remote bytes, FloodWait/errors, prefetch results, and RAM LRU eviction bytes. Disk-preview cache reports hit/miss, eviction and expiry statistics. WebDAV/rclone does not expose Windows open-handle counts; the dashboard says unavailable rather than substituting request counts.

The account resource policy reacts to measured main-process CPU/RSS and OS free memory. High pressure (CPU at least 88%, process RSS at least 1.5 GiB, or less than 512 MiB system free) immediately reduces the account's *new* Telegram read concurrency to four, optional background reads to zero, RAM range cache to 8 MiB and upload slots to one. Elevated thresholds (CPU at least 72%, RSS at least 1 GiB, or less than 1 GiB free) use six reads, at most one background reader, 16 MiB RAM cache and one upload slot. Foreground concurrency is never configured below four and already-running reads/uploads are not canceled; only queued/active optional preview prefetch is dropped/cancelled when disabled. Pressure is relaxed only after three consecutive lower-pressure observations to avoid rapid toggling. Performance mode restores two optional background readers; Balanced and Custom use one; Data Saver disables optional background prefetch while keeping foreground reads eligible. Upload rate limits and cache sizes remain user-configurable per account.

Queues remain bounded: Telegram remote reads 64, WebDAV uploads 64 waiting / two active normally (one under pressure), and preview prefetch 600 pending / three workers. The existing 32 MiB/account RAM LRU is adaptively lowered under load, and disk preview cache still obeys its user-selected capacity/age policy. Bandwidth charts are measured over a rolling ten-second sample and retained for ten minutes; no link capacity is known, so utilization percentage is not inferred. There is no global cross-account bandwidth cap, download rate limiter, per-RPC latency attribution, WinFsp handle telemetry, or background-child CPU attribution. Profiles are per account, not a globally fair scheduler. Custom uses existing per-account upload-rate/cache controls; it is not a global bandwidth mode.

## Connection route (proxy) and app lock

`src/proxy.js` normalizes, validates and describes the Telegram transport route. GramJS carries the route on the client (`client.proxy`), so a change builds a new client: when no drive is mounted the engine reconnects immediately, and while a drive is mounted the saved route is used the next time it connects (the local WebDAV server keeps the client it was created with). Secrets never reach the renderer: `proxySecret`/`proxyPassword` are stored under their own config keys and encrypted by the main process like the session string, and `publicSettings()` returns only `hasSecret`/`hasPassword` flags. MTProxy secrets are accepted as 32 hex characters, `dd`-padded or `ee`+domain; the Fake-TLS (`ee`) form is reduced to its padded secret because this build has no TLS wrapper, so a Fake-TLS-only server will refuse the connection. HTTP CONNECT proxies are rejected explicitly instead of being accepted and ignored. A route can be verified before saving: a TCP reachability probe always runs, and a real `auth.exportLoginToken` handshake through the route runs when the copy has an app key.

`src/app-lock.js` implements the optional PIN. Only a random salt and a scrypt hash are stored (`config.lock`), verification uses a constant-time compare, and wrong attempts are throttled in memory, so restarting the app does not clear a lockout. While locked, the main process refuses every renderer channel except the lock itself and returns a redacted state snapshot; the tray menu hides account names and drive letters. The idle watcher uses `powerMonitor.getSystemIdleTime()` and never locks during an active transfer; `lock-screen`/`suspend` lock immediately. Optionally the drive is unmounted while locked (and remounted on unlock), which is what keeps Windows Explorer from reading files. This is a window-level lock, not disk encryption, and a forgotten PIN is removed by deleting the `lock` entry from `config.json` in the data folder.

## Search ranking

`src/busca.js` scores index nodes instead of filtering them with a substring test: exact, whole-token, prefix and substring matches rank above a trigram (Dice) similarity fallback that catches typos, and a folder-name match is scored strictly so unrelated files are not pulled in. Every query token must match something. Inline filters (`ext:pdf`, `type:folder`, `size>5mb`, `after:2024-01-01`) and the Drive-tab dropdowns (kind/size/date) are applied first, then results are ranked, capped at 200 and returned with the total count. Search reads the local index only; it never contacts Telegram.

## Authenticated encryption, deduplication and versions

Encrypted uploads are AES-256-CTR on the wire (random access is what makes video seeking and thumbnails possible) plus an HMAC-SHA256 of the ciphertext, taken with a subkey derived through HKDF-SHA256 from the master key. The tag lives in the index (`part.mac`) and is verified by the integrity check in the same pass that re-reads the plaintext for SHA-256, so a tampered file is reported as an authentication mismatch instead of being served. Files uploaded before 0.17.0 have no tag and are reported as "without a MAC" rather than as verified. The key fingerprint shown in Options comes from the wrapped key and is stable across computers; the recovery kit stores that wrapped key only.

`src/dedupe.js` turns the SHA-256 the index already keeps into storage deduplication: when an upload matches an existing file by size, hash and part layout, the new path points at the messages that already exist and the fresh copy is deleted. Every node owns its own part list, so deleting one copy cannot break another. `src/versoes.js` keeps previous contents as references (default five per file, oldest pruned first, with an 8 GB account budget and a 5,000-path cap); version parts are protected from the orphan cleaner through `IndexStore.usedTags()`, and restoring swaps content while keeping the replaced content as a version.

## Backup, watcher and resumable uploads

`src/backup.js` is pure planning: a folder walk, a manifest of `{size, mtime, sha256}` and a plan of additions, changes and removals. `src/vigia.js` watches the folder and coalesces raw events into one run. `src/envio-local.js` uploads one local file through the same Telegram path as the drive, but hashes first — so identical content is not uploaded at all — and keeps a checkpoint (`src/checkpoints.js`, file id plus accepted parts) so an interrupted transfer continues from where it stopped. Checkpoints are only reused when the source still matches in size and hash. `src/sync-remoto.js` decides when another computer's index should be pulled and settles conflicts with three explicit choices.

## Previews and the in-app browser

`src/previas-conteudo.js` is pure: it classifies a path (`imagem`, `video`, `audio`, `pdf`, `texto`, `codigo`, `markdown`,
`arquivo`), sniffs binary content, decodes at most 512 KB of text through a caller-supplied range reader, and renders text
with a deliberately small highlighter and Markdown subset renderer that escape the file first. The engine exposes
`listFolder()` (one index level plus breadcrumb), `previewInfo()` (metadata and, for media, a URL), `previewText()` and
`archiveMembers()` (a read-only 7-Zip/WinRAR listing via `archives.listMembers()`).

Media URLs are the one place a page element has to fetch bytes by itself, and elements cannot send headers. Instead of
handing the window the WebDAV token, `DriveServer` keeps a per-process random secret and signs `expiry\npath` with
HMAC-SHA256; `previewUrl()` returns `http://127.0.0.1:<port>/<path>?pt=<exp>.<sig>` with a 10-minute expiry, and the
request handler accepts `pt` only for `GET`/`HEAD` and only when the signature matches that exact path with
`crypto.timingSafeEqual`. The path cannot be swapped for another file, the expiry cannot be extended, and the link dies
with the process. The renderer CSP allows `127.0.0.1` for `img-src`, `media-src`, `frame-src` and `connect-src` and
nothing else beyond `'self'`/`data:`.

## LAN access for other devices

`DriveServer` binds to `127.0.0.1` and stays there unless the user turns on Options › *Android and other
devices*. That switch stores `config.webdavLan = { ativo, porta }` and calls `server.rebind(port, host)`,
which closes the listener and reopens it on the same instance (same index, same token) on `0.0.0.0`;
turning it off rebinds to loopback on an ephemeral port. If the port cannot be bound the setting is
reverted, the error is surfaced and the server keeps answering on loopback.

Every request is authorised by `_autorizado()`: `Bearer <token>` (rclone, our own clients) or
`Basic base64(user:token)` for Android file managers, with the password compared through
`crypto.timingSafeEqual` and a `401` + `WWW-Authenticate: Basic` challenge on failure. Signed preview
URLs remain `GET`/`HEAD` only. The token itself never leaves the main process: `lanInfo()` reports the
address and the user name, and *Copy connection details* builds the text in `main.js` and writes it to the
clipboard.

## Windows Hello unlock

The app lock owns the state machine: `lockState.locked` flips only through `lockApp()` and back only through
`unlockApp(pin)` or `unlockAppHello()`, and both share `concluirDesbloqueio()` so the remount, tray, state push and
logging cannot drift apart. `unlockAppHello()` refuses when Hello is off (`config.lock.hello`) and treats anything but
the OS verdict "Verified" as a failure — the process never decides success from its own guess. The PIN record is never
removed when Hello is turned on, and turning Hello on requires the current PIN.

`src/hello.js` is the only place that talks to Windows: it builds a PowerShell script for
`Windows.Security.Credentials.UI.UserConsentVerifier`, ships it as an EncodedCommand (base64 UTF-16LE, so no shell
quoting), runs it with `windowsHide` and a timeout, and parses one tagged line (`T2D:AVAILABILITY=…` /
`T2D:RESULT=…`). Availability results (`DeviceNotPresent`, `NotConfiguredForUser`, `DisabledByPolicy`, `DeviceBusy`) and
verification results (`Canceled`, `RetriesExhausted`, …) are mapped to sentences the user can act on. The probe is
cached for 60 s, de-duplicated across concurrent callers, and never throws; on non-Windows platforms no process is
spawned at all.

## Security boundaries

The renderer receives only fixed IPC methods through `preload.js`. It cannot supply an executable path or raw command line. The main process chooses a destination using Electron's native directory dialog; the engine confirms the target is a directory and the archive path is still indexed. Child processes are launched with argument arrays and `shell: false` (the default). Archive catalog names are rendered with `textContent`.

Run the focused archive/read/WebDAV fixtures and `node build/check-wiring.js` after modifying this subsystem. `WINDOWS_APP_COMPATIBILITY.md` records the current application-by-application status. Full Windows integration (mounted rclone/WinFsp plus real Windows applications and a Telegram account) is not covered by offline tests.
