package com.shashika.tele2drive.android.drive;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** Platform-neutral view of one entry in the shared Tele2Drive index. */
public final class DriveItem {
    public final String path;
    public final String name;
    public final boolean directory;
    public final long size;
    public final long modifiedAt;
    public final long createdAt;
    public final String sha256;
    public final List<Part> parts;
    final JSONObject sourceJson;

    public DriveItem(String path, String name, boolean directory, long size, long modifiedAt,
                     long createdAt, String sha256, List<Part> parts, JSONObject sourceJson) {
        this.path = path;
        this.name = name;
        this.directory = directory;
        this.size = Math.max(0, size);
        this.modifiedAt = Math.max(0, modifiedAt);
        this.createdAt = Math.max(0, createdAt);
        this.sha256 = sha256;
        this.parts = Collections.unmodifiableList(new ArrayList<>(parts));
        this.sourceJson = copy(sourceJson);
    }

    public static final class MediaInfo {
        public final String name;
        public final long size;
        public MediaInfo(String name, long size) { this.name = name; this.size = Math.max(0, size); }
    }

    public static final class Part {
        public final long messageId;
        public final long size;
        public final String channelType;
        public final String channelId;
        public final String thumb;
        /** Base64 AES-256-CTR IV; null means this Telegram part is stored as plaintext. */
        public final String cipherIv;
        public final boolean owned;
        final JSONObject sourceJson;

        public Part(long messageId, long size, String channelType, String channelId, String thumb,
                    String cipherIv, boolean owned, JSONObject sourceJson) {
            this.messageId = messageId;
            this.size = Math.max(0, size);
            this.channelType = channelType;
            this.channelId = channelId;
            this.thumb = thumb;
            this.cipherIv = cipherIv;
            this.owned = owned;
            this.sourceJson = copy(sourceJson);
        }
    }

    static JSONObject copy(JSONObject value) {
        if (value == null) return null;
        try { return new JSONObject(value.toString()); }
        catch (Exception ignored) { return new JSONObject(); }
    }
}
