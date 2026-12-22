# Phase 2 Archive Center — source audit and gap analysis

**Repository/code inspected before edits:** `src/archives.js`, `src/engine.js`, `src/webdav.js`, `src/telegram.js`, `src/mount.js`, `renderer/app.js`, `main.js`, `preload.js`, and the current archive tests.

## Verified current behavior

- The catalog groups indexed filenames by parent directory and normalized archive stem. It recognizes `.partNN.rar`, legacy `.rar` + `.rNN`, `.7z.NNN`, `.zip.NNN`, `.zNN`, and several single-file extensions. Parts remain ordinary indexed files.
- `Open` invokes the existing Windows file association on the mounted path. `DriveServer` advertises file sizes and single byte ranges; it maps global ranges across indexed Telegram parts. `TelegramStorage.readRange()` uses 1 MiB Telegram `upload.GetFile` chunks, exact-offset request sharing, bounded RAM cache, retry/FloodWait handling and cancellation. No complete input archive copy is made by the `Open` path in Tele2Drive code. Actual WinRAR/7-Zip behavior against the mount is not proven on this host.
- Archive Center extraction invokes the detected 7-Zip/WinRAR command directly with argument arrays and reads from `T:\...` (the mounted path). It creates a unique output subfolder inside the chosen local destination; it does not create a compressed input staging file. This protects existing files and makes cancel cleanup job-scoped, but it is not a direct write into the exact directory selected by the user.
- Before extraction, the job lists archive members and rejects traversal, absolute/drive paths, Windows device names, alternate streams, trailing-dot/space names, and 7-Zip link entries. 7-Zip listings expose sizes and encryption flags, but current code discards most metadata. WinRAR uses a bare-name list, which does not provide reliable output size/encryption metadata.
- Existing job progress is parsed from extractor percentage output when present. Current code does not measure extracted output bytes or verify free disk space. A job supports pause/resume/cancel; cancellation removes only its unique output directory.

## Gaps selected for this increment

1. **Volume catalog correctness:** `.zNN` and `.zip` were assigned different grouping schemes, so split-ZIP primary parts could be separated. Groups were marked complete from sequence numbers alone, without checking indexed Telegram source references, exact aggregate sizes, duplicate sequences, or conflicting naming schemes. The catalog also lacked explicit ambiguity/inaccessible-source status.
2. **Archive preflight details:** structured 7-Zip listing metadata (unpacked bytes, encrypted member status) was not retained. Disk free-space checks and output-byte measurement were absent. Percentage parsing accepted arbitrary `%` text, not just extractor progress lines.
3. **Progress and destination reporting:** jobs exposed their destination but not measured output bytes or preflight information. The existing unique subfolder behavior is retained for safe failure cleanup; changing it to overwrite arbitrary selected-folder contents would violate the user-data safety constraint.
4. **Verification limits:** actual Windows drive mounting, WinRAR/7-Zip remote browse/seek, real multipart extraction and no-staging disk/network measurements cannot be established in this Linux environment. Integration tests must remain explicit about fixture-vs-real-tool coverage.

## Implemented in this increment

- Unified split-ZIP volume grouping and report sequence gaps, missing primary volumes, duplicate sequence names, naming-scheme conflicts, and invalid/reused Telegram message references or mismatched aggregate sizes. These are index checks only, not live availability checks.
- Retain 7-Zip member size/encryption details, reject encrypted members before creating output, perform a free-space check only when both required-size metadata and filesystem free-space data are available, and measure completed regular-file output bytes.
- Show source/ambiguity warnings and measured estimates/output in Archive Center job status. Preserve mounted-path reading, no compressed staging in the extraction code path, isolated no-overwrite output folders, and safe cancellation cleanup.
- Tests passed: archive catalog/security/job controls and remote range/FloodWait/WebDAV stats; wiring/syntax/diff checks. Optional real extractor integration skipped because 7-Zip/WinRAR are not installed. Full `npm test` reached Windows-only `test/test-icones.js` and failed because `C:\\Windows\\regedit.exe` is unavailable on this Linux host. No Windows/Telegram acceptance test was performed.
