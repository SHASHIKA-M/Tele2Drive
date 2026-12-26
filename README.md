 <p align="center">
  <img src="assets/icon.png" width="128" alt="Tele2Drive icon">
</p>

<h1 align="center">Tele2Drive</h1>

<p align="center">
  <b>Turn Telegram into an unlimited drive on Windows.</b><br>
  A drive letter in File Explorer (e.g. <code>T:\</code>) with everything stored in a private channel of your own Telegram account.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.0%20RC-2AABEE?style=for-the-badge" alt="Version 1.0.0 release candidate">
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-2B2B2B?style=for-the-badge&logo=windows" alt="Windows 10 and 11">
  <img src="https://img.shields.io/badge/UI-English%20%7C%20Sinhala-3DFF9A?style=for-the-badge" alt="English and Sinhala UI options">
</p>

> [!IMPORTANT]
> **This is an unofficial English fork.** Tele2Drive is a modified copy of the original project by **KINETIX-LAB**, translated to English and rebranded. Original project credit belongs to **KINETIX-LAB**.
>
> This fork is not affiliated with KINETIX-LAB or Telegram.

## Performance visibility and resource controls

Diagnostics include measured main-process/system CPU and memory trends, per-account upload/remote-read throughput, WebDAV request latency and range patterns, Telegram/cache counters, and bounded cache-eviction metrics. Performance, Balanced, Data Saver and Custom resource profiles adjust optional background prefetching; automatic resource pressure can reduce new concurrency without aborting active foreground reads. Upload-rate and cache-size controls are per account. Global cross-account bandwidth caps, download throttling, Windows open-handle counts and separate archive-worker CPU attribution are not available in this build.

## Reliability and recovery notes

Saved-session reconnect uses a capped, jittered backoff and stops on recognized permanent account/configuration errors without automatically clearing saved credentials. Streamed uploads are recorded in a bounded, account-local journal; a write interrupted by a crash is marked for user verification and is never automatically replayed. Diagnostics show only measured service/mount evidence; a configured drive letter or running mount process does not prove Windows/WinFsp accessibility. Diagnostic export excludes journal filenames and detailed connection errors. This does not provide transactional recovery for Telegram uploads or automatic index repair. Keep an independent copy of important files and manually verify interrupted uploads.

> [!WARNING]
> **Beta: test it with files you can afford to lose.** The program may still have bugs nobody has found yet. Do not put family photos, personal documents or the only copy of anything in here. Keep anything irreplaceable somewhere else too.

---

## What it is

Tele2Drive mounts Telegram as a **disk drive** on Windows. After signing in, a drive letter appears in File Explorer, just like a USB stick: you copy, open, rename and delete files normally. Behind the scenes each file becomes a message in a private channel named **Tele2Drive**, created automatically in your own account.

Telegram does not limit how much you store in total, only the size of a single file (2 GB). Tele2Drive splits larger files into parts automatically, so from your side it is **unlimited space with no file-size limit**.

## Download

| File | What it is |
|---|---|
| [**Tele2Drive-Public-Setup.exe**](../../releases/latest/download/Tele2Drive-Public-Setup.exe) | Installs with a shortcut, starts with Windows and installs WinFsp |
| [**Tele2Drive-Public-Portable.exe**](../../releases/latest/download/Tele2Drive-Public-Portable.exe) | Runs without installing; keeps data in the `Tele2Drive-dados` folder next to the .exe |

Both builds ship **without a Telegram app key**: on first run you paste your own `api_id`/`api_hash` from [my.telegram.org](https://my.telegram.org) (*API development tools*) — see [Telegram app key](#telegram-app-key-api_id--api_hash) below.

Requirements: Windows 10 or 11 (64-bit) and a Telegram account. If Windows shows "Windows protected your PC", click **More info › Run anyway** (the program has no paid code-signing certificate).

## Features

- **Easy sign-in:** QR code (default) or phone number, with two-step verification support.
- **Connection route / proxy:** if your network blocks Telegram, route the app through an **MTProto** proxy or a **SOCKS5** proxy — before signing in as well as from Options. Paste a `tg://proxy`, `t.me/proxy`, `tg://socks` or `socks5://` link and the fields are filled in; **Test** checks the route first (a plain reachability probe, plus a real Telegram handshake when this copy has an app key) and refuses to save a route that cannot be reached. The proxy secret and password are encrypted with Windows DPAPI like the login session. HTTP proxies are not supported by the Telegram transport and are refused with a clear message; Fake-TLS (`ee…`) MTProto secrets are accepted but such servers usually reject the connection because this build has no TLS wrapper.
- **App lock:** protect the window with a 4–6 digit PIN. Lock it yourself or let it lock after 1–30 minutes of inactivity (it never cuts a running upload short, and locks when you lock or suspend Windows). While it is locked the app refuses every other action, returns no account/file details to the window, hides drive letters and account names in the tray, and can unmount the drive so Windows Explorer cannot read it either. Wrong PINs are throttled with a growing wait. This is not disk encryption: a forgotten PIN is removed by deleting the `lock` entry from `config.json` in the data folder.
- **Saved login:** signs in by itself on start and after a reboot; without internet it keeps retrying instead of losing the session.
- **Drive in File Explorer:** drive letter of your choice, mounted automatically.
- **Multiple Telegram accounts:** connect several accounts, each with its own login, private channel, index, cache and drive letter. Saved accounts reconnect at startup and auto-mount unless disabled in that account's settings. Unfinished account setup is removed when you switch away, quit, restart, or leave it idle for 15 minutes.
- **Direct upload, no filling up C:** files copied to the drive go straight to Telegram with no temporary copy and no disk cache. It can be slower, but it uses no local space. If you prefer the fast copy (and direct editing of files), turn on **Options › Cache on disk** and pick the cache size and folder, including on another disk. An optional combined upload speed limit lets you leave bandwidth free for other apps.
- **Optional encryption:** enable it in Options and every file is encrypted on your PC (AES-256) before it goes to Telegram. Only a scrambled file with a random name remains there — nobody can open it, not even Telegram itself. It only opens through Tele2Drive, with your account and your password. Off by default.
- **Sync schedule:** every 5 minutes up to once a day, or daily at a time you choose.
- **Files of any size:** split into parts of up to 2 GB without you noticing.
- **Move, rename and copy without re-uploading anything:** only the index changes.
- **Import what is already in Telegram:** pull files from Saved Messages, groups and channels, organised into Photos, Videos, Music, Documents, Programs, Archives and Other, using no extra space.
- **Folders = private channels:** each folder created on the drive becomes a private channel, and each private channel created on your phone becomes a folder. Works both ways, renaming included.
- **Several computers:** sign in with the same account on another PC and the drive looks the same; changes are merged instead of one PC overwriting the other.
- **Use it from your phone (opt-in):** Options › *Android and other devices* can expose the local WebDAV server to your LAN on a port you choose (default 8484). Any WebDAV app (Solid Explorer, Cx, FolderSync, rclone) then browses, downloads and uploads the same drive with the session password, which *Copy connection details* puts on the clipboard. Off by default, back to loopback when switched off, plain HTTP on the LAN.
- **CI:** `.github/workflows/windows-ci.yml` runs the static wiring check, the full test suite on Windows (where the two Windows-only suites really execute), and builds the NSIS installer plus the portable app with checksums.
- **Documented Android contract:** `docs/ANDROID-API.md` (and the machine-readable copy in `src/contrato-android.js`) describes the index snapshot, part layout, encryption envelope, dedupe rule and conflict names a future phone client must implement — plus a validator, available in the Recovery tab, that checks any index snapshot against it.
- **App lock, with Windows Hello:** lock the window with a PIN (4–6 digits, scrypt hash, constant-time check, throttle on wrong attempts) and, if your PC has it, unlock with fingerprint, face or Windows PIN. Hello is only an extra way in — the Tele2Drive PIN always keeps working, and turning Hello on requires the PIN.
- **Built-in previews:** the Drive tab lists your folders (with a breadcrumb) and opens a file in a preview pane — images, video and audio play with seeking, PDFs render in place, and Markdown, text, CSV, logs and source code are shown as text with escaping. Preview links are signed for one file and expire in 10 minutes; nothing is uploaded or converted, and Office documents, archives and executables offer to open in the app that owns them.
- **Archive browsing:** look inside ZIP, RAR and 7z sets before extracting — member names, sizes and packed sizes, with encrypted or missing-volume warnings.
- **Fast icons and thumbnails:** a load cache (size of your choice, from off up to 10 GB) plus background pre-loading of thumbnails for photos, videos, PDFs, documents and program icons. Cached previews can also be removed automatically after a chosen age.
- **Upload controls:** pause/resume uploads or cancel an active transfer. At most two uploads run at once; extra copies wait in a visible queue. Telegram part errors use bounded retries. An optional desktop notice reports upload success or failure.
- **Integrity checks:** new drive uploads get a SHA-256 checksum in the index. You can verify those files against Telegram; older imported files without a checksum are reported as unverifiable. Verification reads the complete file and uses bandwidth; it reports missing or changed data but cannot recreate a damaged file without a separate local copy.
- **Index recovery:** export/import a local JSON index backup. Import merges it with the current index instead of replacing it; the file contents remain in Telegram. The backup contains private file/folder names and Telegram references, so store it somewhere safe.
- **Sync conflicts:** if two PCs independently change the same file, both versions are kept; one is named with a stable “sync conflict” suffix instead of silently discarding the other.
- **Performance diagnostics:** the Recovery view reports measured remote-read/upload rates and bytes, RAM/disk preview-cache use and hit ratio, active/queued requests, read/upload failures, FloodWait state, mount-process status, top paths by read bytes, plus media-file HTTP range request bytes, cache-lookup ratio, and request-to-first-byte latency. These are WebDAV/request metrics, not playback sessions, WinFsp handles, player buffering, or rendered seek latency; exported diagnostics omit per-file paths and credentials.
- **Fuzzy search and favorites:** typo-tolerant search of the drive index (`documnt` finds `final_document_v2.pdf`), ranked with the best match first, filtered by kind, size and date, plus inline filters such as `ext:pdf`, `type:folder`, `size>5mb` and `after:2024-01-01`. Mark files as favorites and open a result from the app. Search reads the local index only.
- **Recycle Bin:** deleted drive entries can be restored for 7 days to 1 year (30 days by default); permanently deleting an entry removes orphaned Telegram messages only when nothing else uses them; linked private-folder channels are preserved.
- **Sync filters:** import selected categories and skip files above a chosen size.
- **Storage overview:** see file/folder totals, largest files and recent changes.
- **Appearance:** choose dark or light theme and English or basic Sinhala UI text.
- **System tray:** closing the window does not unmount anything; the app keeps running quietly.
- **Update notice:** once an hour the app checks GitHub for a newer release. The banner offers the matching public installer or portable `.exe`; clicking Download opens that release asset in your browser. Nothing is installed automatically. If GitHub's “latest release” endpoint has no result, the app falls back to the published release list.
- **Log file** (`registro.log` inside the data folder) for troubleshooting.

## How it works

```text
Windows Explorer ──► T: (WinFsp + rclone; direct upload, no disk cache)
                         │ WebDAV on 127.0.0.1 (random port + token)
                         ▼
                built-in server (src/webdav.js)
                  │ index: folders/files → messages   (src/index-store.js)
                  ▼
                Telegram — private channel "Tele2Drive"   (src/telegram.js, GramJS/MTProto)
```

- Every file becomes a message (document) in the private channel; anything above 1.9 GB is split into parts.
- **Streaming upload:** the bytes Windows copies are sent to Telegram in 512 KB chunks, several at a time, with no temporary file. A file only enters the index after Telegram confirms it.
- **Encryption (optional):** AES-256-CTR per file with a random master key. The index only holds that key "wrapped" by your password (scrypt + AES-256-GCM); on the PC it is protected by Windows (DPAPI). CTR mode allows opening any slice (video, thumbnail) without downloading the whole file.
- The **index** lives in `dados\indice.json` and also in the channel (a pinned message). On a new PC the app finds the channel and restores the index; with two PCs the indexes are merged three-way.
- Reads happen on demand: opening a video does not download the whole file. For icons and thumbnails only the start of the file is read (and the icon section of `.exe` files).
- The local server only accepts connections from `127.0.0.1` with a token regenerated on every mount.

## Telegram app key (api_id / api_hash)

Tele2Drive talks to the **official Telegram API** through [GramJS](https://github.com/gram-js/gramjs), the same public API Telegram offers to developers who build their own clients. To use it, an application has to be registered at [my.telegram.org](https://my.telegram.org) (*API development tools*), which hands out two values:

| Value | What it is |
|---|---|
| `api_id` | number that identifies the application to Telegram |
| `api_hash` | secret code that goes with the `api_id` |

There are two ways to supply a key:

1. **Built in** — `src/chave-api.dat` is baked into the build, so whoever installs it only has to sign in. This is how the personal build works.
2. **Your own** — *Options › Telegram app key › Use my own api_id and api_hash*. The **public** build ships without a key, so it opens on this form. The hash is stored in `config.json` encrypted with Windows DPAPI and is never shown again after saving. Changing the key signs the user out, because the session belongs to the old `api_id`.

**Why the key is not in this repository:** the API terms require every developer to keep their `api_hash` secret. If it were public, anyone could use it in other programs, and abuse could get the key blocked. `src/chave-api.dat` is therefore gitignored, and so is `.apikey.txt`. If you build from source, register your own application and write your key:

```bash
node build/definir-chave.js <api_id> <api_hash>
```

Never use the keys of official Telegram clients (Android, iPhone, Desktop): it is against the terms and can get accounts blocked.

> Tele2Drive uses the official API but is not made by or affiliated with Telegram.

## FAQ

**Is it official? Is it safe for my account?**

It uses the official Telegram API with its own key, registered at Telegram's developer portal. It is not a Telegram app, but it connects the way Telegram allows and documents.

**Is it free?**

Yes. The space comes from your own Telegram account, which is free. No Premium needed.

**Can anyone else see my files?**

No. They live in private channels of your account with no public link. The program has no server of its own.

**If I uninstall it, do I lose my files?**

No. Everything stays in your Telegram; install it again, sign in with the same account and the drive comes back.

**What is it not good for?**

Files that change all the time (databases, an installed game). Use it to store and read: photos, videos, documents, installers, courses and backups.

**Why did copying get slower?**

Since 0.10 the copy goes **straight** to Telegram without passing through a cache on C:. The Windows progress bar shows the real upload speed. If you prefer the fast copy, choose **Options › Cache on disk**.

**What if I forget the encryption password?**

Encrypted files cannot be recovered by anyone. That is why it is optional and off by default. Write the password down somewhere safe.

**Is WinFsp required?**

It ships with the installer. Without it the app falls back to the native Windows mode, limited to 50 MB per file.

## Build from source

Requires **Node.js 20+** and Windows.

```bash
git clone https://github.com/SHASHIKA-M/Tele2Drive.git
cd Tele2Drive
npm install
```

1. **Telegram app key:** create an app at [my.telegram.org](https://my.telegram.org) → *API development tools* and store your `api_id`/`api_hash` (written encrypted to `src/chave-api.dat`, which is not in the repository):

   ```bash
   node build/definir-chave.js <api_id> <api_hash>
   ```

2. **Support binaries** in `vendor/` (not in the repository, they are binaries):
   - `vendor/rclone.exe` — [rclone for Windows 64-bit](https://rclone.org/downloads/) (MIT)
   - `vendor/winfsp.msi` — [WinFsp 2.x](https://github.com/winfsp/winfsp/releases) (GPLv3 with FLOSS exception)

3. Run and build:
   - `rodar.bat` — open in development mode
   - `npm test` — test suites (the real drive test needs WinFsp installed)
   - `npm run dist:personal` — installer + portable into `dist\` (app key embedded)
   - `npm run dist:public` — installer + portable into `dist-public\` (no app key; the user enters their own)
   - `npm run dist` — both

Helper scripts:

| Command | What it does |
|---|---|
| `node build/verify-asar.js [--public]` | checks a packaged bundle: English UI, categories, key present (personal) or absent (public) |
| `node build/check-wiring.js` | every element id used by the renderer exists in the HTML |
| `node build/verify-login-flow.js` | drives the login screen in Electron |
| `npm run clean` | removes electron-builder/NSIS staging left in `%TEMP%` (`-- --all` also removes `dist\win-unpacked`) |
| `python3 build/gerar-icone-tele2drive.py` | regenerates `assets/icon.png` and `assets/icon.ico` |

Build notes, the differences against upstream and the known limitations are in [PROJECT-NOTES.md](PROJECT-NOTES.md).

## Project structure

| Folder / file | What it is |
|---|---|
| `main.js`, `preload.js` | Electron main process, tray and the safe bridge to the UI |
| `renderer/` | interface (HTML, CSS, JS) |
| `src/engine.js` | ties everything together: login, index, server, mount, sync |
| `src/archives.js` | read-only multipart archive catalog and safe extraction-job launching |
| `src/telegram.js` | Telegram connection (GramJS), chunked upload/download, preview cache |
| `src/webdav.js` | local WebDAV server the drive talks to |
| `src/index-store.js` | index of folders and files |
| `src/mount.js` | mounting with rclone + WinFsp (or `net use`) |
| `src/sync.js`, `src/pastas.js` | conversation sync and folders = private channels |
| `src/previas.js`, `src/miniaturas.js` | load cache and icon/thumbnail pre-loader |
| `src/previas-conteudo.js` | preview classification, bounded text reads, escaping highlighter and Markdown renderer |
| `src/cifra.js` | optional file encryption (password key vault, AES-256) |
| `src/chave-api.js` | reads/writes the embedded Telegram app key |
| `test/` | automated tests (`npm test`), including generated archive-security fixtures, WebDAV range/metadata fixtures and optional installed-extractor integration |
| `WINDOWS_APP_COMPATIBILITY.md` | app-by-app Windows test status and explicitly untested compatibility workflows |
| `build/` | icon generator, installer script (WinFsp), key writer, verification helpers |

Important code rule: never use `fs.*Sync` on drive letters inside the main process. It serves the drive's files itself, and a synchronous call freezes everything. Use `fs.promises`.

Media files continue through the existing WebDAV single-byte-range path; a per-account 32 MiB LRU caches hot chunks in RAM and concurrent requests for the same offset share a Telegram fetch, while rclone may read ahead within its configured limits and can use its optional bounded full-cache mode. HTTP validators allow conditional revalidation; indexed SHA-256 values back strong ETags, while files without a content checksum use weak index-derived ETags. Stale or weak `If-Range` validators fall back to a full response. Preview prefetch stores selected head/tail regions (including the final chunk for supported MP4/MOV-family files, where container indexes may be located). Common subtitle sidecars (`.srt`, `.ass`, `.ssa`, `.vtt`, `.sub`, `.idx`) are categorized alongside videos when newly imported from Telegram so compatible Windows players can locate matching names in the same folder. Existing indexed subtitle paths are left untouched. This does not guarantee a particular player's codec support, seek latency, buffering, or playback continuity; no transcoding or custom player is included. See the [Windows application compatibility matrix](WINDOWS_APP_COMPATIBILITY.md); real desktop applications have not been tested in this environment.

## Windows file access compatibility

The Windows drive uses rclone over Tele2Drive's authenticated loopback WebDAV server with WinFsp when available; without WinFsp it falls back to the native Windows WebDAV/WebClient mount, which has a documented 50 MB per-file limit. The server provides directory enumeration, file metadata, HEAD/GET with single byte ranges, streamed PUT, MOVE/COPY, DELETE, MKCOL and limited WebDAV lock compatibility. Reads hold Telegram message references until their active WebDAV request finishes, so a concurrent delete defers remote message cleanup until that read closes. This is request-level lifetime handling, not a WinFsp open-handle/share-mode implementation. WebDAV LOCK tokens are currently a compatibility placeholder rather than enforced persistent locks; Office applications' lock/temp/replace workflows and safe remote editing are not certified. Keep local copies of documents while editing until the relevant application is tested on Windows. The [application matrix](WINDOWS_APP_COMPATIBILITY.md) separates source/fixture coverage from real Windows tests.

## Archive Center (beta)

Tele2Drive detects common multipart RAR (`.partNN.rar` and `.rar` + `.r00`), split 7-Zip (`.7z.001`) and split ZIP (`.zNN` + `.zip`, `.zip.001`) naming patterns in the current index. The Archive Center groups the original indexed files for display only; it does not create duplicate files or virtual archive folders. Gaps in visible volume numbering, duplicate/conflicting volume names, and invalid indexed Telegram part references/sizes are surfaced and block extraction; a missing trailing volume or a Telegram message that is no longer available may still only be discovered by the extractor/read path.

Install 7-Zip or WinRAR to use **Extract…**. Tele2Drive launches the installed command-line tool with argument arrays (not through a shell), reads the archive from its mounted drive path, and asks you to select an existing local destination folder. Extracted files go into a unique subfolder inside that destination. This uses the existing WebDAV byte-range path through rclone/WinFsp; the archive input is not copied to a complete local staging file. The separately configurable rclone full-cache mode can cache reads using its existing configured maximum size/age. Extractor support depends on that tool's format/split-volume support. **Test** runs the extractor's integrity check against the mounted archive without extracting files; it reads archive content remotely and may use network data close to the compressed archive size. Jobs can be paused, resumed, or cancelled; cancellation removes the job's partial-output subfolder. Job rows report measured extracted output bytes (after completion), 7-Zip's listed unpacked-size estimate when available, and Telegram bytes fetched for archive-tool requests; repeated reads served from RAM are excluded. Free-space preflight is performed only when the runtime provides a filesystem free-space reading and the extractor listing exposes output sizes. If another simultaneous reader shares an in-flight Telegram chunk, the bytes are attributed to the request that started the fetch. Extractor and remote-read errors are surfaced. Existing destination content is left untouched. Encrypted archive passwords are not forwarded or stored by Tele2Drive. Use current trusted extractor versions and only open archives you trust.

The archive UI requires the drive to be mounted and 7-Zip or WinRAR to be installed. It does not claim cryptographic archive verification: integrity checks remain the archive tool's responsibility, while Tele2Drive's existing SHA-256 verification covers only files that have those recorded checksums.

## Security and privacy

- **Everyone uses their own account.** Channel, index and session stay on the machine and account of whoever is using it.
- **Session encrypted by Windows** (DPAPI, through Electron's `safeStorage`), with a backup copy of the config file. Lost the PC? End the session on your phone under Settings › Devices.
- **Optional file encryption** with your own password: not even Telegram can open the contents.
- **The program never asks for your account password**, only the Telegram code or the two-step password if you have one.
- **No telemetry**, no third-party server in the middle: your PC talks straight to Telegram.
- **Beta:** Tele2Drive is still being tested. Do not use it as the only place for important files. Telegram was not designed as a backup service either: keep a copy of anything irreplaceable in more than one place.

## License and credits

Free to use personally and at work; see [LICENSE](LICENSE) (English) (authoritative). Not affiliated with Telegram.

Modified by **SHASHIKA-M** · Based on **KINETIX-LAB**.

Built with [Electron](https://www.electronjs.org/), [GramJS](https://github.com/gram-js/gramjs) (MIT), [rclone](https://rclone.org/) (MIT) and [WinFsp](https://winfsp.dev/) (GPLv3 with FLOSS exception; see `vendor/LICENSE-winfsp.txt`).
