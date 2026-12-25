# Tele2Drive 0.16.0 — UI screenshots

Rendered from the real `renderer/index.html` + `renderer/app.js` + `renderer/style.css`
in headless Chromium with a mocked `window.api` (sample data: 1,284 files · 68.4 GB ·
MTProto route `proxy.example.com:443` · app lock on, 5 min idle). Viewport 1280×820 at
2× and downscaled to 1600 px wide. No production code was altered for the shots.

The three features added in 0.16.0 and where they show up:

| Feature | Where it is visible |
| --- | --- |
| Connection route (MTProto / SOCKS5 proxy) | Options → **Connection route** card, the `#dlgProxy` dialog, the route chip on the Drive tab, the sign-in screen |
| App lock (PIN) | Options → **App lock** card, full-screen lock overlay |
| Ranked fuzzy search | Drive tab → **Search & favorites** (filters + "best match first") |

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

## 5. Lock screen

![App lock screen](05-app-lock-screen.png)

Full-window overlay with a numeric keypad. While it is up the app refuses every other
action, and the drive can be unmounted so Windows Explorer cannot read it either.

## 6. Sign-in screen — route before the QR scan

![Sign-in screen with the connection route entry](06-login-route-entry.png)

The *Connection route (proxy)* button and the `Connection route: …` note sit under the
QR card, so a blocked network can be fixed **before** the QR code is scanned.

## Regenerating

The shots come from a throwaway Puppeteer script (`puppeteer-core` + `@sparticuz/chromium`)
that loads `file://…/renderer/index.html`, injects a `window.api` mock and captures the
scenes above. Ask for `docs/ui/capture.mjs` if you want the harness committed to the repo.
