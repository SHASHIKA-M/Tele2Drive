# Changelog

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
