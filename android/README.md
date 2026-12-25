# Tele2Drive Android companion (early build)

This is a separate native Android app; it does not package the Windows Electron client. The current source includes:

- TDLib-based sign-in UI for phone, login code, 2FA password, and email verification.
- Android Keystore-backed encryption for the user's API credentials and TDLib database key.
- A parser for the existing Tele2Drive index JSON format.
- Discovery of the existing `Tele2Drive` channel by its title and `#teledisco-v1` description marker; loading the pinned/recent index and scanning newer channel attachments.
- A read-only Android `DocumentsProvider` connected to the drive backend. It downloads a selected cloud file to TDLib's private cache and streams it to compatible Android apps.
- Local file selection and upload to the main storage channel. Desktop Tele2Drive's main-channel scanner can import those uploads on its next sync.
- A GitHub Actions workflow for producing a debug APK artifact.

**The current CI build is a debug APK, not a verified release.** GitHub Actions has successfully compiled the app and published the `tele2drive-android-debug-apk` artifact; the source has not yet been exercised on an emulator or real Android device, so Telegram sign-in, channel discovery, and file transfers still need real-device validation. Upload/download run in an in-app worker thread and are not durable foreground jobs; the DocumentsProvider is read-only; client-side encrypted files, editing-in-place, deletion, QR login, and release signing are not supported yet. Do not rely on this early build as the only copy of important files.

## Build prerequisites

- Android Studio with Android SDK Platform 35 and Build Tools installed.
- JDK 17.
- A personal Telegram `api_id` and `api_hash` from `my.telegram.org`; the app asks for these on first run and encrypts them with an Android Keystore-backed key.
- Gradle 8.9 or a compatible Android Studio-managed Gradle installation.

The app pins `io.github.tdlib-android:core:0.1.6` (TDLib JNI for four Android ABIs). This is a community-packaged Android binary distribution of official TDLib, not an official Telegram APK. Its AAR SHA-256 is pinned in `gradle/verification-metadata.xml`; review its upstream provenance and license before public distribution.

Open this `android/` directory in Android Studio, sync Gradle, then run the `app` configuration on an emulator/device. Or, with Gradle installed:

```sh
gradle :app:assembleDebug
```

The debug APK is produced at `app/build/outputs/apk/debug/app-debug.apk`. The repository workflow `.github/workflows/android-debug-apk.yml` builds and uploads a 14-day debug APK artifact when Android project changes are pushed. This sandbox currently has no Java/JDK, Gradle, or Android SDK, so the APK cannot be built or emulator-tested locally here.
