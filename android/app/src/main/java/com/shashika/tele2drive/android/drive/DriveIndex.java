package com.shashika.tele2drive.android.drive;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Read-only parser for the existing teledisco-indice.json format. */
public final class DriveIndex {
    private final Map<String, DriveItem> byPath;
    public final long mainChannelLastId;

    private DriveIndex(Map<String, DriveItem> byPath, long mainChannelLastId) {
        this.byPath = Collections.unmodifiableMap(new LinkedHashMap<>(byPath));
        this.mainChannelLastId = Math.max(0, mainChannelLastId);
    }

    public static DriveIndex parse(String json) throws JSONException {
        JSONObject root = new JSONObject(json);
        JSONArray nodes = root.optJSONArray("nodes");
        if (nodes == null) throw new JSONException("Index has no nodes array");

        Map<String, DriveItem> entries = new LinkedHashMap<>();
        for (int i = 0; i < nodes.length(); i++) {
            JSONObject node = nodes.optJSONObject(i);
            if (node == null) continue;
            String path = normalizePath(node.optString("path", ""));
            String type = node.optString("type", "");
            if (path.equals("/")) continue;
            if (!type.equals("dir") && !type.equals("file")) continue;

            String name = path.substring(path.lastIndexOf('/') + 1);
            boolean directory = type.equals("dir");
            List<DriveItem.Part> parts = directory ? Collections.emptyList() : readParts(node.optJSONArray("parts"));
            DriveItem item = new DriveItem(path, name, directory, node.optLong("size", 0), node.optLong("mtime", 0), parts);
            String key = path.toLowerCase(Locale.ROOT);
            if (entries.put(key, item) != null) throw new JSONException("Duplicate case-insensitive path: " + path);
        }
        JSONObject meta = root.optJSONObject("meta");
        return new DriveIndex(entries, meta == null ? 0 : meta.optLong("mainChannelLastId", 0));
    }

    public DriveItem get(String path) {
        String normalized = normalizePath(path);
        if (normalized.equals("/")) return new DriveItem("/", "Tele2Drive", true, 0, 0, Collections.emptyList());
        return byPath.get(normalized.toLowerCase(Locale.ROOT));
    }

    public enum SortOrder { NAME_ASC, NAME_DESC, SIZE_ASC, SIZE_DESC, MODIFIED_NEWEST, MODIFIED_OLDEST }

    public List<DriveItem> children(String parentPath) {
        return children(parentPath, SortOrder.NAME_ASC);
    }

    public List<DriveItem> children(String parentPath, SortOrder order) {
        String parent = normalizePath(parentPath);
        List<DriveItem> result = new ArrayList<>();
        for (DriveItem item : byPath.values()) {
            String p = parentOf(item.path);
            if (p.equalsIgnoreCase(parent)) result.add(item);
        }
        Comparator<DriveItem> comparator;
        switch (order == null ? SortOrder.NAME_ASC : order) {
            case NAME_DESC:
                comparator = Comparator.comparing((DriveItem item) -> !item.directory)
                        .thenComparing((DriveItem item) -> item.name.toLowerCase(Locale.ROOT), Comparator.reverseOrder());
                break;
            case SIZE_ASC:
                comparator = Comparator.comparing((DriveItem item) -> !item.directory)
                        .thenComparingLong(item -> item.size)
                        .thenComparing(item -> item.name.toLowerCase(Locale.ROOT));
                break;
            case SIZE_DESC:
                comparator = Comparator.comparing((DriveItem item) -> !item.directory)
                        .thenComparing(Comparator.comparingLong((DriveItem item) -> item.size).reversed())
                        .thenComparing(item -> item.name.toLowerCase(Locale.ROOT));
                break;
            case MODIFIED_NEWEST:
                comparator = Comparator.comparing((DriveItem item) -> !item.directory)
                        .thenComparing(Comparator.comparingLong((DriveItem item) -> item.modifiedAt).reversed())
                        .thenComparing(item -> item.name.toLowerCase(Locale.ROOT));
                break;
            case MODIFIED_OLDEST:
                comparator = Comparator.comparing((DriveItem item) -> !item.directory)
                        .thenComparingLong(item -> item.modifiedAt)
                        .thenComparing(item -> item.name.toLowerCase(Locale.ROOT));
                break;
            case NAME_ASC:
            default:
                comparator = Comparator.comparing((DriveItem item) -> !item.directory)
                        .thenComparing(item -> item.name.toLowerCase(Locale.ROOT))
                        .thenComparing(item -> item.name);
        }
        result.sort(comparator);
        return Collections.unmodifiableList(result);
    }

    /** Case-insensitive search across indexed names and paths. */
    public List<DriveItem> search(String query) {
        String needle = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
        if (needle.isEmpty()) return Collections.emptyList();
        List<DriveItem> result = new ArrayList<>();
        for (DriveItem item : byPath.values()) {
            if (item.name.toLowerCase(Locale.ROOT).contains(needle)
                    || item.path.toLowerCase(Locale.ROOT).contains(needle)) result.add(item);
        }
        result.sort(Comparator.comparing((DriveItem item) -> !item.directory)
                .thenComparing(item -> item.name.toLowerCase(Locale.ROOT))
                .thenComparing(item -> item.path.toLowerCase(Locale.ROOT)));
        return Collections.unmodifiableList(result);
    }

    public int size() { return byPath.size(); }

    public boolean containsMainMessage(long messageId) {
        for (DriveItem item : byPath.values()) for (DriveItem.Part part : item.parts) {
            if (part.messageId == messageId && (part.channelType == null || part.channelType.isEmpty())) return true;
        }
        return false;
    }

    public DriveItem byMessageId(long messageId) {
        for (DriveItem item : byPath.values()) for (DriveItem.Part part : item.parts) {
            if (part.messageId == messageId && (part.channelType == null || part.channelType.isEmpty())) return item;
        }
        return null;
    }

    public static DriveIndex empty() { return new DriveIndex(Collections.emptyMap(), 0); }

    public DriveIndex advanceMainChannelCursor(long messageId) {
        return new DriveIndex(byPath, Math.max(mainChannelLastId, messageId));
    }

    public DriveIndex withMainChannelFile(String fileName, long messageId, long size, long modifiedAt) {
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
        List<DriveItem.Part> parts = Collections.singletonList(new DriveItem.Part(messageId, size, null, null, null));
        Map<String, DriveItem> copy = new LinkedHashMap<>(byPath);
        copy.put(key, new DriveItem(candidate, candidate.substring(1), false, size, modifiedAt, parts));
        return new DriveIndex(copy, Math.max(mainChannelLastId, messageId));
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

    private static List<DriveItem.Part> readParts(JSONArray parts) {
        if (parts == null) return Collections.emptyList();
        List<DriveItem.Part> result = new ArrayList<>();
        for (int i = 0; i < parts.length(); i++) {
            JSONObject part = parts.optJSONObject(i);
            if (part == null) continue;
            long msgId = part.optLong("msgId", -1);
            if (msgId < 0) continue;
            JSONObject chat = part.optJSONObject("chat");
            result.add(new DriveItem.Part(msgId, part.optLong("size", 0),
                    chat == null ? null : chat.optString("type", null),
                    chat == null ? null : chat.optString("id", null),
                    part.optString("thumb", null)));
        }
        return result;
    }

    private static String parentOf(String path) {
        int at = path.lastIndexOf('/');
        return at <= 0 ? "/" : path.substring(0, at);
    }

    private static String normalizePath(String input) {
        if (input == null || input.isEmpty() || !input.startsWith("/") || input.contains("\\")) {
            throw new IllegalArgumentException("Invalid indexed path");
        }
        if (input.equals("/")) return input;
        String[] segments = input.substring(1).split("/", -1);
        for (String segment : segments) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")) {
                throw new IllegalArgumentException("Invalid indexed path");
            }
        }
        return input;
    }
}
