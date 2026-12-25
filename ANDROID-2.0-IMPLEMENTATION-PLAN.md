# Tele2Drive Android 2.0 — Implementation Plan

**Target branch:** `feature/android-2.0-foundation`  
**Base:** `arena/e44ec9d0-tele2drive` at `4e94e323cee47be62f3d582774bc8b2fed56de99`  
**Status:** Foundation work in progress. This is a roadmap, not a claim that every phase is implemented.

## 1. Existing Android audit

### Working foundation
- Native Java Android app using TDLib for phone, code, 2FA password and email verification.
- Telegram API credentials and TDLib database key are encrypted with an Android Keystore AES-GCM key.
- The Android app parses the desktop `teledisco-indice.json` index and discovers the Tele2Drive storage channel.
- A read-only Android `DocumentsProvider` exposes indexed items to Android's system file picker.
- Basic upload sends a selected local file to the main Telegram storage channel.
- GitHub Actions builds a debug APK.

### Gaps and risks confirmed in source
- There was no Android local unit-test source set or Android unit-test task in CI.
- The app's in-app browser of the drive displayed only the first 12 root entries and had no folder navigation, search or sorting.
- Upload stages a complete local copy in cache before sending; it runs in an Activity-owned executor and is not durable across process death.
- Download requests a complete Telegram file before returning an InputStream; it is not seekable/range-streamed.
- DocumentsProvider is read-only and advertises no create/write/delete capabilities.
- No persistent transfer queue, pause/resume, retry journal, or transfer history exists.
- No Android implementation yet for desktop-compatible encrypted file decoding, recycle bin, archive operations, or two-way sync.
- Existing CI built an APK but did not run Android unit tests or emulator/device integration tests.
- TDLib packaging provenance and licensing need review before public release.

## 2. Delivery phases

### Phase 1 — File manager foundation
- [x] Add folder navigation in the in-app drive browser.
- [x] Add case-insensitive search across indexed names and paths.
- [x] Add deterministic sort modes: name, size and modification time.
- [x] Add local unit tests for index parsing, search, sorting, unsafe paths, duplicate paths and upload-name collisions.
- [ ] Add favorites and recent-file history using private app storage.
- [ ] Add multi-select and bulk actions only after backend operations are available.
- [ ] Add file details and storage summaries.

### Phase 2 — Durable transfer manager
- [ ] Introduce a transfer model with stable IDs, source/destination, bytes, total, state, retry count and timestamps.
- [ ] Persist queue state in app-private storage; use WorkManager for deferrable work and a foreground service for user-visible long-running transfers where required by Android.
- [ ] Add pause, resume, cancel, retry, progress notifications and transfer history.
- [ ] Add process-death and network-loss recovery; never blindly resend an upload if Telegram may already have accepted it.
- [ ] Stream local upload sources where the TDLib API supports it; avoid unbounded duplicate cache copies.
- [ ] Investigate Telegram download offsets/priority and provider cancellation before promising range/seek support.

### Phase 3 — Security and integrity
- [ ] Add optional biometric/device-credential app lock with an explicit recovery path.
- [ ] Add idle lock and secure session controls.
- [ ] Specify a versioned cross-platform authenticated encryption format with the Windows client before implementing Android decryption.
- [ ] Verify per-file/chunk authentication and integrity before exposing downloaded content.
- [ ] Add migration and backward-compatibility tests; do not silently rewrite existing encrypted files.

### Phase 4 — Drive operations and sync
- [ ] Define a versioned operation contract shared with Windows for mkdir, rename, move, delete and restore.
- [ ] Implement remote mutation only after Telegram message/index update semantics are specified and tested.
- [ ] Add soft-delete/recycle-bin metadata and restore/permanent-delete flows.
- [ ] Add desktop↔Android index refresh, conflict detection, conflict resolution and offline operation queue.
- [ ] Preserve unknown index fields and older schema compatibility.

### Phase 5 — Archives and media
- [ ] Add safe archive listing/extraction/creation with path traversal, zip-bomb and size limits.
- [ ] Add media/document preview with MIME validation, cancellation and bounded cache.
- [ ] Add streaming/seek only where the backend can supply correct byte ranges; otherwise clearly label full-download behavior.
- [ ] Add offline pinning and cache eviction controls.

### Phase 6 — Accounts, backup and release
- [ ] Add multi-account profiles and explicit account switching.
- [ ] Add Wi-Fi-only/mobile-data, cache, battery and notification settings.
- [ ] Add optional camera backup with user-controlled folders, charging/network constraints and duplicate handling.
- [ ] Add diagnostics/export that excludes secrets and Telegram credentials.
- [ ] Configure release signing through protected CI secrets, dependency/license review, privacy disclosures and release APK/AAB validation.

## 3. Test strategy

### Local unit tests
- Index JSON parsing and missing/invalid schema handling.
- Root/folder navigation and case-insensitive path lookup.
- Search matching and empty-query behavior.
- Stable sorting by name, size and modification time.
- Traversal paths, malformed names, Windows reserved names and case-insensitive duplicate paths.
- Upload collision naming and cursor advancement.
- Transfer-state transition rules, retry/idempotency and recovery once the transfer model is added.
- Encryption round-trip, tamper rejection and legacy-format compatibility once the shared format is agreed.

### Instrumentation / emulator tests
- Fresh install, API credential storage, app restart and Keystore invalidation handling.
- Telegram login states, reconnect, logout and process recreation.
- Discover main channel and parse a representative desktop index fixture.
- Browse nested folders and open a file through DocumentsUI.
- Upload/download cancellation, network loss, low storage and process death.
- Android 8+ behavior, scoped storage, notification permission and foreground-service restrictions.
- Provider permission boundaries and URI grant revocation.

### Release gates
- Unit tests and debug build pass in CI.
- Emulator smoke tests pass with a test Telegram account/channel.
- No transfer is reported complete until Telegram confirms it and integrity checks pass.
- No destructive operation is enabled before restore/recovery and Windows interoperability tests pass.
- Release signing, dependency provenance and license review are complete.

## 4. Current implementation slice

The foundation branch currently adds:
- Navigable in-app folder browsing.
- Search over file names and indexed paths.
- Sort controls for name, size and modification date.
- JUnit local test configuration and DriveIndex unit tests.
- CI execution of `:app:testDebugUnitTest` before APK assembly.

**Validation note:** the GitHub Actions workflow is configured to run the tests, but its result must be checked after this branch is pushed/updated. No emulator or physical-device validation is claimed by this document.
