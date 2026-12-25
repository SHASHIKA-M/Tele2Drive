package com.shashika.tele2drive.android.drive;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Platform-neutral bounded scanner for messages in the main Telegram storage channel. */
final class DriveBackfill {
    private DriveBackfill() { }

    interface History {
        Page page(long fromMessageId, int limit) throws Exception;
    }

    /** A message converted from TDLib so the scanning policy can be tested without Android. */
    static final class Message {
        final long id;
        final long date;
        final String name;
        final long size;
        final boolean media;
        final boolean indexBackup;

        Message(long id, long date, String name, long size, boolean media, boolean indexBackup) {
            this.id = id;
            this.date = date;
            this.name = name;
            this.size = Math.max(0, size);
            this.media = media;
            this.indexBackup = indexBackup;
        }
    }

    static final class Page {
        final List<Message> messages;

        Page(List<Message> messages) {
            this.messages = messages == null ? Collections.emptyList()
                    : Collections.unmodifiableList(new ArrayList<>(messages));
        }
    }

    static final class Result {
        final DriveIndex index;
        final boolean scanComplete;

        Result(DriveIndex index, boolean scanComplete) {
            this.index = index;
            this.scanComplete = scanComplete;
        }
    }

    /**
     * Scans newest to oldest, stopping at the base cursor or the new-file budget.
     * The cached snapshot contributes known message IDs only; it does not advance the cursor.
     * This lets a later discovery skip files imported by an earlier truncated pass and continue
     * towards older messages instead of importing the same newest files forever.
     */
    static Result scan(History history, DriveIndex base, DriveIndex cached,
                       int pageSize, int maxNewFiles) throws Exception {
        if (history == null || base == null) throw new IllegalArgumentException("Backfill history and base index are required.");
        Page latest = history.page(0, 1);
        if (latest.messages.isEmpty()) return new Result(base, true);
        long checkpoint = latest.messages.get(0).id;
        long cursor = base.mainChannelLastId;
        if (checkpoint <= cursor) return new Result(base, true);

        Set<Long> knownMessages = mainMessageIds(base);
        if (cached != null) knownMessages.addAll(mainMessageIds(cached));
        DriveIndex result = base;
        long fromMessageId = 0;
        boolean reachedCursor = false;
        boolean scanComplete = false;
        int newFiles = 0;
        while (newFiles < maxNewFiles) {
            Page page = history.page(fromMessageId, pageSize);
            if (page.messages.isEmpty()) { scanComplete = true; break; }
            long oldest = Long.MAX_VALUE;
            for (Message message : page.messages) {
                oldest = Math.min(oldest, message.id);
                if (message.id > checkpoint) continue;
                if (message.id <= cursor) { reachedCursor = true; continue; }
                if (knownMessages.contains(message.id)) continue;
                if (!message.media || message.indexBackup) continue;
                int previousSize = result.size();
                result = result.withMainChannelFileForBackfill(message.name, message.id, message.size,
                        Math.max(0, message.date) * 1000L);
                knownMessages.add(message.id);
                if (result.size() > previousSize) newFiles++;
            }
            if (reachedCursor || oldest == Long.MAX_VALUE) { scanComplete = true; break; }
            if (fromMessageId != 0 && oldest >= fromMessageId) {
                throw new IOException("Telegram history pagination did not advance.");
            }
            fromMessageId = oldest;
        }
        // A truncated pass leaves the cursor unchanged. Already indexed files, cached files,
        // text-only messages, and index backups do not consume the next pass's new-file budget.
        DriveIndex updated = result.advanceMainChannelCursorAfterScan(checkpoint, scanComplete);
        return new Result(updated, scanComplete);
    }

    private static Set<Long> mainMessageIds(DriveIndex index) {
        Set<Long> ids = new HashSet<>();
        for (DriveItem item : index.allItems()) for (DriveItem.Part part : item.parts)
            if (part.channelType == null || part.channelType.isEmpty()) ids.add(part.messageId);
        return ids;
    }
}
