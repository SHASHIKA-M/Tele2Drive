# Phase 5 performance audit and implemented scope

## Audited foundations already present

- `src/telegram.js`: per-account fixed 8-active/2-background/64-queued range-read scheduler, foreground promotion, 32 MiB RAM LRU, per-offset in-flight deduplication, FloodWait handling, and read/cache counters. Preview prefetch had up to three workers and 600 queued chunks. The existing upload limiter was shared across transfers within a TelegramStorage account, not across profiles.
- `src/webdav.js`: bounded (but previously unbounded waiting queue) per-account uploads, byte-rate samples, request-level media range/cache counters, and a 10-second remote read window. It had no generic GET/PUT latency history or aggregate access-pattern classification; active requests are not OS file handles.
- `src/previas.js`: per-account disk preview cache with a user-selected byte cap, age expiry, integrity checks and LRU eviction; hits/misses/writes were recorded, eviction totals were not.
- `Engine.state()`/Diagnostics & recovery displayed measured transfer/cache values, but no process/system CPU or process-memory trends. `main.js` creates separate Engines and data/config profiles per account.

## Implemented

- Added `src/performance-monitor.js`: actual process CPU time, `os.cpus()` overall CPU deltas, process RSS/heap/external/ArrayBuffer memory, sampled peak RSS, and OS free/total memory. One shared sampler runs every five seconds and stores 120 samples.
- Added per-account five-second activity history, with actual WebDAV upload/read throughput, active/queued work, Telegram ranges, caches, sync and archive-job counts. The existing Diagnostics & recovery screen now plots CPU/system CPU, RSS/heap, and measured upload/read throughput.
- Added WebDAV GET/PUT request outcomes, active counts, average latency over the last 100 samples, transferred bytes/average sizes, HTTP errors and inferred sequential/random range patterns. Windows file-handle counts remain explicitly unavailable.
- Added Telegram chunk request latency, cache-eviction and duplicate in-flight request counts; tracked prefetch cache efficiency/bytes/completions/cancellation/dropped stale queue items. Added eviction/expiry byte counters for disk previews. All histories/queues remain bounded.
- Added per-account Performance/Balanced/Data Saver/Custom settings; Data Saver turns off optional preview prefetch and background range reads. Measured high/elevated pressure reduces future scheduler concurrency and RAM cache capacity; it does not interrupt active user reads. A bounded HTTP upload queue and hysteretic recovery from pressure avoid unbounded waiting and rapid threshold oscillation.
- Added deterministic regression tests for CPU/memory sampling, bounded history, read/cache limits and pressure responses; existing WebDAV/range/upload fixtures now assert request telemetry.

## Limits / not implemented

- No global cross-account bandwidth token bucket/fair scheduler or download speed cap. Existing upload caps remain per account; required foreground reads are deliberately not rate-limited.
- CPU is sampled for Electron's main process and system as a whole. Renderer and archive child-process CPU are not separately measured. Sampled peak RSS may miss short spikes; trends do not diagnose leaks automatically.
- System free/total memory is a host OS measurement; no OS low-memory warning API or per-process memory hard cap is used.
- Sequential/random is inferred from adjacent WebDAV byte ranges for one file within 60 seconds, not a native filesystem trace. No direct WinFsp handle telemetry or playback-session detection.
- Background Telegram APIs besides range-read prefetch and existing upload scheduling do not share a unified RPC scheduler. FloodWait safeguards remain in their existing Telegram paths.
- Live Telegram, multiple-Windows-account load, Windows/WinFsp, resource pressure on real devices and UI rendering were not validated in this Linux sandbox.
