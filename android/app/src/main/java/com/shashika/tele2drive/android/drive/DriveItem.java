package com.shashika.tele2drive.android.drive;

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
    public final List<Part> parts;

    public DriveItem(String path, String name, boolean directory, long size, long modifiedAt, List<Part> parts) {
        this.path = path;
        this.name = name;
        this.directory = directory;
        this.size = Math.max(0, size);
        this.modifiedAt = Math.max(0, modifiedAt);
        this.parts = Collections.unmodifiableList(new ArrayList<>(parts));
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

        public Part(long messageId, long size, String channelType, String channelId, String thumb) {
            this.messageId = messageId;
            this.size = Math.max(0, size);
            this.channelType = channelType;
            this.channelId = channelId;
            this.thumb = thumb;
        }
    }
}
