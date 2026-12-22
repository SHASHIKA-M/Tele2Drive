# Changelog

## Unreleased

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
