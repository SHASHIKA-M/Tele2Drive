# Tele2Drive UI screenshots (0.17.0 set, plus the 0.18.0 surfaces described below)

Rendered from the real `renderer/index.html` + `renderer/app.js` + `renderer/style.css`
in headless Chromium with a mocked `window.api` (sample data: 1,284 files · 68.4 GB ·
MTProto route `proxy.example.com:443` · app lock on, 5 min idle · duplicates and versions stored).
Viewport 1280×820 at 2× and downscaled to 1600 px wide. No production code was altered for the shots.

The features added in 0.16.0/0.17.0 and where they show up:

| Feature | Where it is visible |
| --- | --- |
| Ranked fuzzy search | Drive tab → **Search & favorites** (filters + "best match first") |
| Connection route (MTProto / SOCKS5 proxy) | Options → **Connection route** card, the `#dlgProxy` dialog, the route chip on the Drive tab, the sign-in screen |
| App lock (PIN) | Options → **App lock** card, full-screen lock overlay |
| SHA-256 deduplication + file version history | Options → **Duplicates and file versions** card, **History** dialog from any search result |

> **0.18.0 previews are not captured here.** The Files list (breadcrumb + rows with
> Preview/Open/History), the preview pane (image/video/audio/PDF/text/code/Markdown, with the
> honest fallback card for Office and archives) and Archive Center → **Browse** were added in
> 0.18.0. They are described below and exercised by `test/test-previa-conteudo.js`,
> `test/test-previa-url.js` and the wiring checks; new PNGs will be added when a headless
> Chromium with the system NSS libraries is available again in the build environment.

## 0.18.0 surfaces (described, not captured)

- **Files card** — Drive tab, above *Search & favorites*: a `Drive / Docs / …` breadcrumb and one
  row per entry (`📁 name · folder` or `name · size · kind`, buttons **Preview**, **Open**, **History**).
  The list is read from the local index (`listFolder`), so it opens instantly and works offline for
  paths that are indexed.
- **Preview dialog** — `#dlgPreview`: header with the file name, kind, MIME type, size and date, plus
  **Open in the default app**, **History** and **Close**. Body: `<img>`, `<video controls>`,
  `<audio controls>`, `<iframe>` for PDF, an escaped `<pre>` for source/logs/CSV and an escaped
  `<article>` for Markdown. The signed loopback URL (`?pt=<exp>.<sig>`, 10 minutes) is what the
  elements load; a text preview reads at most 512 KB and says so when it truncates.
- **Archive Center → Browse** — member table (`Member / Size / Packed`) built from the 7-Zip `-slt`
  or WinRAR `lb` listing, with encrypted and missing-volume warnings; nothing is extracted.

## 1. Ranked, filterable search — Drive tab

![Ranked search on the Drive tab](01-drive-search.png)

Typo-tolerant ranking: `documnt` still finds `/Docs/final_document_v2.pdf` first.
New: **Show / Size / Changed** dropdowns under the box, an inline query-syntax hint
(`ext:pdf`, `type:folder`, `size>5mb`, `after:2024-01-01`), the match count
("4 match(es), best match first.") and per-row favourite stars.

## 2. Route chip on the Drive tab

![Route chip next to the volume name](02-drive-route-chip.png)

When a proxy is configured, the amber pill under the volume name shows the route in
use (`MTProto · proxy.example.com:443`). With a direct connection the pill is hidden.

## 3. Connection-route dialog

![Connection route dialog](03-connection-route-dialog.png)

Opened from Options (or from the sign-in screen). Pick `Direct / MTProto / SOCKS5`,
paste a `tg://proxy?…` or `socks5://…` link and press **Import link** to fill the form,
then **Test route** before **Save route**. The help text states the limits: an `ee…`
(Fake-TLS) secret needs a TLS wrapper this build does not provide.

## 4. Options — the two new cards

![Connection route and App lock cards in Options](04-options-new-cards.png)

**Connection route**: one line with the saved route, and the *Change connection route…*
button. **App lock**: PIN requirement explained (not disk encryption, no recovery →
delete the `lock` entry from `config.json`), idle timeout selector, "Unmount the drive
while the window is locked", *Save lock options*, *Lock now*, *Change or remove the PIN*.

## 5. Duplicates and file versions — Options

![Duplicates and file versions card](05-options-duplicates.png)

Duplicate detection uses the SHA-256 the integrity check already stores: a second copy of the same
content points at the messages that already exist and is not uploaded twice. The card also sets how
many previous versions to keep and shows how much the stored duplicates and versions occupy.

## 6. Version history dialog

![Version history dialog](06-versions-dialog.png)

Opened with **History** next to any search result. Each row is a previous content of the file with its
size and date; **Restore** brings it back (the current content becomes a version, so it is reversible)
and **Delete** drops it and releases its messages.

## 7. Lock screen

![App lock screen](07-app-lock-screen.png)

Full-window overlay with a numeric keypad. While it is up the app refuses every other
action, and the drive can be unmounted so Windows Explorer cannot read it either.

## 8. Sign-in screen — route before the QR scan

![Sign-in screen with the connection route entry](08-login-route-entry.png)

The *Connection route (proxy)* button and the `Connection route: …` note sit under the
QR card, so a blocked network can be fixed **before** the QR code is scanned.

## Regenerating

The shots come from a throwaway Puppeteer script (`puppeteer-core` + `@sparticuz/chromium`)
that loads `file://…/renderer/index.html`, injects a `window.api` mock and captures the
scenes above. Ask for `docs/ui/capture.mjs` if you want the harness committed to the repo.
