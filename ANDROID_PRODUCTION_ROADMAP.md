# Tele2Drive Android — Production-Ready Roadmap

## Status

The native Android companion has been restored from the pre-removal baseline (`4290169`) so development can resume. This is an **early companion build**, not a production-ready release.

The restored baseline includes TDLib sign-in UI, Android Keystore-backed credential storage, Tele2Drive index parsing, channel discovery, file transfer code, a read-only `DocumentsProvider`, and Windows-compatible encryption fixtures. Device validation, durable transfers, release signing, and several core Android workflows remain incomplete.

No production release should be distributed until the gates below are completed.

## Guiding principles

- Preserve the Windows Tele2Drive format and never make Android the only copy of important data.
- Keep Telegram API credentials, TDLib database keys, and unlocked file keys out of logs, source control, crash reports, and analytics.
- Do not use keys from official Telegram clients; follow Telegram's terms and account-safety requirements.
- Treat the community TDLib Android AAR's provenance, license, and update policy as a release-review item.
- Validate with a dedicated test Telegram account before using real user data.

## Phase 1 — Establish a safe, reproducible baseline

- [ ] Review the restored code and remove or isolate debug-only behavior.
- [ ] Pin and audit Android Gradle Plugin, Gradle, JDK, Android SDK, TDLib, Bouncy Castle, and test dependencies.
- [ ] Review the TDLib AAR source, license, ABI coverage, and upgrade process.
- [ ] Add dependency verification and reproducible debug/release builds.
- [x] Add CI checks for unit tests, lint, debug APK assembly, and artifact upload.
- [x] Document local build prerequisites: JDK 17, Android SDK Platform 35, and a compatible Gradle version.

**Exit gate:** a clean checkout builds repeatably in CI without credentials or user data.

### Phase 1 progress

- [x] Disable cleartext network traffic in the Android manifest.
- [x] Hide the Telegram API hash in the credential form.
- [x] Serialize TDLib database-key creation to prevent concurrent key replacement.
- [x] Enforce pinned dependency checksums in test and build jobs while allowing not-yet-checksummed test-only transitives.
- [x] Pass CI unit tests, debug APK assembly, Android lint, and artifact upload ([run 51772750904](https://github.com/SHASHIKA-M/Tele2Drive/actions/runs/51772750904)).
- [x] Complete checksum metadata for all dependencies and enable strict verification.
- [x] Generated and committed SHA-256 metadata for 163 current artifacts; strict verification passes for unit tests, debug/release assembly, and lint (CI run 51792869980).
- [ ] Complete physical-device validation.

## Phase 2 — Verify encryption and desktop interoperability

- [ ] Run the shared Windows/Android crypto fixture in Android unit tests and on-device tests.
- [ ] Verify scrypt key-vault handling and AES-256-GCM / AES-256-CTR behavior, including Unicode passwords and ranged reads.
- [ ] Test key rotation, wrong-password handling, corrupted vaults, and interrupted writes.
- [ ] Verify Android reads Windows-created indexes and Windows reads Android-created updates without metadata loss.
- [ ] Add failure-injection tests for partial files, invalid indexes, and interrupted downloads.

**Exit gate:** automated interoperability tests pass on CI and on at least one physical Android device.

### Phase 2 progress

- [x] Added Android tests for tampered ciphertext/authentication tags, malformed vault fields, and AES-CTR counter-wrap ranges.
- [x] CI unit tests, lint, debug APK assembly, and artifact upload pass ([run 51773138044](https://github.com/SHASHIKA-M/Tele2Drive/actions/runs/51773138044)).
- [x] Added Unicode NFC password, key-rotation, wrong-old-password, and malformed/missing vault-field regression coverage; strict CI run 51793418181 passed unit tests, debug/release assembly, lint, and artifact upload.
- [x] Added local index-cache interrupted-write coverage and atomic replacement; durable key storage now precedes vault publication. Telegram interrupted-write verification and device validation remain open. Strict CI run 51794508820 passed.
- [x] Added fail-closed validation for malformed index nodes, parts, sizes, and metadata instead of silently dropping entries; strict CI run 51795964883 passed unit tests, debug/release assembly, lint, and artifact upload.
- [ ] Complete physical-device and end-to-end Windows ↔ Android interoperability validation.

## Phase 3 — Make Telegram sessions and synchronization reliable

### Phase 3 progress

- [x] Fixed snapshot merges so local and remote tombstones prevent resurrection and newer recreations clear stale tombstones.
- [x] Added regression tests for both tombstone directions and zero-timestamp items; CI run 51773745706 passed unit tests, lint, debug APK assembly, and artifact upload.
- [x] Aligned Android explicit recreation and backfill tombstone handling with desktop behavior; CI run 51779178238 passed unit tests, lint, debug APK assembly, and artifact upload.
- [x] Preserved desktop sync chat metadata and highest `lastId` cursors during Android snapshot merges; CI run 51781005297 passed unit tests, lint, debug APK assembly, and artifact upload.
- [x] Aligned encryption-vault snapshot merging with desktop newest-timestamp and local tie-breaking; regression coverage passed in strict CI run 51795038679.
- [x] Merged Android `meta.pastas` by Telegram channel ID, preserving newest folder metadata and highest `lastId`; CI run 51784348714 passed unit tests, lint, debug APK assembly, and artifact upload.
- [x] Added a private atomic Android index cache and connected cached/remote snapshot merging to discovery and index mutations; CI run 51785664873 passed unit tests, lint, debug APK assembly, and artifact upload.
- [x] Made bounded main-channel backfill continue across cached discoveries by using cached message IDs without advancing the cursor early; added repeated-pass scanner regression coverage. CI run 51789331459 passed unit tests, lint, debug APK assembly, and artifact upload. Physical-device large-channel validation remains open.
- [x] Prevented Android upload checkpoints from skipping messages that arrive after discovery; uploads now leave cursor advancement to a complete scan and use known-message deduplication. CI run 51789850229 passed unit tests, lint, debug APK assembly, and artifact upload.
- [x] Preserved SHA-256 metadata when desktop Recycle Bin items are restored and added Android parity coverage; desktop recycle/sync tests and CI run 51776556985 passed.
- [x] Merged Android Recycle Bin entries and removal markers across snapshots, and prevented stale snapshots from undoing restores; CI run 51777222160 passed unit tests, lint, debug APK assembly, and artifact upload.
- [x] Added revision-aware pinned/recent index backup selection; legacy captions are compared using downloaded index revisions with message-ID tie-breaking. CI run 51778663245 passed unit tests, lint, debug APK assembly, and artifact upload.
- [x] Made bounded backfill cursor loss-safe, including per-file imports and uploads while a scan is incomplete; only a complete scan advances the cursor. CI run 51775891185 passed unit tests, lint, debug APK assembly, and artifact upload.
- [ ] Validate large-channel backfill and cursor behavior on an emulator or physical device.
- [ ] Validate phone, login-code, 2FA, and email verification flows on emulator and physical devices.
- [x] Made TDLib database-key creation synchronized and durable before client startup; CI run 51775015399 passed unit tests, lint, debug APK assembly, and artifact upload.
- [ ] Validate TDLib session restore, logout, reauthentication, and expired sessions on a physical device.
- [ ] Test channel discovery, pinned/recent index loading, incremental scans, and index rollback protection.
- [ ] Define conflict resolution for concurrent Windows and Android edits.
- [ ] Add offline, network-change, rate-limit, and Telegram reconnect handling.
- [x] Added defense-in-depth redaction for Telegram/backend credentials, tokens, and phone numbers in activity, provider, and failed-send error paths; strict CI run 51798173394 passed unit tests, debug/release assembly, lint, and artifact upload. Retry and journal behavior were unchanged; physical-device reconnect validation remains open.

**Exit gate:** sign-in, channel discovery, incremental sync, and reconnect pass repeatable device test scenarios.

## Phase 4 — Build durable file transfers

- [ ] Move transfers to durable foreground/work-managed jobs with progress, pause, resume, cancel, and retry.
- [ ] Support large files, chunked uploads/downloads, ranged reads, and interrupted-transfer recovery.
- [ ] Preserve Windows-compatible names, metadata, encryption parts, and index updates.
- [ ] Add visible error states and a safe recovery path; never silently discard partial data.
- [ ] Test low storage, low battery, background restrictions, and process death.

**Exit gate:** transfers survive app/background lifecycle events and recover without duplication or data loss.

### Phase 4 progress

- [x] Added a durable, channel-scoped Android upload journal with atomic writes, bounded history, corrupt-file blocking, and `RequiresUserAction` recovery; strict CI run 51796956283 passed. Full foreground/work-managed transfers, pause/resume, and device/process-death validation remain open.

## Phase 5 — Complete Android file integration and UX

- [ ] Decide and implement the intended `DocumentsProvider` read/write contract.
- [ ] Add safe editing-in-place, deletion, rename, and file-picker flows where supported.
- [ ] Improve authentication, drive browser, transfer controls, recovery UI, accessibility, and localization.
- [ ] Handle storage permissions and Android version-specific behavior explicitly.
- [ ] Add offline/empty/error/loading states and user-facing data-safety warnings.

**Exit gate:** core file workflows are usable without desktop-only workarounds.

## Phase 6 — Device, security, and release validation

- [ ] Test on a documented emulator and physical-device matrix, including minimum supported Android versions.
- [ ] Run crypto, sync, transfer, backup, and recovery tests on real devices with a test Telegram account.
- [ ] Complete security review, dependency audit, crash/privacy review, and release-note documentation.
- [ ] Add release versioning, signing, reproducible artifacts, and a rollback plan.
- [ ] Prepare optional Play Store/distribution requirements only after the app is stable.

**Exit gate:** signed release artifacts pass the full device test matrix and have a tested backup/recovery procedure.

## Production-ready definition

Android is production-ready only when all of the following are true:

1. CI and physical-device tests pass for authentication, synchronization, encryption, and transfers.
2. Windows ↔ Android interoperability is verified without index or file corruption.
3. Transfers are durable and recoverable after interruption or process death.
4. Credentials and keys are protected, and no secrets appear in logs or artifacts.
5. Release builds are signed, versioned, documented, and rollback-ready.
6. A backup and recovery path exists; Android is never the sole copy of important data.

## Current blockers

- The restored code is an early companion implementation, not a validated production app.
- Android device/emulator validation is still required.
- Durable background transfers and several file-management workflows remain incomplete.
- Release signing, distribution, and production security review have not been completed.
