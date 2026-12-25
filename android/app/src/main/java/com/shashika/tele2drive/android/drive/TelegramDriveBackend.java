package com.shashika.tele2drive.android.drive;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;

import com.shashika.tele2drive.android.security.FileKeyVault;
import com.shashika.tele2drive.android.security.SafeText;
import com.shashika.tele2drive.android.security.SecureValues;
import com.shashika.tele2drive.android.security.Tele2DriveCrypto;
import com.shashika.tele2drive.android.telegram.TelegramSession;

import org.drinkless.tdlib.TdApi;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.SequenceInputStream;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;

import javax.crypto.Cipher;
import javax.crypto.CipherInputStream;
import javax.crypto.CipherOutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/** Reads the Tele2Drive index and file messages through the authenticated TDLib session. */
public final class TelegramDriveBackend implements DriveBackend {
    public static final String CHANNEL_TITLE = "Tele2Drive";
    public static final String CHANNEL_MARK = "#teledisco-v1";
    public static final String INDEX_FILE_NAME = "teledisco-indice.json";
    private static final int HISTORY_PAGE = 100;
    private static final int MAX_BACKFILL_FILES = 10000;

    public interface TransferListener {
        void onProgress(String stage, int percent);
        boolean isCancelled();
    }

    private final TelegramSession session;
    private final Context appContext;
    private final long mainChannelId;
    private final Map<String, Long> chatIdsByRef;
    private volatile DriveIndex driveIndex;
    private volatile byte[] fileKey;
    private final DriveIndexCache indexCache;
    private final TransferJournal transferJournal;

    private TelegramDriveBackend(Context context, TelegramSession session, long mainChannelId, Map<String, Long> chatIdsByRef,
                                 DriveIndex driveIndex, DriveIndexCache indexCache) {
        this.appContext = context.getApplicationContext();
        this.session = session;
        this.mainChannelId = mainChannelId;
        this.chatIdsByRef = Collections.unmodifiableMap(new HashMap<>(chatIdsByRef));
        this.driveIndex = driveIndex;
        this.indexCache = indexCache;
        this.transferJournal = TransferJournal.open(
                new File(context.getFilesDir(), "tele2drive-operations-journal.json"), mainChannelId);
        loadSavedFileKey();
    }

    public static TelegramDriveBackend discover(Context context, TelegramSession session) throws Exception {
        Discovery discovery = findMainChannel(session);
        DriveIndexCache cache = new DriveIndexCache(new File(context.getFilesDir(), "tele2drive-index-cache.json"));
        DriveIndex remote = readLatestIndex(session, discovery.channelId);
        DriveIndex cached = cache.read(discovery.channelId);
        DriveBackfill.Result backfill = importChannelMessagesAfterCursor(session, discovery.channelId, remote, cached);
        DriveIndex index = cached == null ? backfill.index : DriveIndex.mergeSnapshots(cached, backfill.index);
        TelegramDriveBackend backend = new TelegramDriveBackend(context, session, discovery.channelId, discovery.chatIdsByRef,
                index, cache);
        backend.saveIndexCache();
        return backend;
    }

    @Override public DriveIndex index() { return driveIndex; }
    public long mainChannelId() { return mainChannelId; }
    public boolean hasEncryptionVault() {
        try { return driveIndex.encryptionVault() != null; }
        catch (Exception ignored) { return false; }
    }
    public boolean hasUnlockedEncryptionKey() { return fileKey != null; }
    public boolean hasTransferRecoveryActions() { return transferJournal.hasRequiresUserAction(); }
    public String transferRecoveryWarning() { return transferJournal.warning(); }

    /** Unlocks the Windows-compatible v1 key envelope and stores the file key encrypted by Android Keystore. */
    public synchronized void unlockEncryption(String password) throws Exception {
        FileKeyVault vault = driveIndex.encryptionVault();
        if (vault == null) throw new IOException("This Telegram drive has no encryption vault.");
        byte[] unlocked = Tele2DriveCrypto.unlock(vault, password);
        try {
            // Keep the previous in-memory key active if durable keystore storage fails.
            SecureValues.putDurable(appContext, "file.encryption-key", Base64.getEncoder().encodeToString(unlocked));
        } catch (Exception error) {
            Arrays.fill(unlocked, (byte) 0);
            throw error;
        }
        byte[] oldKey = fileKey;
        fileKey = unlocked;
        if (oldKey != null) Arrays.fill(oldKey, (byte) 0);
    }

    /** Creates a shared v1 key vault on first use, or unlocks the existing one. */
    public synchronized void enableEncryption(String password) throws Exception {
        FileKeyVault vault = driveIndex.encryptionVault();
        boolean createdVault = vault == null;
        if (createdVault) {
            Tele2DriveCrypto.CreatedVault created = Tele2DriveCrypto.createVaultWithKey(password);
            DriveIndex withVault = driveIndex.withEncryptionVault(created.vault);
            driveIndex = withVault;
            saveIndexCache();
            fileKey = created.fileKey;
            SecureValues.put(appContext, "file.encryption-key", Base64.getEncoder().encodeToString(fileKey));
        } else {
            unlockEncryption(password);
        }
        if (createdVault) {
            SecureValues.put(appContext, "file.encrypt-uploads", "false");
            publishIndexBackup();
        }
        SecureValues.put(appContext, "file.encrypt-uploads", "true");
    }

    public synchronized void changeEncryptionPassword(String currentPassword, String newPassword) throws Exception {
        FileKeyVault vault = driveIndex.encryptionVault();
        if (vault == null) throw new IOException("This drive does not have an encryption vault yet.");
        byte[] key = Tele2DriveCrypto.unlock(vault, currentPassword);
        DriveIndex previous = driveIndex;
        try {
            FileKeyVault changed = Tele2DriveCrypto.wrapKey(key, newPassword);
            DriveIndex updated = driveIndex.withEncryptionVault(changed);
            // Rotation changes only the wrapper, not the file key. Store that same key before
            // publishing so a keystore failure cannot leave a new vault with an unstored key.
            SecureValues.putDurable(appContext, "file.encryption-key", Base64.getEncoder().encodeToString(key));
            driveIndex = updated;
            publishIndexAfterLocalUpdate(previous);
            byte[] oldKey = fileKey;
            fileKey = key.clone();
            if (oldKey != null) Arrays.fill(oldKey, (byte) 0);
        } finally { Arrays.fill(key, (byte) 0); }
    }

    public void disableEncryptionForNewUploads() {
        SecureValues.put(appContext, "file.encrypt-uploads", "false");
    }

    public synchronized String moveToRecycleBin(String path) throws Exception {
        DriveIndex previous = driveIndex;
        DriveIndex.RecycleResult result = previous.moveToRecycleBin(path);
        driveIndex = result.index;
        publishIndexAfterLocalUpdate(previous);
        return result.id;
    }

    public synchronized String restoreFromRecycleBin(String id) throws Exception {
        JSONArray bin = driveIndex.recycleBin();
        String originalPath = null;
        for (int i = 0; i < bin.length(); i++) {
            JSONObject entry = bin.optJSONObject(i);
            if (entry != null && id.equals(entry.optString("id"))) { originalPath = entry.optString("path", null); break; }
        }
        DriveIndex previous = driveIndex;
        driveIndex = previous.restoreFromRecycleBin(id);
        publishIndexAfterLocalUpdate(previous);
        return originalPath;
    }

    private void loadSavedFileKey() {
        try {
            String stored = SecureValues.get(appContext, "file.encryption-key");
            if (stored == null) return;
            byte[] candidate = Base64.getDecoder().decode(stored);
            FileKeyVault vault = driveIndex.encryptionVault();
            if (candidate.length == 32 && (vault == null || vault.id.equalsIgnoreCase(Tele2DriveCrypto.keyId(candidate)))) {
                fileKey = candidate;
            } else {
                Arrays.fill(candidate, (byte) 0);
                SecureValues.put(appContext, "file.encryption-key", null);
            }
        } catch (Exception ignored) { fileKey = null; }
    }

    /** Downloads complete Telegram documents on a worker thread; the provider streams them via a pipe. */
    @Override
    public InputStream openFile(String indexedPath) throws IOException {
        DriveItem item = driveIndex.get(indexedPath);
        if (item == null || item.directory) throw new FileNotFoundException(indexedPath);
        if (item.parts.isEmpty()) throw new IOException("No Telegram message is indexed for " + indexedPath);
        List<InputStream> inputs = new ArrayList<>();
        try {
            for (DriveItem.Part part : item.parts) {
                long chatId = resolveChatId(part);
                TdApi.Message message = (TdApi.Message) session.request(new TdApi.GetMessage(chatId, part.messageId));
                TdApi.File media = fileFor(message.content);
                if (media == null) throw new IOException("Telegram message has no downloadable file: " + part.messageId);
                TdApi.File downloaded = (TdApi.File) session.request(new TdApi.DownloadFile(media.id, 32, 0, 0, true));
                if (downloaded.local == null || !downloaded.local.isDownloadingCompleted || downloaded.local.path == null) {
                    throw new IOException("Telegram did not finish downloading message " + part.messageId);
                }
                InputStream partInput = new FileInputStream(downloaded.local.path);
                if (part.cipherIv != null) {
                    byte[] key = fileKey;
                    if (key == null) {
                        partInput.close();
                        throw new IOException("This file is encrypted. Unlock the Tele2Drive encryption vault first.");
                    }
                    partInput = new CipherInputStream(partInput, Tele2DriveCrypto.ctrCipher(key, part.cipherIv, 0));
                }
                inputs.add(partInput);
            }
            Enumeration<InputStream> streams = Collections.enumeration(inputs);
            return new SequenceInputStream(streams);
        } catch (Exception e) {
            for (InputStream input : inputs) try { input.close(); } catch (IOException ignored) { }
            if (e instanceof IOException) throw (IOException) e;
            throw new IOException("Could not open file from Telegram: " + e.getMessage(), e);
        }
    }

    /** Imports one file selected with Android's document picker into the main storage channel. */
    public DriveItem upload(Context context, Uri source) throws Exception {
        return upload(context, source, null);
    }

    public DriveItem upload(Context context, Uri source, TransferListener listener) throws Exception {
        if (!transferJournal.isAvailable()) throw new IOException(transferJournal.warning());
        ContentResolver resolver = context.getContentResolver();
        checkCancelled(listener);
        progress(listener, "Preparing selected file…", 2);
        String displayName = safeName(displayName(resolver, source), 0);
        File stagingDir = new File(context.getCacheDir(), "tele2drive-upload-" + UUID.randomUUID());
        if (!stagingDir.mkdirs()) throw new IOException("Could not create a private upload staging folder.");
        File staging = new File(stagingDir, displayName);
        File uploadFile = staging;
        String cipherIv = null;
        String operationId = null;
        boolean sendRequested = false;
        try {
            long size = copyUriToFile(resolver, source, staging, listener, contentSize(resolver, source));
            checkCancelled(listener);
            progress(listener, "Securing file…", 38);
            String sha256 = sha256(staging);
            byte[] key = fileKey;
            String encryptPreference = SecureValues.get(appContext, "file.encrypt-uploads");
            boolean encrypt = key != null && "true".equals(encryptPreference);
            if (encrypt) {
                cipherIv = Tele2DriveCrypto.newCtrIv();
                uploadFile = new File(stagingDir, UUID.randomUUID().toString().replace("-", "") + ".tdc");
                encryptFile(staging, uploadFile, key, cipherIv, listener);
            } else {
                checkCancelled(listener);
            }
            TdApi.InputMessageDocument content = new TdApi.InputMessageDocument();
            content.document = new TdApi.InputDocument();
            content.document.document = new TdApi.InputFileLocal(uploadFile.getAbsolutePath());
            content.document.thumbnail = null;
            content.document.disableContentTypeDetection = encrypt;
            content.caption = new TdApi.FormattedText("", new TdApi.TextEntity[0]);
            TdApi.SendMessage send = new TdApi.SendMessage();
            send.chatId = mainChannelId;
            send.inputMessageContent = content;

            // The durable record must exist before Telegram can accept any part of this upload.
            operationId = transferJournal.beginUpload(displayName, size);
            checkCancelled(listener);
            progress(listener, "Sending to Telegram…", 70);
            sendRequested = true;
            TdApi.Message pending = (TdApi.Message) session.request(send);
            TdApi.Message sent = waitForSentMessage(pending, listener);
            long messageId = sent.id;
            long modified = Math.max(0, sent.date) * 1000L;
            // Uploads are known-message entries. Leave cursor advancement to a complete history
            // scan so messages arriving after discovery but before this upload are not skipped.
            DriveIndex updated = driveIndex.withMainChannelFileForUpload(displayName, messageId, size, modified,
                    cipherIv, sha256);
            driveIndex = updated;
            saveIndexCache();
            progress(listener, "Saving your drive index…", 94);
            publishIndexBackup();
            DriveBackendRegistry.set(context, this);
            DriveItem uploaded = updated.byMessageId(messageId);
            if (uploaded == null) throw new IOException("Telegram accepted the upload but the local index update failed.");
            progress(listener, "Upload complete", 100);
            if (!transferJournal.finish(operationId, true, false)) {
                throw new IOException("The upload completed, but its recovery journal entry could not be finalized.");
            }
            return uploaded;
        } catch (Exception error) {
            if (operationId != null) {
                try {
                    if (sendRequested) {
                        // A timeout, cancellation, or index failure after send can have a remote effect.
                        transferJournal.requiresUserAction(operationId,
                                "Telegram upload or index commit may have completed; verify the channel before retrying.");
                    } else {
                        transferJournal.finish(operationId, false, listener != null && listener.isCancelled());
                    }
                } catch (Exception journalError) {
                    error.addSuppressed(journalError);
                }
            }
            throw error;
        } finally {
            if (uploadFile != staging && uploadFile.exists() && !uploadFile.delete()) uploadFile.deleteOnExit();
            if (staging.exists() && !staging.delete()) staging.deleteOnExit();
            if (stagingDir.exists() && !stagingDir.delete()) stagingDir.deleteOnExit();
        }
    }

    private void saveIndexCache() throws IOException {
        indexCache.write(mainChannelId, driveIndex);
    }

    private void publishIndexAfterLocalUpdate(DriveIndex previous) throws Exception {
        try {
            saveIndexCache();
            publishIndexBackup();
        } catch (Exception error) {
            driveIndex = previous;
            try { saveIndexCache(); } catch (Exception ignored) { }
            throw error;
        }
    }

    private void publishIndexBackup() throws Exception {
        File folder = new File(appContext.getCacheDir(), "tele2drive-index-" + UUID.randomUUID());
        if (!folder.mkdirs()) throw new IOException("Could not create a private index staging folder.");
        File indexFile = new File(folder, INDEX_FILE_NAME);
        try {
            byte[] json = driveIndex.toJsonString().getBytes(StandardCharsets.UTF_8);
            try (FileOutputStream output = new FileOutputStream(indexFile)) {
                output.write(json);
                output.getFD().sync();
            }
            TdApi.InputMessageDocument content = new TdApi.InputMessageDocument();
            content.document = new TdApi.InputDocument();
            content.document.document = new TdApi.InputFileLocal(indexFile.getAbsolutePath());
            content.document.thumbnail = null;
            content.document.disableContentTypeDetection = true;
            content.caption = new TdApi.FormattedText(CHANNEL_MARK + " index rev " + driveIndex.revision, new TdApi.TextEntity[0]);
            TdApi.SendMessage send = new TdApi.SendMessage();
            send.chatId = mainChannelId;
            send.inputMessageContent = content;
            waitForSentMessage((TdApi.Message) session.request(send));
        } finally {
            if (indexFile.exists() && !indexFile.delete()) indexFile.deleteOnExit();
            if (folder.exists() && !folder.delete()) folder.deleteOnExit();
        }
    }

    private static Discovery findMainChannel(TelegramSession session) throws Exception {
        List<Long> ids = new ArrayList<>();
        appendChatIds(session, new TdApi.ChatListMain(), ids);
        try { appendChatIds(session, new TdApi.ChatListArchive(), ids); } catch (Exception ignored) { }
        Map<String, Long> chatIdsByRef = new HashMap<>();
        long selfId = 0;
        try { selfId = ((TdApi.User) session.request(new TdApi.GetMe())).id; } catch (Exception ignored) { }
        if (selfId != 0) chatIdsByRef.put("self:", selfId);
        long mainChannelId = 0;
        for (Long id : ids) {
            TdApi.Chat chat;
            try { chat = (TdApi.Chat) session.request(new TdApi.GetChat(id)); }
            catch (Exception ignored) { continue; }
            if (chat.type instanceof TdApi.ChatTypePrivate) {
                long userId = ((TdApi.ChatTypePrivate) chat.type).userId;
                chatIdsByRef.put("user:" + userId, chat.id);
                if (userId == selfId) chatIdsByRef.put("self:", chat.id);
            } else if (chat.type instanceof TdApi.ChatTypeBasicGroup) {
                long groupId = ((TdApi.ChatTypeBasicGroup) chat.type).basicGroupId;
                chatIdsByRef.put("chat:" + groupId, chat.id);
            } else if (chat.type instanceof TdApi.ChatTypeSupergroup) {
                long supergroupId = ((TdApi.ChatTypeSupergroup) chat.type).supergroupId;
                chatIdsByRef.put("channel:" + supergroupId, chat.id);
                if (!CHANNEL_TITLE.equals(chat.title)) continue;
                try {
                    TdApi.Supergroup supergroup = (TdApi.Supergroup) session.request(new TdApi.GetSupergroup(supergroupId));
                    if (!supergroup.isChannel) continue;
                    TdApi.SupergroupFullInfo full = (TdApi.SupergroupFullInfo) session.request(new TdApi.GetSupergroupFullInfo(supergroupId));
                    if (full.description != null && full.description.contains(CHANNEL_MARK)) mainChannelId = chat.id;
                } catch (Exception ignored) { }
            }
        }
        if (mainChannelId == 0) throw new IOException("Could not find the Tele2Drive main storage channel. Sign in with the Telegram account that owns it.");
        return new Discovery(mainChannelId, chatIdsByRef);
    }

    private static void appendChatIds(TelegramSession session, TdApi.ChatList list, List<Long> ids) throws Exception {
        TdApi.Chats chats = (TdApi.Chats) session.request(new TdApi.GetChats(list, 1000));
        for (long id : chats.chatIds) if (!ids.contains(id)) ids.add(id);
    }

    private long resolveChatId(DriveItem.Part part) throws IOException {
        if (part.channelType == null || part.channelType.isEmpty()) return mainChannelId;
        String key = part.channelType + ":" + (part.channelId == null ? "" : part.channelId);
        Long chatId = chatIdsByRef.get(key);
        if (chatId == null) throw new IOException("The original Telegram conversation is not loaded: " + key);
        return chatId;
    }

    private static DriveIndex readLatestIndex(TelegramSession session, long chatId) throws Exception {
        TdApi.Message pinnedIndex = null;
        try {
            TdApi.Message pinned = (TdApi.Message) session.request(new TdApi.GetChatPinnedMessage(chatId));
            if (pinned != null && INDEX_FILE_NAME.equals(documentName(pinned.content))) pinnedIndex = pinned;
        } catch (Exception ignored) { }
        long fromMessageId = 0;
        for (int pageNumber = 0; pageNumber < 100; pageNumber++) {
            TdApi.Messages page = (TdApi.Messages) session.request(new TdApi.GetChatHistory(chatId, fromMessageId, 0, HISTORY_PAGE, false));
            if (page.messages.length == 0) break;
            TdApi.Message best = null;
            long oldest = Long.MAX_VALUE;
            for (TdApi.Message message : page.messages) {
                oldest = Math.min(oldest, message.id);
                String name = documentName(message.content);
                if (INDEX_FILE_NAME.equals(name) && (best == null || message.id > best.id)) best = message;
            }
            if (best != null) {
                if (pinnedIndex == null || pinnedIndex.id == best.id) return downloadIndex(session, best);
                long pinnedRevision = indexRevision(pinnedIndex);
                long recentRevision = indexRevision(best);
                if (pinnedRevision >= 0 && recentRevision >= 0) {
                    TdApi.Message latest = IndexBackupSelector.isPreferred(
                            pinnedIndex.id, pinnedRevision, best.id, recentRevision) ? pinnedIndex : best;
                    return downloadIndex(session, latest);
                }
                // Legacy backups may not have captions. Compare their parsed revisions instead of
                // guessing from message order, which could silently roll back a newer index.
                DriveIndex pinnedData = downloadIndex(session, pinnedIndex);
                DriveIndex recentData = downloadIndex(session, best);
                return IndexBackupSelector.isPreferred(pinnedIndex.id, pinnedData.revision,
                        best.id, recentData.revision) ? pinnedData : recentData;
            }
            if (oldest == Long.MAX_VALUE || oldest >= fromMessageId && fromMessageId != 0) break;
            fromMessageId = oldest;
        }
        return pinnedIndex == null ? DriveIndex.empty() : downloadIndex(session, pinnedIndex);
    }

    private static DriveIndex downloadIndex(TelegramSession session, TdApi.Message message) throws Exception {
        TdApi.File source = fileFor(message.content);
        if (source == null) throw new IOException("Pinned Tele2Drive index message has no document.");
        TdApi.File downloaded = (TdApi.File) session.request(new TdApi.DownloadFile(source.id, 32, 0, 0, true));
        if (downloaded.local == null || !downloaded.local.isDownloadingCompleted || downloaded.local.path == null) {
            throw new IOException("The Tele2Drive index backup did not download completely.");
        }
        return DriveIndex.parse(readUtf8Bounded(new File(downloaded.local.path), 64 * 1024 * 1024));
    }

    private static DriveBackfill.Result importChannelMessagesAfterCursor(TelegramSession session, long chatId,
                                                                          DriveIndex base, DriveIndex cached) throws Exception {
        DriveBackfill.History history = new DriveBackfill.History() {
            @Override public DriveBackfill.Page page(long fromMessageId, int limit) throws Exception {
                TdApi.Messages page = (TdApi.Messages) session.request(
                        new TdApi.GetChatHistory(chatId, fromMessageId, 0, limit, false));
                List<DriveBackfill.Message> messages = new ArrayList<>();
                for (TdApi.Message message : page.messages) {
                    DriveItem.MediaInfo media = mediaInfo(message);
                    messages.add(new DriveBackfill.Message(message.id, message.date,
                            media == null ? null : media.name, media == null ? 0 : media.size,
                            media != null, media != null && INDEX_FILE_NAME.equals(media.name)));
                }
                return new DriveBackfill.Page(messages);
            }
        };
        return DriveBackfill.scan(history, base, cached, HISTORY_PAGE, MAX_BACKFILL_FILES);
    }

    private TdApi.Message waitForSentMessage(TdApi.Message initial) throws Exception {
        return waitForSentMessage(initial, null);
    }

    private TdApi.Message waitForSentMessage(TdApi.Message initial, TransferListener listener) throws Exception {
        TdApi.Message current = initial;
        for (int attempt = 0; attempt < 300; attempt++) {
            if (current.sendingState == null) {
                progress(listener, "Telegram upload received", 90);
                return current;
            }
            if (current.sendingState instanceof TdApi.MessageSendingStateFailed) {
                TdApi.Error error = ((TdApi.MessageSendingStateFailed) current.sendingState).error;
                String message = error == null || error.message == null ? "unknown error" : error.message;
                throw new IOException("Telegram upload failed: " + SafeText.redact(message));
            }
            if (listener != null && listener.isCancelled()) {
                TdApi.File file = fileFor(current.content);
                boolean cancelled = file != null && cancelUploadFile(file.id);
                throw new IOException(cancelled
                        ? "Telegram upload cancelled. The message may remain in channel history; refresh before retrying."
                        : "Could not confirm Telegram cancelled this upload. Check the channel before retrying to avoid duplicates.");
            }
            progress(listener, "Uploading to Telegram…", 72);
            Thread.sleep(1000);
            TdApi.Object result = session.request(new TdApi.GetMessage(mainChannelId, initial.id));
            if (result instanceof TdApi.Message) current = (TdApi.Message) result;
        }
        throw new IOException("Telegram upload is still pending. Check the channel before trying again to avoid duplicates.");
    }

    private boolean cancelUploadFile(int fileId) {
        try {
            Class<?> type = Class.forName(TdApi.class.getName() + "$CancelUploadFile");
            Object function;
            try {
                function = type.getConstructor(int.class, boolean.class).newInstance(fileId, false);
            } catch (NoSuchMethodException noTwoArgConstructor) {
                function = type.getConstructor().newInstance();
                type.getField("fileId").setInt(function, fileId);
                try { type.getField("onlyIfPending").setBoolean(function, false); } catch (NoSuchFieldException ignored) { }
            }
            if (!(function instanceof TdApi.Function<?>)) return false;
            TdApi.Object response = session.request((TdApi.Function<?>) function);
            return !(response instanceof TdApi.Error);
        } catch (Exception ignored) { return false; }
    }

    private static TdApi.File fileFor(TdApi.MessageContent content) {
        if (content instanceof TdApi.MessageDocument) return ((TdApi.MessageDocument) content).document.document;
        if (content instanceof TdApi.MessagePhoto) {
            TdApi.PhotoSize[] sizes = ((TdApi.MessagePhoto) content).photo.sizes;
            TdApi.PhotoSize best = null;
            for (TdApi.PhotoSize size : sizes) if (best == null || size.width * (long) size.height > best.width * (long) best.height) best = size;
            return best == null ? null : best.photo;
        }
        if (content instanceof TdApi.MessageVideo) return ((TdApi.MessageVideo) content).video.video;
        if (content instanceof TdApi.MessageAudio) return ((TdApi.MessageAudio) content).audio.audio;
        if (content instanceof TdApi.MessageAnimation) return ((TdApi.MessageAnimation) content).animation.animation;
        if (content instanceof TdApi.MessageVideoNote) return ((TdApi.MessageVideoNote) content).videoNote.video;
        if (content instanceof TdApi.MessageVoiceNote) return ((TdApi.MessageVoiceNote) content).voiceNote.voice;
        return null;
    }

    private static String documentName(TdApi.MessageContent content) {
        if (content instanceof TdApi.MessageDocument) return ((TdApi.MessageDocument) content).document.fileName;
        return null;
    }

    private static long indexRevision(TdApi.Message message) {
        if (!(message.content instanceof TdApi.MessageDocument)) return -1;
        TdApi.FormattedText caption = ((TdApi.MessageDocument) message.content).caption;
        return caption == null ? -1 : IndexBackupSelector.revisionFromCaption(caption.text);
    }

    private static DriveItem.MediaInfo mediaInfo(TdApi.Message message) {
        if (message.content instanceof TdApi.MessageDocument) {
            TdApi.Document doc = ((TdApi.MessageDocument) message.content).document;
            String name = doc.fileName == null || doc.fileName.isEmpty() ? "file_" + message.id : doc.fileName;
            return new DriveItem.MediaInfo(name, doc.document.size);
        }
        if (message.content instanceof TdApi.MessagePhoto) {
            TdApi.PhotoSize[] sizes = ((TdApi.MessagePhoto) message.content).photo.sizes;
            long size = 0;
            for (TdApi.PhotoSize photo : sizes) size = Math.max(size, photo.photo.size);
            String stamp = new SimpleDateFormat("yyyy-MM-dd_HHmmss", Locale.ROOT).format(new Date(Math.max(0, message.date) * 1000L));
            return new DriveItem.MediaInfo("foto_" + stamp + "_" + message.id + ".jpg", size);
        }
        if (message.content instanceof TdApi.MessageVideo) {
            TdApi.Video video = ((TdApi.MessageVideo) message.content).video;
            return new DriveItem.MediaInfo(fallbackName(video.fileName, "video_" + message.id + ".mp4"), video.video.size);
        }
        if (message.content instanceof TdApi.MessageAudio) {
            TdApi.Audio audio = ((TdApi.MessageAudio) message.content).audio;
            return new DriveItem.MediaInfo(fallbackName(audio.fileName, "audio_" + message.id + ".ogg"), audio.audio.size);
        }
        if (message.content instanceof TdApi.MessageAnimation) {
            TdApi.Animation animation = ((TdApi.MessageAnimation) message.content).animation;
            return new DriveItem.MediaInfo(fallbackName(animation.fileName, "animation_" + message.id + ".mp4"), animation.animation.size);
        }
        if (message.content instanceof TdApi.MessageVideoNote) {
            TdApi.VideoNote video = ((TdApi.MessageVideoNote) message.content).videoNote;
            return new DriveItem.MediaInfo("video_note_" + message.id + ".mp4", video.video.size);
        }
        if (message.content instanceof TdApi.MessageVoiceNote) {
            TdApi.VoiceNote voice = ((TdApi.MessageVoiceNote) message.content).voiceNote;
            return new DriveItem.MediaInfo("voice_" + message.id + ".ogg", voice.voice.size);
        }
        return null;
    }

    private static String fallbackName(String preferred, String fallback) {
        return preferred == null || preferred.trim().isEmpty() ? fallback : preferred;
    }

    private static String readUtf8Bounded(File file, int maxBytes) throws IOException {
        if (file.length() > maxBytes) throw new IOException("Tele2Drive index backup is too large to load safely.");
        try (InputStream input = new FileInputStream(file); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[32 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return new String(output.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static String displayName(ContentResolver resolver, Uri uri) throws IOException {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) {
                    String name = cursor.getString(index);
                    if (name != null && !name.trim().isEmpty()) return name;
                }
            }
        }
        return "upload.bin";
    }

    private static long contentSize(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (index >= 0 && !cursor.isNull(index)) return cursor.getLong(index);
            }
        } catch (Exception ignored) { }
        return -1;
    }

    private static long copyUriToFile(ContentResolver resolver, Uri uri, File dest,
                                      TransferListener listener, long expectedSize) throws IOException {
        try (InputStream input = resolver.openInputStream(uri); FileOutputStream output = new FileOutputStream(dest)) {
            if (input == null) throw new FileNotFoundException("The selected file cannot be opened.");
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            int count;
            while ((count = input.read(buffer)) != -1) {
                checkCancelled(listener);
                total += count;
                output.write(buffer, 0, count);
                if (expectedSize > 0) progress(listener, "Copying file to secure storage…", (int) Math.min(34, 3 + total * 31 / expectedSize));
            }
            output.getFD().sync();
            return total;
        }
    }

    private static void encryptFile(File source, File destination, byte[] key, String iv,
                                    TransferListener listener) throws Exception {
        Cipher cipher = Tele2DriveCrypto.ctrEncryptCipher(key, iv);
        try (InputStream input = new FileInputStream(source);
             CipherOutputStream output = new CipherOutputStream(new FileOutputStream(destination), cipher)) {
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            int count;
            while ((count = input.read(buffer)) != -1) {
                checkCancelled(listener);
                output.write(buffer, 0, count);
                total += count;
                long length = source.length();
                if (length > 0) progress(listener, "Encrypting before upload…", 38 + (int) Math.min(25, total * 25 / length));
            }
        }
    }

    private static void progress(TransferListener listener, String stage, int percent) {
        if (listener != null) listener.onProgress(stage, Math.max(0, Math.min(100, percent)));
    }

    private static void checkCancelled(TransferListener listener) throws IOException {
        if (listener != null && listener.isCancelled()) throw new IOException("Upload cancelled. No new file was added.");
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) digest.update(buffer, 0, count);
        }
        StringBuilder hex = new StringBuilder(64);
        for (byte b : digest.digest()) hex.append(String.format(Locale.ROOT, "%02x", b & 0xff));
        return hex.toString();
    }

    private static String safeName(String name, long messageId) {
        return DriveIndex.safeFileName(name, messageId);
    }

    private static final class Discovery {
        final long channelId;
        final Map<String, Long> chatIdsByRef;
        Discovery(long channelId, Map<String, Long> chatIdsByRef) {
            this.channelId = channelId;
            this.chatIdsByRef = chatIdsByRef;
        }
    }
}
