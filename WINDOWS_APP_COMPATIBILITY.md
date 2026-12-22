# Windows application compatibility matrix

**Test environment for this phase:** Linux sandbox; no WinFsp or Windows desktop applications are available. Therefore every real-application result below is **Untested**. Code inspection and HTTP fixtures are not application compatibility tests. For every listed application, remote open, arbitrary offsets/seeking, repeated and concurrent reads, metadata, temp/lock files, safe edit/replace behavior, and network interruption/recovery remain untested; row-specific checks add format/player concerns.

| Application | Status | Code-inspection coverage (not an app test) | Required Windows checks not performed |
|---|---|---|---|
| Windows File Explorer | Untested | rclone/WinFsp mount path, WebDAV PROPFIND/HEAD/GET/PUT/MOVE/DELETE/MKCOL, range GETs and folder enumeration exist. | Open/properties, copy, rename, replace, delete, multiple handles, shell thumbnails, network loss and unmount with handles. |
| WinRAR | Untested | Existing Archive Center launches the installed CLI against mounted paths; optional integration test skipped (tool absent). | Open/browse, random seeks, multipart listing/test/extract on Telegram volumes, cancellation and recovery. |
| 7-Zip | Untested | Existing Archive Center launches the CLI against mounted paths; optional integration test skipped (tool absent). | Browse, random seeks, multipart integrity/extraction and remote-read/no-staging measurements. |
| VLC Media Player | Untested | Video files are exposed as ordinary WebDAV files with byte ranges and common video MIME types; subtitle sidecars remain separate neighboring files. | Start time, seeks, repeated/changing ranges, subtitles, audio/video metadata, concurrent reads, buffering and interruption recovery. |
| MPV | Untested | Same byte-range path; no player-specific protocol or custom player is added. | Start/seek/cache behavior, concurrent reads, playback continuation and recovery. |
| Windows Media Player / other player | Untested | Same WebDAV read path and extension-based MIME types. | Container/codec-specific open, seek, metadata, temporary files and network recovery. |
| Adobe Acrobat Reader / other PDF reader | Untested | PDF MIME type, HEAD/PROPFIND metadata, single-range reads, conditional validators and existing start/end preview caching. | Linearized and non-linearized PDF open, arbitrary object/xref reads, repeated access and offline/recovery behavior. |
| Microsoft Word | Untested | DOC/DOCX MIME types and WebDAV PUT/MOVE/LOCK endpoints exist. LOCK is only a compatibility placeholder and is not a persisted/enforced lock. | Open/save-as, lock token behavior, owner/temporary files, replace/rename semantics, concurrent editors and recovery. Remote editing is not certified safe. |
| Microsoft Excel | Untested | XLS/XLSX MIME types and the same WebDAV write endpoints exist. LOCK is not a real lock. | Workbook open/save/replace, lock/temp files, concurrent access, formula recalculation and recovery. Remote editing is not certified safe. |
| Windows Photos / other image viewer | Untested | Common JPEG/PNG/GIF/WebP/BMP/TIFF MIME types, WebDAV ranges, existing thumbnail/preview cache and image prefetch. | Large image seeking, metadata/thumbnail access, repeated opens, cache eviction and interrupted reads. |

## HTTP-fixture coverage added in Phase 3

The automated WebDAV fixture covers arbitrary single ranges across multipart parts, suffix ranges, concurrent GETs, HEAD without Telegram reads, PROPFIND content size/type/mtime/ETag, If-None-Match/If-Modified-Since, If-Range fallback, request-level media range telemetry, and deferring Telegram message deletion until active read requests close. It does not emulate WinFsp handles, actual Windows share modes, an application playback pipeline, codec/container behavior, or the Windows WebClient fallback.

## Status definitions

- **Passed:** the named application completed the stated acceptance tests in a real Windows/WinFsp environment.
- **Partially supported:** a real app was tested and specific workflows passed while others failed or remain unsafe.
- **Unsupported:** a real test or explicit implementation constraint establishes that the workflow is unavailable.
- **Untested:** no real Windows application test was run. Source inspection and HTTP fixtures do not upgrade this status.
