# Android API contract — Tele2Drive 1.0

Status: **contract only.** No Android client ships with this repository. This document is what such a
client would have to implement so that a phone can read and write the *same* account, the *same*
channels and the *same* index as the desktop, with no conversion step and no server of ours in the
middle.

The machine-readable half lives in [`src/contrato-android.js`](../src/contrato-android.js):
`descrever()` returns the whole contract as JSON, `validar(snapshot)` checks a parsed index snapshot
against it, and `resumo()` gives the one-line summary shown in the app. `test/test-contrato-android.js`
fails if this document and the code disagree, so the two cannot drift.

## 1. Why an index and not a filesystem

A drive file is not a Telegram file: it is a *path* in an index plus a list of Telegram messages
("parts") that hold its bytes. Renaming, moving and copying only change the index. A phone that wants
the same drive therefore has to read the index first, and only then talk to messages. Two rules follow:

1. **Never invent a path from a Telegram file name.** Channels created on a phone become folders
   through `meta.pastas`; everything else is discovered from the index.
2. **Never delete a message the index still references** — another path (a duplicate, a version, a
   conflict copy) may point at the same `msgId`.

## 2. Transport

| Layer | What the desktop does today | What an Android client may do |
| --- | --- | --- |
| Telegram | GramJS (MTProto), one session per account | TDLib is fine; what must match is the message layout below |
| Local network | WebDAV on `127.0.0.1` with a per-session bearer token; **opt-in LAN listener** since 1.1.0 (Options › Android and other devices, default port 8484) | A phone can use this today with any WebDAV client: `Bearer <token>` or `Basic base64(user:token)`, plain HTTP on the local network, off by default and back to loopback when switched off or restarted |
| Files | 512 KiB upload parts, up to 2 GB per Telegram message | Same |

### 2.1 LAN WebDAV quick start (works today, no app needed)

1. Desktop: Options › **Android and other devices** → *Allow devices on my network to reach the drive* →
   **Save LAN access**, then **Copy connection details**.
2. Phone: add a WebDAV account with the copied address (`http://192.168.x.x:8484/`), user `tele2drive`
   and the copied password. Solid Explorer, Cx File Explorer, FolderSync, rclone and Windows Explorer all
   work; PROPFIND, GET, HEAD, PUT, DELETE, MKCOL, MOVE and COPY are supported.
3. The password is the session token: it changes when Tele2Drive restarts, and the listener goes back to
   `127.0.0.1` when the switch is turned off.

## 3. The index snapshot

File name: `teledisco-indice.json`. It is uploaded to the account's own channel and pinned; the newest
message with that name wins. Its caption is `💾 index rev <rev>`.

```jsonc
{
  "app": "xerife-teledisco",     // fixed id, validated
  "version": 1,                  // index format version
  "rev": 42,                     // monotonic per device; used to decide whether a pull is needed
  "savedAt": 1766000000000,      // epoch ms
  "nodes": [ /* node */ ],
  "meta": { /* see §6 */ }
}
```

Node shapes:

```jsonc
{ "path": "/", "type": "dir", "mtime": 1766000000000, "ctime": 1766000000000 }
{ "path": "/Docs/report.pdf", "type": "file", "size": 2457600, "mtime": 1766000000000,
  "sha256": "e3b0c442…",                 // optional, but required for dedupe and strong ETags
  "parts": [
    { "msgId": 8812, "size": 524288 },                              // in the account channel
    { "msgId": 91, "size": 524288, "chat": { "type": "channel", "id": 123 } }, // elsewhere
    { "msgId": 8813, "size": 1024, "cx": "…", "mac": "…" }           // encrypted part
  ] }
```

Rules the validator enforces:

* every path is absolute and normalised (`/a/b`, no trailing slash, no `//`);
* no duplicate path;
* the root `"/"` exists;
* a file has at least one part, every part has a positive `msgId` and `size`, no part exceeds the
  Telegram limit;
* the parts add up **exactly** to `size`;
* `sha256`, when present, is 64 lower-case hex characters;
* an encrypted part without `mac` is accepted as legacy but must be reported as *unauthenticated*
  (it is never "verified").

## 4. Reading and writing bytes

* **Read a part**: download the message by `msgId` (and `chat` when set). Range reads are allowed and
  expected — that is how previews, video seeking and icons work.
* **Upload a part**: at most 512 KiB, in the account channel, caption `📁 <path> (part N/M)`; encrypted
  uploads use `🔒 Tele2Drive (encrypted file)` and never leak the path.
* **Publish**: upload a new snapshot, pin it, keep the old one. A client must never edit or delete an
  older snapshot, because another device may still be reading it.

## 5. Deduplication

A file may point at the parts of an existing file when **all three** match: `size`, `sha256` and the
part layout (`size:chat` per part, joined with `|`). Files below 4 MiB are skipped (metadata costs more
than the saving). This is what makes a second copy of a 2 GB movie cost one index entry.

## 6. `meta` keys

| Key | Meaning |
| --- | --- |
| `pastas` | folder ↔ private-channel map; a folder made on the drive becomes a channel, a channel made on the phone becomes a folder |
| `sync` | import sources, schedule, last pull per device |
| `syncConflicts` | `{ original, copy, detectedAt }` — see §8 |
| `tombstones` | deletions that must not come back when an older snapshot arrives |
| `versoes` | bounded version history; versions only reference messages |
| `recycleBin` | deleted entries with original path and removal time |
| `cifra` | the **wrapped** master key (`{v, id, sal, iv, chave, tag, at}`), never the raw key |
| `backup` | last folder-backup manifest (`size` / `mtime` / `sha256` per path) |

## 7. Encryption

* AES-256-CTR, one 16-byte IV per part, plus an HMAC-SHA256 of the ciphertext stored as
  `part.mac` (base64url, 32 bytes). The MAC key is derived from the master key with HKDF-SHA256.
* The master key is 32 random bytes, stored only wrapped: scrypt(password) → AES-256-GCM over the key,
  in `meta.cifra`. `cifra.idChave(key)` is the fingerprint shown in Options.
* A client that cannot decrypt must say so; serving ciphertext as content is a bug.
* Files from before 0.17.0 have no `mac`: report them as unauthenticated, never as verified.

## 8. Conflicts

When two devices change the same path since the last shared snapshot, the merge keeps both: the winner
keeps the original path and the other becomes

```
<stem> (sync conflict <8 hex>)[ <n>]<ext>
```

with an entry in `meta.syncConflicts`. The three settlements are `manter-original`, `usar-copia` and
`manter-ambos`; `usar-copia` turns the replaced content into a version when versions are on, so it is
reversible.

## 9. Capabilities

**Required of any client:** list nodes, download a part, upload a part (≤ 512 KiB), read and publish
the index snapshot.

**Optional:** SHA-256 (enables dedupe and strong ETags), encryption, versions, conflict handling,
backup manifests, previews.

**Forbidden:** changing the meaning of an existing index key, writing a node without parts, publishing
an index without `rev`.

## 10. What is deliberately *not* in this contract

* No HTTP API of ours, no account server, no hosted metadata: the phone talks to Telegram (and
  optionally to the desktop over the LAN).
* No push notifications, no background sync schedule, no Android UI specification — those are client
  decisions, not format decisions.
* No promise that a phone can mount a drive letter; that is Windows-specific (WinFsp).

## 11. Using the contract from the desktop

The **Android API contract** card in the Recovery tab shows the summary, exports the whole description
with *Save contract JSON…* (`androidContract` → `tele2drive-android-contract.json`) and validates any
index snapshot with *Check an index snapshot…* (`validarIndice`) (`validateIndex` / the same function behind
*Recovery → Verify integrity*). Running the validator on a snapshot before handing a phone an account
is the quickest way to see that both sides agree.
