package com.shashika.tele2drive.android.drive;

import com.shashika.tele2drive.android.security.FileKeyVault;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** Read/write adapter for the existing teledisco-indice.json schema. Unknown fields are retained. */
public final class DriveIndex {
    private final Map<String, DriveItem> byPath;
    private final JSONObject sourceRoot;
    private final JSONObject metadata;
    public final long mainChannelLastId;
    public final int revision;

    private DriveIndex(Map<String, DriveItem> byPath, JSONObject sourceRoot, JSONObject metadata,
                       long mainChannelLastId, int revision) {
        this.byPath = Collections.unmodifiableMap(new LinkedHashMap<>(byPath));
        this.sourceRoot = DriveItem.copy(sourceRoot);
        this.metadata = DriveItem.copy(metadata);
        this.mainChannelLastId = Math.max(0, mainChannelLastId);
        this.revision = Math.max(0, revision);
    }

    public static DriveIndex parse(String json) throws JSONException {
        JSONObject root = new JSONObject(json);
        JSONArray nodes = root.optJSONArray("nodes");
        if (nodes == null) throw new JSONException("Index has no nodes array");
        if (nodes.length() > 250000) throw new JSONException("Index has too many entries");
        Object metaValue = root.opt("meta");
        if (metaValue != null && metaValue != JSONObject.NULL && !(metaValue instanceof JSONObject)) {
            throw new JSONException("Index metadata must be an object");
        }
        Map<String, DriveItem> entries = new LinkedHashMap<>();
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject node = nodes.optJSONObject(i);
            if (node == null) throw new JSONException("Index entry must be an object");
            Object pathValue = node.opt("path");
            if (!(pathValue instanceof String)) throw new JSONException("Index entry has no valid path");
            String path = normalizePath((String) pathValue);
            String type = node.optString("type", "");
            if (!type.equals("dir") && !type.equals("file")) {
                throw new JSONException("Index entry has an unsupported type: " + path);
            }
            if (path.equals("/")) {
                if (!type.equals("dir")) throw new JSONException("Index root must be a directory");
                continue;
            }
            String name = path.substring(path.lastIndexOf('/') + 1);
            boolean directory = type.equals("dir");
            long size = directory ? 0 : readLong(node, "size", 0, true);
            List<DriveItem.Part> parts = directory ? Collections.emptyList() : readParts(node.optJSONArray("parts"));
            String hash = node.optString("sha256", null);
            if (hash != null && !hash.matches("(?i)[a-f0-9]{64}")) hash = null;
            DriveItem item = new DriveItem(path, name, directory, size,
                    node.optLong("mtime", 0), node.optLong("ctime", node.optLong("mtime", 0)),
                    hash, parts, node);
            String key = path.toLowerCase(Locale.ROOT);
            if (entries.put(key, item) != null) throw new JSONException("Duplicate case-insensitive path: " + path);
        }
        JSONObject meta = root.optJSONObject("meta");
        if (meta == null) meta = new JSONObject();
        return new DriveIndex(entries, root, meta, meta.optLong("mainChannelLastId", 0), root.optInt("rev", 0));
    }

    public DriveItem get(String path) {
        String normalized = normalizePath(path);
        if (normalized.equals("/")) return new DriveItem("/", "Tele2Drive", true, 0, 0, 0, null, Collections.emptyList(), null);
        return byPath.get(normalized.toLowerCase(Locale.ROOT));
    }

    public List<DriveItem> children(String parentPath) {
        String parent = normalizePath(parentPath);
        List<DriveItem> result = new ArrayList<>();
        for (DriveItem item : byPath.values()) if (parentOf(item.path).equalsIgnoreCase(parent)) result.add(item);
        result.sort(Comparator.comparing((DriveItem item) -> !item.directory)
                .thenComparing(item -> item.name.toLowerCase(Locale.ROOT)).thenComparing(item -> item.name));
        return Collections.unmodifiableList(result);
    }

    public int size() { return byPath.size(); }
    public List<DriveItem> allItems() { return Collections.unmodifiableList(new ArrayList<>(byPath.values())); }
    public JSONObject metadata() { return DriveItem.copy(metadata); }

    public JSONArray recycleBin() {
        JSONArray source = metadata.optJSONArray("recycleBin");
        JSONArray copy = new JSONArray();
        if (source != null) for (int i = 0; i < source.length(); i++) {
            JSONObject item = source.optJSONObject(i);
            if (item != null) copy.put(DriveItem.copy(item));
        }
        return copy;
    }

    public RecycleResult moveToRecycleBin(String path) throws JSONException {
        String normalized = normalizePath(path);
        if (normalized.equals("/")) throw new IllegalArgumentException("The drive root cannot be moved to the Recycle Bin.");
        DriveItem selected = get(normalized);
        if (selected == null) throw new IllegalArgumentException("That item is no longer in the drive.");
        List<DriveItem> removed = new ArrayList<>();
        String prefix = selected.path + "/";
        for (DriveItem item : byPath.values()) if (item.path.equalsIgnoreCase(selected.path)
                || (selected.directory && item.path.regionMatches(true, 0, prefix, 0, prefix.length()))) removed.add(item);
        JSONArray nodes = new JSONArray();
        for (DriveItem item : removed) nodes.put(itemToJson(item));
        String id = java.util.UUID.randomUUID().toString();
        long now = System.currentTimeMillis();
        JSONObject entry = new JSONObject().put("id", id).put("path", selected.path)
                .put("deletedAt", now).put("preserve", false).put("nodes", nodes);
        JSONObject meta = metadata();
        JSONArray bin = recycleBin();
        bin.put(entry);
        meta.put("recycleBin", bin);
        JSONObject tombstones = meta.optJSONObject("tombstones");
        if (tombstones == null) tombstones = new JSONObject();
        for (DriveItem item : removed) tombstones.put(item.path.toLowerCase(Locale.ROOT), now);
        meta.put("tombstones", tombstones);
        Map<String, DriveItem> remaining = new LinkedHashMap<>(byPath);
        for (DriveItem item : removed) remaining.remove(item.path.toLowerCase(Locale.ROOT));
        return new RecycleResult(copyWith(remaining, meta, mainChannelLastId, revision + 1), id);
    }

    public DriveIndex restoreFromRecycleBin(String id) throws JSONException {
        if (id == null || id.isEmpty()) throw new IllegalArgumentException("Missing Recycle Bin item ID.");
        JSONArray bin = recycleBin();
        int found = -1;
        JSONObject entry = null;
        for (int i = 0; i < bin.length(); i++) {
            JSONObject candidate = bin.optJSONObject(i);
            if (candidate != null && id.equals(candidate.optString("id"))) { found = i; entry = candidate; break; }
        }
        if (found < 0 || entry == null) throw new IllegalArgumentException("That Recycle Bin item is no longer available.");
        String originalPath = normalizePath(entry.optString("path", ""));
        String rootPath = uniquePath(originalPath, byPath);
        long restoredAt = Math.max(System.currentTimeMillis(), entry.optLong("deletedAt", 0) + 1);
        JSONArray nodes = entry.optJSONArray("nodes");
        if (nodes == null || nodes.length() == 0) throw new JSONException("Recycle Bin entry has no recoverable file data.");
        List<JSONObject> ordered = new ArrayList<>();
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject node = nodes.optJSONObject(i);
            if (node != null) ordered.add(DriveItem.copy(node));
        }
        ordered.sort(Comparator.comparingInt(node -> node.optString("path", "").length()));
        Map<String, String> remapped = new LinkedHashMap<>();
        Map<String, DriveItem> restored = new LinkedHashMap<>(byPath);
        JSONObject meta = metadata();
        JSONObject tombstones = meta.optJSONObject("tombstones");
        for (JSONObject node : ordered) {
            String oldPath = normalizePath(node.optString("path", ""));
            String target;
            if (oldPath.equalsIgnoreCase(originalPath)) target = rootPath;
            else {
                String parent = remapped.get(parentOf(oldPath).toLowerCase(Locale.ROOT));
                if (parent == null) parent = rootPath;
                target = uniquePath(parent + "/" + oldPath.substring(oldPath.lastIndexOf('/') + 1), restored);
            }
            long originalModifiedAt = node.optLong("mtime", 0);
            long createdAt = node.optLong("ctime", originalModifiedAt);
            long restoredModifiedAt = Math.max(restoredAt, originalModifiedAt);
            node.put("path", target);
            node.put("mtime", restoredModifiedAt);
            if (tombstones != null) tombstones.remove(target.toLowerCase(Locale.ROOT));
            String type = node.optString("type", "file");
            boolean directory = type.equals("dir");
            List<DriveItem.Part> parts = directory ? Collections.emptyList() : readParts(node.optJSONArray("parts"));
            String hash = node.optString("sha256", null);
            if (hash != null && !hash.matches("(?i)[a-f0-9]{64}")) hash = null;
            DriveItem restoredItem = new DriveItem(target, target.substring(target.lastIndexOf('/') + 1), directory,
                    node.optLong("size", 0), restoredModifiedAt, createdAt, hash, parts, node);
            restored.put(target.toLowerCase(Locale.ROOT), restoredItem);
            remapped.put(oldPath.toLowerCase(Locale.ROOT), target);
        }
        bin.remove(found);
        if (bin.length() > 0) meta.put("recycleBin", bin); else meta.remove("recycleBin");
        if (tombstones != null && tombstones.length() == 0) meta.remove("tombstones");
        JSONObject removed = meta.optJSONObject("recycleBinRemoved");
        if (removed == null) removed = new JSONObject();
        removed.put(id, System.currentTimeMillis());
        meta.put("recycleBinRemoved", removed);
        return copyWith(restored, meta, mainChannelLastId, revision + 1);
    }

    public static final class RecycleResult {
        public final DriveIndex index;
        public final String id;
        private RecycleResult(DriveIndex index, String id) { this.index = index; this.id = id; }
    }

    private static String uniquePath(String path, Map<String, DriveItem> entries) {
        if (!entries.containsKey(path.toLowerCase(Locale.ROOT))) return path;
        int dot = path.lastIndexOf('.');
        int slash = path.lastIndexOf('/');
        String ext = dot > slash ? path.substring(dot) : "";
        String stem = ext.isEmpty() ? path : path.substring(0, dot);
        for (int suffix = 2; ; suffix++) {
            String next = stem + " (" + suffix + ")" + ext;
            if (!entries.containsKey(next.toLowerCase(Locale.ROOT))) return next;
        }
    }

    public FileKeyVault encryptionVault() throws JSONException { return FileKeyVault.fromJson(metadata.optJSONObject("cifra")); }
    public boolean hasEncryptedFiles() {
        for (DriveItem item : byPath.values()) for (DriveItem.Part part : item.parts) if (part.cipherIv != null) return true;
        return false;
    }
    public boolean containsMainMessage(long messageId) {
        for (DriveItem item : byPath.values()) for (DriveItem.Part part : item.parts)
            if (part.messageId == messageId && (part.channelType == null || part.channelType.isEmpty())) return true;
        return false;
    }
    public DriveItem byMessageId(long messageId) {
        for (DriveItem item : byPath.values()) for (DriveItem.Part part : item.parts)
            if (part.messageId == messageId && (part.channelType == null || part.channelType.isEmpty())) return item;
        return null;
    }

    public static DriveIndex empty() {
        try {
            JSONObject root = new JSONObject().put("app", "xerife-teledisco").put("version", 1).put("rev", 0);
            return new DriveIndex(Collections.emptyMap(), root, new JSONObject(), 0, 0);
        } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    public DriveIndex advanceMainChannelCursor(long messageId) {
        long next = Math.max(mainChannelLastId, messageId);
        if (next == mainChannelLastId) return this;
        JSONObject meta = metadata();
        try { meta.put("mainChannelLastId", next); }
        catch (JSONException impossible) { throw new IllegalStateException(impossible); }
        return copyWith(byPath, meta, next, revision + 1);
    }

    /** Advances the high-water cursor only after a complete backfill scan. */
    DriveIndex advanceMainChannelCursorAfterScan(long messageId, boolean scanComplete) {
        return scanComplete ? advanceMainChannelCursor(messageId) : this;
    }

    public DriveIndex withEncryptionVault(FileKeyVault vault) throws JSONException {
        JSONObject meta = metadata();
        meta.put("cifra", vault == null ? JSONObject.NULL : vault.toJson());
        if (vault == null) meta.remove("cifra");
        return copyWith(byPath, meta, mainChannelLastId, revision + 1);
    }

    public DriveIndex withMainChannelFile(String fileName, long messageId, long size, long modifiedAt) {
        return withMainChannelFile(fileName, messageId, size, modifiedAt, null, null);
    }
    public DriveIndex withMainChannelFile(String fileName, long messageId, long size, long modifiedAt, String cipherIv) {
        return withMainChannelFile(fileName, messageId, size, modifiedAt, cipherIv, null);
    }
    public DriveIndex withMainChannelFile(String fileName, long messageId, long size, long modifiedAt, String cipherIv, String sha256) {
        return withMainChannelFile(fileName, messageId, size, modifiedAt, cipherIv, sha256, true, true);
    }

    DriveIndex withMainChannelFile(String fileName, long messageId, long size, long modifiedAt,
                                   String cipherIv, String sha256, boolean advanceCursor) {
        return withMainChannelFile(fileName, messageId, size, modifiedAt, cipherIv, sha256, advanceCursor, true);
    }

    /** Backfill must not turn an old Telegram message into a newer explicit recreation. */
    DriveIndex withMainChannelFileForBackfill(String fileName, long messageId, long size, long modifiedAt) {
        return withMainChannelFile(fileName, messageId, size, modifiedAt, null, null, false, false);
    }

    /** Adds an upload without skipping messages that may arrive after the last completed scan. */
    DriveIndex withMainChannelFileForUpload(String fileName, long messageId, long size, long modifiedAt,
                                            String cipherIv, String sha256) {
        return withMainChannelFile(fileName, messageId, size, modifiedAt, cipherIv, sha256, false, true);
    }

    private DriveIndex withMainChannelFile(String fileName, long messageId, long size, long modifiedAt,
                                           String cipherIv, String sha256, boolean advanceCursor, boolean clearTombstone) {
        String safe = safeFileName(fileName, messageId);
        String candidate = "/" + safe;
        String key = candidate.toLowerCase(Locale.ROOT);
        if (byPath.containsKey(key)) {
            int dot = safe.lastIndexOf('.');
            String stem = dot > 0 ? safe.substring(0, dot) : safe;
            String ext = dot > 0 ? safe.substring(dot) : "";
            int suffix = 2;
            do { candidate = "/" + stem + " (" + suffix++ + ")" + ext; key = candidate.toLowerCase(Locale.ROOT); }
            while (byPath.containsKey(key));
        }
        try {
            JSONObject partJson = new JSONObject().put("msgId", messageId).put("size", Math.max(0, size));
            if (cipherIv != null) partJson.put("cx", cipherIv);
            List<DriveItem.Part> parts = Collections.singletonList(readPart(partJson));
            JSONObject node = new JSONObject().put("path", candidate).put("type", "file").put("size", Math.max(0, size))
                    .put("mtime", Math.max(0, modifiedAt)).put("ctime", Math.max(0, modifiedAt)).put("parts", new JSONArray().put(partJson));
            String validHash = sha256 != null && sha256.matches("(?i)[a-f0-9]{64}") ? sha256.toLowerCase(Locale.ROOT) : null;
            if (validHash != null) node.put("sha256", validHash);
            DriveItem item = new DriveItem(candidate, candidate.substring(1), false, size, modifiedAt, modifiedAt, validHash, parts, node);
            Map<String, DriveItem> copy = new LinkedHashMap<>(byPath);
            copy.put(key, item);
            long cursor = advanceCursor ? Math.max(mainChannelLastId, messageId) : mainChannelLastId;
            JSONObject meta = metadata();
            JSONObject tombs = meta.optJSONObject("tombstones");
            if (clearTombstone) {
                if (tombs != null) {
                    tombs.remove(key);
                    if (tombs.length() == 0) meta.remove("tombstones");
                }
            } else if (tombs != null) {
                long tombAt = tombs.optLong(key, 0);
                long itemTime = Math.max(0, modifiedAt);
                if (tombAt > 0 && tombAt >= itemTime) return this;
                if (tombAt > 0) {
                    tombs.remove(key);
                    if (tombs.length() == 0) meta.remove("tombstones");
                }
            }
            return copyWith(copy, meta, cursor, revision + 1);
        } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
    }

    public static DriveIndex mergeSnapshots(DriveIndex local, DriveIndex remote) {
        if (local == null) return remote == null ? empty() : remote;
        if (remote == null) return local;
        Map<String, DriveItem> merged = new LinkedHashMap<>(remote.byPath);
        Set<Long> remoteMainMessages = mainMessageIds(remote.byPath.values());
        JSONObject remoteTombs = remote.metadata.optJSONObject("tombstones");
        boolean changed = false;
        for (Map.Entry<String, DriveItem> entry : local.byPath.entrySet()) {
            DriveItem localItem = entry.getValue();
            DriveItem remoteItem = merged.get(entry.getKey());
            if (remoteItem == null) {
                long tombAt = remoteTombs == null ? 0 : remoteTombs.optLong(entry.getKey(), 0);
                if (tombAt > 0 && tombAt >= Math.max(localItem.modifiedAt, localItem.createdAt)) continue;
                boolean duplicate = false;
                for (DriveItem.Part part : localItem.parts) if (remoteMainMessages.contains(part.messageId)
                        && (part.channelType == null || part.channelType.isEmpty())) { duplicate = true; break; }
                if (!duplicate) { merged.put(entry.getKey(), localItem); changed = true; }
            } else if (newer(localItem, remoteItem)) {
                merged.put(entry.getKey(), localItem);
                changed = true;
            }
        }
        JSONObject meta = mergeMetadata(local.metadata, remote.metadata);
        JSONObject mergedTombs = meta.optJSONObject("tombstones");
        if (mergedTombs != null) {
            for (Map.Entry<String, DriveItem> entry : new ArrayList<>(merged.entrySet())) {
                String key = entry.getKey();
                DriveItem item = entry.getValue();
                long tombAt = mergedTombs.optLong(key, 0);
                if (tombAt <= 0) continue;
                long itemTime = Math.max(item.modifiedAt, item.createdAt);
                if (tombAt >= itemTime) {
                    merged.remove(key);
                    changed = true;
                } else {
                    // A newer recreation wins over an older tombstone; do not resurrect it on the next merge.
                    mergedTombs.remove(key);
                    changed = true;
                }
            }
            if (mergedTombs.length() == 0) meta.remove("tombstones");
            else {
                try { meta.put("tombstones", mergedTombs); } catch (JSONException ignored) { }
            }
        }
        long cursor = Math.max(local.mainChannelLastId, remote.mainChannelLastId);
        int rev = Math.max(local.revision, remote.revision) + (changed ? 1 : 0);
        JSONObject root = remote.revision >= local.revision ? remote.sourceRoot : local.sourceRoot;
        return new DriveIndex(merged, root, meta, cursor, rev);
    }

    public String toJsonString() throws JSONException { return toJson().toString(); }
    public JSONObject toJson() throws JSONException {
        JSONObject root = DriveItem.copy(sourceRoot);
        if (root == null) root = new JSONObject();
        JSONArray nodes = new JSONArray();
        boolean hasRoot = false;
        JSONArray originalNodes = sourceRoot == null ? null : sourceRoot.optJSONArray("nodes");
        if (originalNodes != null) for (int i = 0; i < originalNodes.length(); i++) {
            JSONObject original = originalNodes.optJSONObject(i);
            if (original != null && "/".equals(original.optString("path"))) { nodes.put(DriveItem.copy(original)); hasRoot = true; break; }
        }
        if (!hasRoot) {
            long now = System.currentTimeMillis();
            nodes.put(new JSONObject().put("path", "/").put("type", "dir").put("mtime", now).put("ctime", now));
        }
        for (DriveItem item : byPath.values()) nodes.put(itemToJson(item));
        root.put("app", root.optString("app", "xerife-teledisco"));
        root.put("version", root.optInt("version", 1));
        root.put("rev", revision);
        root.put("savedAt", System.currentTimeMillis());
        root.put("nodes", nodes);
        JSONObject meta = metadata();
        if (mainChannelLastId > 0) meta.put("mainChannelLastId", mainChannelLastId);
        root.put("meta", meta);
        return root;
    }

    public static String safeFileName(String fileName, long messageId) {
        String raw = fileName == null ? "" : fileName.replaceAll("[<>:\"/\\\\|?*\\x00-\\x1f]", "_").replaceAll("\\s+", " ").trim().replaceAll("[. ]+$", "");
        if (raw.isEmpty() || raw.equals(".") || raw.equals("..")) raw = "file_" + messageId;
        if (raw.matches("(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\\..*)?$")) raw = "_" + raw;
        if (raw.length() > 150) {
            int dot = raw.lastIndexOf('.');
            String ext = dot > 0 && raw.length() - dot <= 12 ? raw.substring(dot) : "";
            raw = raw.substring(0, 150 - ext.length()) + ext;
        }
        return raw;
    }

    private DriveIndex copyWith(Map<String, DriveItem> entries, JSONObject meta, long cursor, int revision) {
        return new DriveIndex(entries, sourceRoot, meta, cursor, revision);
    }

    private JSONObject itemToJson(DriveItem item) throws JSONException {
        JSONObject node = DriveItem.copy(item.sourceJson);
        if (node == null) node = new JSONObject();
        node.put("path", item.path); node.put("type", item.directory ? "dir" : "file");
        if (!item.directory) {
            node.put("size", item.size); node.put("mtime", item.modifiedAt);
            if (item.createdAt > 0) node.put("ctime", item.createdAt);
            if (item.sha256 != null) node.put("sha256", item.sha256); else node.remove("sha256");
            JSONArray parts = new JSONArray();
            for (DriveItem.Part part : item.parts) parts.put(partToJson(part));
            node.put("parts", parts);
        }
        return node;
    }

    private JSONObject partToJson(DriveItem.Part part) throws JSONException {
        JSONObject value = DriveItem.copy(part.sourceJson);
        if (value == null) value = new JSONObject();
        value.put("msgId", part.messageId); value.put("size", part.size);
        if (part.cipherIv != null) value.put("cx", part.cipherIv); else value.remove("cx");
        if (part.thumb != null) value.put("thumb", part.thumb);
        if (part.owned) value.put("dono", true);
        if (part.channelType != null && part.channelId != null) {
            JSONObject chat = value.optJSONObject("chat"); if (chat == null) chat = new JSONObject();
            chat.put("type", part.channelType); chat.put("id", part.channelId); value.put("chat", chat);
        }
        return value;
    }

    private static List<DriveItem.Part> readParts(JSONArray parts) throws JSONException {
        if (parts == null) throw new JSONException("File entry has no parts array");
        List<DriveItem.Part> result = new ArrayList<>();
        for (int i = 0; i < parts.length(); i++) {
            JSONObject part = parts.optJSONObject(i);
            if (part == null) throw new JSONException("Telegram part must be an object");
            readLong(part, "msgId", 1, true);
            readLong(part, "size", 0, true);
            result.add(readPart(part));
        }
        return result;
    }

    private static long readLong(JSONObject object, String name, long minimum, boolean required) throws JSONException {
        if (!object.has(name) || object.isNull(name)) {
            if (required) throw new JSONException("Missing numeric field: " + name);
            return 0;
        }
        Object value = object.opt(name);
        if (!(value instanceof Number)) throw new JSONException("Invalid numeric field: " + name);
        double numeric = ((Number) value).doubleValue();
        if (!Double.isFinite(numeric) || numeric < minimum || numeric > Long.MAX_VALUE || numeric != Math.rint(numeric)) {
            throw new JSONException("Invalid numeric field: " + name);
        }
        return ((Number) value).longValue();
    }

    private static DriveItem.Part readPart(JSONObject part) {
        JSONObject chat = part.optJSONObject("chat");
        String cipherIv = part.optString("cx", null);
        if (cipherIv != null && cipherIv.isEmpty()) cipherIv = null;
        return new DriveItem.Part(part.optLong("msgId", -1), part.optLong("size", 0),
                chat == null ? null : chat.optString("type", null), chat == null ? null : chat.optString("id", null),
                part.optString("thumb", null), cipherIv, part.optBoolean("dono", false), part);
    }

    private static Set<Long> mainMessageIds(Iterable<DriveItem> items) {
        Set<Long> ids = new LinkedHashSet<>();
        for (DriveItem item : items) for (DriveItem.Part part : item.parts)
            if (part.channelType == null || part.channelType.isEmpty()) ids.add(part.messageId);
        return ids;
    }
    private static boolean newer(DriveItem left, DriveItem right) {
        if (left.modifiedAt != right.modifiedAt) return left.modifiedAt > right.modifiedAt;
        if (left.createdAt != right.createdAt) return left.createdAt > right.createdAt;
        return left.size > right.size;
    }
    private static JSONObject mergeMetadata(JSONObject local, JSONObject remote) {
        JSONObject result = DriveItem.copy(remote);
        if (result == null) result = new JSONObject();
        if (local != null) {
            JSONArray names = local.names();
            if (names != null) for (int i = 0; i < names.length(); i++) {
                String key = names.optString(i);
                if (!result.has(key)) try { result.put(key, local.get(key)); } catch (JSONException ignored) { }
            }
        }
        mergeSyncMetadata(result, local, remote);
        mergePastasMetadata(result, local, remote);
        mergeRecycleBinMetadata(result, local, remote);
        long cursor = Math.max(local == null ? 0 : local.optLong("mainChannelLastId", 0), remote == null ? 0 : remote.optLong("mainChannelLastId", 0));
        try { if (cursor > 0) result.put("mainChannelLastId", cursor); } catch (JSONException ignored) { }
        JSONObject tombs = new JSONObject();
        mergeTombstones(tombs, local == null ? null : local.optJSONObject("tombstones"));
        mergeTombstones(tombs, remote == null ? null : remote.optJSONObject("tombstones"));
        if (tombs.length() > 0) try { result.put("tombstones", tombs); } catch (JSONException ignored) { }
        JSONObject localVault = local == null ? null : local.optJSONObject("cifra");
        JSONObject remoteVault = remote == null ? null : remote.optJSONObject("cifra");
        if (localVault != null && (remoteVault == null || localVault.optLong("at", 0) >= remoteVault.optLong("at", 0)))
            try { result.put("cifra", DriveItem.copy(localVault)); } catch (JSONException ignored) { }
        return result;
    }
    private static void mergeSyncMetadata(JSONObject result, JSONObject local, JSONObject remote) {
        JSONObject localSync = local == null ? null : local.optJSONObject("sync");
        JSONObject remoteSync = remote == null ? null : remote.optJSONObject("sync");
        if (localSync == null && remoteSync == null) return;
        JSONObject sync = DriveItem.copy(remoteSync);
        if (sync == null) sync = new JSONObject();
        if (localSync != null) {
            JSONArray names = localSync.names();
            if (names != null) for (int i = 0; i < names.length(); i++) {
                String key = names.optString(i);
                if (!"chats".equals(key)) try { sync.put(key, localSync.get(key)); } catch (JSONException ignored) { }
            }
        }

        JSONObject localChats = localSync == null ? null : localSync.optJSONObject("chats");
        JSONObject remoteChats = remoteSync == null ? null : remoteSync.optJSONObject("chats");
        if (localChats != null || remoteChats != null) {
            Set<String> keys = new LinkedHashSet<>();
            addObjectKeys(keys, localChats);
            addObjectKeys(keys, remoteChats);
            JSONObject chats = new JSONObject();
            for (String key : keys) {
                JSONObject localChat = localChats == null ? null : localChats.optJSONObject(key);
                JSONObject remoteChat = remoteChats == null ? null : remoteChats.optJSONObject(key);
                JSONObject selected;
                if (localChat == null) selected = DriveItem.copy(remoteChat);
                else if (remoteChat == null) selected = DriveItem.copy(localChat);
                else selected = DriveItem.copy(localChat.optLong("at", 0) >= remoteChat.optLong("at", 0)
                        ? localChat : remoteChat);
                if (selected == null) selected = new JSONObject();
                long lastId = Math.max(localChat == null ? 0 : localChat.optLong("lastId", 0),
                        remoteChat == null ? 0 : remoteChat.optLong("lastId", 0));
                try {
                    selected.put("lastId", lastId);
                    chats.put(key, selected);
                } catch (JSONException ignored) { }
            }
            try {
                if (chats.length() > 0) sync.put("chats", chats); else sync.remove("chats");
            } catch (JSONException ignored) { }
        }
        try {
            if (sync.length() > 0) result.put("sync", sync); else result.remove("sync");
        } catch (JSONException ignored) { }
    }

    private static void addObjectKeys(Set<String> keys, JSONObject object) {
        if (object == null) return;
        JSONArray names = object.names();
        if (names != null) for (int i = 0; i < names.length(); i++) keys.add(names.optString(i));
    }

    private static void mergePastasMetadata(JSONObject result, JSONObject local, JSONObject remote) {
        JSONObject localPastas = local == null ? null : local.optJSONObject("pastas");
        JSONObject remotePastas = remote == null ? null : remote.optJSONObject("pastas");
        if (localPastas == null && remotePastas == null) return;
        Map<String, JSONObject> byChannel = new LinkedHashMap<>();
        addPastaEntries(byChannel, remotePastas);
        addPastaEntries(byChannel, localPastas);
        JSONObject pastas = new JSONObject();
        for (JSONObject entry : byChannel.values()) {
            try {
                String key = normalizePath(entry.optString("path", "")).toLowerCase(Locale.ROOT);
                pastas.put(key, entry);
            } catch (IllegalArgumentException ignored) { }
            catch (JSONException ignored) { }
        }
        try {
            if (pastas.length() > 0) result.put("pastas", pastas); else result.remove("pastas");
        } catch (JSONException ignored) { }
    }

    private static void addPastaEntries(Map<String, JSONObject> byChannel, JSONObject source) {
        if (source == null) return;
        JSONArray names = source.names();
        if (names == null) return;
        for (int i = 0; i < names.length(); i++) {
            JSONObject entry = source.optJSONObject(names.optString(i));
            if (entry == null) continue;
            JSONObject ref = entry.optJSONObject("ref");
            if (ref == null) continue;
            String channelId = ref.optString("id", "");
            if (channelId.isEmpty()) continue;
            JSONObject old = byChannel.get(channelId);
            long lastId = Math.max(old == null ? 0 : old.optLong("lastId", 0), entry.optLong("lastId", 0));
            JSONObject selected = old == null || entry.optLong("at", 0) >= old.optLong("at", 0)
                    ? DriveItem.copy(entry) : old;
            try {
                selected.put("lastId", lastId);
                byChannel.put(channelId, selected);
            } catch (JSONException ignored) { }
        }
    }

    private static void mergeRecycleBinMetadata(JSONObject result, JSONObject local, JSONObject remote) {
        JSONObject removed = new JSONObject();
        mergeTombstones(removed, remote == null ? null : remote.optJSONObject("recycleBinRemoved"));
        mergeTombstones(removed, local == null ? null : local.optJSONObject("recycleBinRemoved"));
        Map<String, JSONObject> entries = new LinkedHashMap<>();
        addRecycleBinEntries(entries, remote == null ? null : remote.optJSONArray("recycleBin"));
        addRecycleBinEntries(entries, local == null ? null : local.optJSONArray("recycleBin"));
        JSONArray bin = new JSONArray();
        for (JSONObject entry : entries.values()) {
            String id = entry.optString("id", "");
            long deletedAt = entry.optLong("deletedAt", 0);
            long removedAt = id.isEmpty() ? 0 : removed.optLong(id, 0);
            // A removal marker wins over an older trash entry when a stale snapshot arrives.
            if (removedAt == 0 || removedAt < deletedAt) bin.put(DriveItem.copy(entry));
        }
        try {
            if (bin.length() > 0) result.put("recycleBin", bin); else result.remove("recycleBin");
            if (removed.length() > 0) result.put("recycleBinRemoved", removed); else result.remove("recycleBinRemoved");
        } catch (JSONException ignored) { }
    }

    private static void addRecycleBinEntries(Map<String, JSONObject> entries, JSONArray source) {
        if (source == null) return;
        for (int i = 0; i < source.length(); i++) {
            JSONObject item = source.optJSONObject(i);
            if (item == null) continue;
            String id = item.optString("id", "");
            // Keep malformed entries without IDs instead of collapsing them into one another.
            String key = id.isEmpty() ? "\u0000anonymous-" + entries.size() : id;
            JSONObject old = entries.get(key);
            if (old == null || item.optLong("deletedAt", 0) > old.optLong("deletedAt", 0)) {
                entries.put(key, DriveItem.copy(item));
            }
        }
    }

    private static void mergeTombstones(JSONObject out, JSONObject source) {
        if (source == null) return;
        JSONArray names = source.names(); if (names == null) return;
        for (int i = 0; i < names.length(); i++) {
            String key = names.optString(i); long time = source.optLong(key, 0);
            if (time > out.optLong(key, 0)) try { out.put(key, time); } catch (JSONException ignored) { }
        }
    }
    private static String parentOf(String path) {
        int at = path.lastIndexOf('/'); return at <= 0 ? "/" : path.substring(0, at);
    }
    private static String normalizePath(String input) {
        if (input == null || input.isEmpty() || !input.startsWith("/") || input.contains("\\") || input.contains("\u0000")) {
            throw new IllegalArgumentException("Invalid indexed path");
        }
        if (input.equals("/")) return input;
        for (String segment : input.substring(1).split("/", -1)) if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) throw new IllegalArgumentException("Invalid indexed path");
        return input;
    }
}
