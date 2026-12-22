# Tele2Drive architecture notes

## Remote reads and archive extraction

1. Telegram message/file references remain the source of truth in `src/index-store.js`; an archive volume is not copied into a synthetic archive object.
2. `src/archives.js` derives display groups by directory and recognized split naming convention. Catalog generation is read-only and never changes indexed nodes.
3. The Archive Center resolves the selected indexed path through `Engine.driveFilePath()` and asks Electron's main process to display a native local-folder picker.
4. `Engine.extractArchive()` rechecks that the selected path still belongs to a detected archive group, requires a mounted drive, validates the destination folder, rejects the mounted drive as the output destination on Windows, and resolves the extractor from known executable locations/PATH.
5. `ExtractionJobs` first requests a file listing and rejects absolute/traversal/alternate-stream/reserved-device member paths; 7-Zip symbolic/hard links are rejected. Listing output is capped at 16 MiB. Only after validation does it spawn the extractor without a shell. 7-Zip uses `x -y -aos -o<destination>`; WinRAR uses `x -y -o- -ibck`. Existing destination files are not overwritten. Split volumes must remain next to one another in the mounted source tree. Extractor reads traverse rclone/WinFsp → local authenticated WebDAV → `TelegramStorage.readRange()` → GramJS `upload.GetFile` offsets. The compressed archive is not pre-downloaded to a staging file by this feature.
6. Job progress/status is process-derived, not a byte-accurate Telegram network meter. Nonzero extractor exit status is reported as failure; this includes many missing-volume and CRC errors. Cancellation terminates the child process.

## Existing read/cache behavior and boundaries

Telegram storage reads inclusive byte ranges using 1 MiB chunk requests and can fetch chunks in parallel after sequential access is established. File-reference refresh, DC migration, retry delay and FloodWait delay are handled in the Telegram adapter. A per-account 32 MiB LRU holds recently read raw chunks in RAM, and concurrent requests for the same file offset share one Telegram fetch; the cache/in-flight table is cleared on disconnect. Persistent preview cache remains bounded and stores selected preview regions. Full-file cache behavior is separately controlled by rclone mount configuration. WebDAV aborts the read signal when a client disconnects; the adapter stops scheduling chunks and retry waits, but an MTProto request already in flight cannot be forcibly interrupted by GramJS and may finish in the background. These are shared read-path behaviors, not archive-specific cache tiers.

The archive program controls its own read-ahead and seek pattern. Nonzero process exit status reports extractor-detected CRC or volume errors, but Tele2Drive does not independently hash archive contents. No guarantee is made that every installed extractor will use small range reads for every format. The feature itself does not stage archive inputs, but the existing optional rclone full-cache mode may cache file content within its configured bounds. Output goes directly to the user-selected local folder, so adequate destination space is required. Listing validation is defense in depth, not a sandbox; use trusted current extractors and only open archives you trust. WinRAR bare-name listings do not expose all link metadata, so link checks are strongest with 7-Zip.

## Security boundaries

The renderer receives only fixed IPC methods through `preload.js`. It cannot supply an executable path or raw command line. The main process chooses a destination using Electron's native directory dialog; the engine confirms the target is a directory and the archive path is still indexed. Child processes are launched with argument arrays and `shell: false` (the default). Archive catalog names are rendered with `textContent`.

Run `node test/test-archives.js`, `node build/check-wiring.js`, and the relevant syntax/tests after modifying this subsystem. Full Windows integration (mounted rclone/WinFsp plus real WinRAR/7-Zip and Telegram account) is not covered by offline tests.
