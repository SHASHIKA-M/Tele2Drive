package com.shashika.tele2drive.android.drive;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

/** Private, atomically replaced local snapshot used to avoid losing unsynchronized index changes. */
final class DriveIndexCache {
    private static final int MAX_BYTES = 64 * 1024 * 1024;
    private final File file;

    DriveIndexCache(File file) {
        this.file = file;
    }

    /** Returns null for a missing snapshot or one belonging to a different Telegram channel. */
    DriveIndex read(long channelId) throws IOException {
        if (!file.exists()) return null;
        try {
            JSONObject root = new JSONObject(readBounded(file));
            if (!root.has("channelId")) throw new IOException("Cached index has no channel identity.");
            if (root.optLong("channelId", Long.MIN_VALUE) != channelId) return null;
            JSONObject index = root.optJSONObject("index");
            if (index == null) throw new IOException("Cached index has no index document.");
            return DriveIndex.parse(index.toString());
        } catch (IOException error) {
            throw error;
        } catch (Exception error) {
            throw new IOException("Could not read the cached Tele2Drive index; it was preserved for recovery.", error);
        }
    }

    synchronized void write(long channelId, DriveIndex index) throws IOException {
        if (index == null) throw new IOException("Cannot cache an empty index reference.");
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
            throw new IOException("Could not create the private index cache folder.");
        }
        File temporary = new File(file.getPath() + ".tmp");
        try {
            JSONObject root = new JSONObject().put("channelId", channelId).put("index", index.toJson());
            byte[] bytes = root.toString().getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream output = new FileOutputStream(temporary)) {
                output.write(bytes);
                output.getFD().sync();
            }
            // Replace only after the complete temporary file has been synced. If writing or the
            // atomic move fails, the previous complete snapshot remains available for recovery.
            Files.move(temporary.toPath(), file.toPath(),
                    StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (JSONException error) {
            throw new IOException("Could not serialize the cached Tele2Drive index.", error);
        } finally {
            if (temporary.exists() && !temporary.delete()) temporary.deleteOnExit();
        }
    }

    private static String readBounded(File source) throws IOException {
        if (source.length() > MAX_BYTES) throw new IOException("Cached Tele2Drive index is too large to load safely.");
        try (InputStream input = new FileInputStream(source); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[32 * 1024];
            int total = 0;
            int count;
            while ((count = input.read(buffer)) >= 0) {
                total += count;
                if (total > MAX_BYTES) throw new IOException("Cached Tele2Drive index is too large to load safely.");
                output.write(buffer, 0, count);
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }
}
