package com.shashika.tele2drive.android.drive;

import org.json.JSONArray;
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
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Durable, account/channel-scoped evidence for Telegram upload attempts. */
final class TransferJournal {
    private static final int DEFAULT_LIMIT = 500;
    private static final int MAX_BYTES = 8 * 1024 * 1024;
    private static final String RECOVERY_REASON =
            "Interrupted by application shutdown; remote outcome requires verification.";
    private static final Map<String, TransferJournal> OPEN = new HashMap<>();

    private final File file;
    private final long channelId;
    private final int limit;
    private final List<JSONObject> operations = new ArrayList<>();
    private String loadError;

    TransferJournal(File file, long channelId) {
        this(file, channelId, DEFAULT_LIMIT);
    }

    /** Shares the mutable journal when an activity refreshes its backend in this process. */
    static TransferJournal open(File file, long channelId) {
        File absolute = file.getAbsoluteFile();
        String key = absolute.getPath() + "#" + channelId;
        synchronized (OPEN) {
            TransferJournal existing = OPEN.get(key);
            if (existing != null) return existing;
            TransferJournal created = new TransferJournal(absolute, channelId);
            OPEN.put(key, created);
            return created;
        }
    }

    TransferJournal(File file, long channelId, int limit) {
        if (file == null) throw new IllegalArgumentException("Journal file is required.");
        this.file = file.getAbsoluteFile();
        this.channelId = channelId;
        this.limit = Math.max(1, limit);
        load();
        recoverInterrupted();
    }

    synchronized boolean isAvailable() {
        return loadError == null;
    }

    synchronized boolean hasRequiresUserAction() {
        return countState("RequiresUserAction") > 0;
    }

    /** Returns a user-facing warning without local paths or account data. */
    synchronized String warning() {
        if (loadError != null) return loadError;
        int count = countState("RequiresUserAction");
        if (count == 0) return null;
        return count + " interrupted upload" + (count == 1 ? " requires" : "s require")
                + " verification in Telegram before retrying.";
    }

    /** Persists an attempt before any Telegram send request is made. */
    synchronized String beginUpload(String name, long size) throws IOException {
        ensureAvailable();
        String id = UUID.randomUUID().toString();
        long now = System.currentTimeMillis();
        JSONObject operation;
        try {
            operation = new JSONObject()
                    .put("id", id)
                    .put("type", "telegram-upload")
                    .put("name", safeName(name))
                    .put("size", size >= 0 ? size : -1)
                    .put("state", "Running")
                    .put("createdAt", now)
                    .put("updatedAt", now);
        } catch (JSONException error) {
            throw new IOException("Could not create the transfer journal entry.", error);
        }
        operations.add(operation);
        trim();
        save();
        return id;
    }

    /** Terminal states are immutable; recovered operations cannot be silently completed. */
    synchronized boolean finish(String id, boolean success, boolean cancelled) throws IOException {
        ensureAvailable();
        JSONObject operation = find(id);
        if (operation == null || !isActive(operation)) return false;
        try {
            operation.put("state", success ? "Completed" : cancelled ? "Cancelled" : "Failed");
            operation.put("updatedAt", System.currentTimeMillis());
            save();
            return true;
        } catch (JSONException error) {
            throw new IOException("Could not update the transfer journal entry.", error);
        }
    }

    /** Records an uncertain remote outcome instead of guessing that it failed or succeeded. */
    synchronized boolean requiresUserAction(String id, String reason) throws IOException {
        ensureAvailable();
        JSONObject operation = find(id);
        if (operation == null || !isActive(operation)) return false;
        try {
            operation.put("state", "RequiresUserAction");
            operation.put("reason", reason == null || reason.isEmpty() ? RECOVERY_REASON : reason);
            operation.put("updatedAt", System.currentTimeMillis());
            save();
            return true;
        } catch (JSONException error) {
            throw new IOException("Could not update the transfer journal entry.", error);
        }
    }

    synchronized Summary summary() {
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (JSONObject operation : operations) {
            String state = operation.optString("state", "Unknown");
            counts.put(state, counts.getOrDefault(state, 0) + 1);
        }
        List<JSONObject> recent = new ArrayList<>();
        int start = Math.max(0, operations.size() - 20);
        for (int i = start; i < operations.size(); i++) {
            try {
                recent.add(new JSONObject(operations.get(i).toString()));
            } catch (JSONException impossible) {
                throw new IllegalStateException(impossible);
            }
        }
        return new Summary(operations.size(), counts, isAvailable(), warning(), recent);
    }

    private void load() {
        if (!file.exists()) return;
        try {
            if (file.length() > MAX_BYTES) throw new IOException("Journal is too large.");
            JSONObject root = new JSONObject(readBounded(file));
            JSONArray saved = root.optJSONArray("operations");
            if (root.optInt("version", -1) != 1 || saved == null
                    || root.optLong("channelId", Long.MIN_VALUE) != channelId) {
                throw new JSONException("Unsupported journal format or channel.");
            }
            List<JSONObject> loaded = new ArrayList<>();
            for (int i = 0; i < saved.length(); i++) {
                JSONObject operation = saved.optJSONObject(i);
                if (operation == null || !nonEmptyString(operation.opt("id"))
                        || !nonEmptyString(operation.opt("state"))) {
                    throw new JSONException("Invalid journal operation.");
                }
                loaded.add(new JSONObject(operation.toString()));
            }
            operations.clear();
            operations.addAll(loaded);
            trim();
        } catch (Exception error) {
            operations.clear();
            loadError = "Transfer journal could not be read; the existing file is preserved and uploads are paused until reviewed.";
        }
    }

    private void recoverInterrupted() {
        if (loadError != null) return;
        boolean recovered = false;
        for (JSONObject operation : operations) {
            String state = operation.optString("state", "");
            if (!state.equals("Pending") && !state.equals("Running") && !state.equals("Committing")) continue;
            try {
                operation.put("state", "RequiresUserAction");
                operation.put("reason", RECOVERY_REASON);
                operation.put("updatedAt", System.currentTimeMillis());
                recovered = true;
            } catch (JSONException error) {
                loadError = "Interrupted transfer journal entries could not be updated; uploads are paused until reviewed.";
                return;
            }
        }
        if (recovered) {
            try {
                save();
            } catch (IOException ignored) {
                // save() records a blocking loadError; the original file is never overwritten corruptly.
            }
        }
    }

    private void save() throws IOException {
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
            loadError = "Transfer journal storage is unavailable; uploads are paused.";
            throw new IOException(loadError);
        }
        File temporary = null;
        try {
            JSONArray saved = new JSONArray();
            for (JSONObject operation : operations) saved.put(operation);
            JSONObject root = new JSONObject()
                    .put("version", 1)
                    .put("channelId", channelId)
                    .put("operations", saved);
            byte[] bytes = root.toString().getBytes(StandardCharsets.UTF_8);
            temporary = File.createTempFile("tele2drive-journal-", ".tmp", parent);
            try (FileOutputStream output = new FileOutputStream(temporary)) {
                output.write(bytes);
                output.getFD().sync();
            }
            Files.move(temporary.toPath(), file.toPath(),
                    StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException error) {
            loadError = "Transfer journal could not be saved; uploads are paused until storage is available.";
            throw error;
        } catch (JSONException error) {
            loadError = "Transfer journal could not be serialized; uploads are paused until reviewed.";
            throw new IOException(loadError, error);
        } finally {
            if (temporary != null && temporary.exists() && !temporary.delete()) temporary.deleteOnExit();
        }
    }

    private void ensureAvailable() throws IOException {
        if (loadError != null) throw new IOException(loadError);
    }

    private JSONObject find(String id) {
        if (id == null) return null;
        for (int i = operations.size() - 1; i >= 0; i--) {
            JSONObject operation = operations.get(i);
            if (id.equals(operation.optString("id"))) return operation;
        }
        return null;
    }

    private static boolean isActive(JSONObject operation) {
        String state = operation.optString("state", "");
        return state.equals("Running") || state.equals("Committing");
    }

    private int countState(String state) {
        int count = 0;
        for (JSONObject operation : operations) if (state.equals(operation.optString("state", ""))) count++;
        return count;
    }

    private void trim() {
        while (operations.size() > limit) operations.remove(0);
    }

    private static boolean nonEmptyString(Object value) {
        return value instanceof String && !((String) value).isEmpty();
    }

    private static String safeName(String name) {
        String value = name == null ? "file" : name.replace('\\', '/');
        int slash = value.lastIndexOf('/');
        if (slash >= 0) value = value.substring(slash + 1);
        value = value.replaceAll("[\\x00-\\x1f]", "_");
        if (value.isEmpty()) value = "file";
        return value.length() > 120 ? value.substring(0, 120) : value;
    }

    private static String readBounded(File source) throws IOException {
        try (InputStream input = new FileInputStream(source); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[32 * 1024];
            int total = 0;
            int count;
            while ((count = input.read(buffer)) != -1) {
                total += count;
                if (total > MAX_BYTES) throw new IOException("Journal is too large.");
                output.write(buffer, 0, count);
            }
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    static final class Summary {
        final int count;
        final Map<String, Integer> counts;
        final boolean available;
        final String warning;
        final List<JSONObject> recent;

        Summary(int count, Map<String, Integer> counts, boolean available, String warning, List<JSONObject> recent) {
            this.count = count;
            this.counts = Collections.unmodifiableMap(new LinkedHashMap<>(counts));
            this.available = available;
            this.warning = warning;
            this.recent = Collections.unmodifiableList(new ArrayList<>(recent));
        }
    }
}
