package com.shashika.tele2drive.android.drive;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public final class DriveBackfillTest {
    @Test public void cachedSnapshotLetsBoundedBackfillContinueAcrossPasses() throws Exception {
        List<DriveBackfill.Message> messages = new ArrayList<>();
        for (long id = 5; id >= 1; id--) messages.add(media(id));
        FakeHistory history = new FakeHistory(messages);
        DriveIndex remote = DriveIndex.empty();

        DriveBackfill.Result first = DriveBackfill.scan(history, remote, null, 2, 2);
        assertFalse(first.scanComplete);
        assertEquals(0L, first.index.mainChannelLastId);
        assertEquals(2, first.index.size());
        assertNotNull(first.index.byMessageId(5));
        assertNotNull(first.index.byMessageId(4));
        assertNull(first.index.byMessageId(3));

        DriveBackfill.Result second = DriveBackfill.scan(history, remote, first.index, 2, 2);
        assertFalse(second.scanComplete);
        assertEquals(0L, second.index.mainChannelLastId);
        assertEquals("cached=" + first.index.toJsonString() + ", second=" + second.index.toJsonString(), 4, second.index.size());
        assertNotNull(second.index.byMessageId(3));
        assertNotNull(second.index.byMessageId(2));
        assertNull(second.index.byMessageId(1));

        DriveBackfill.Result third = DriveBackfill.scan(history, remote, second.index, 2, 2);
        assertTrue(third.scanComplete);
        assertEquals(5, third.index.size());
        assertEquals(5L, third.index.mainChannelLastId);
        for (long id = 1; id <= 5; id++) assertNotNull(third.index.byMessageId(id));
    }

    @Test public void textAndIndexBackupsDoNotConsumeTheNewFileBudget() throws Exception {
        List<DriveBackfill.Message> messages = new ArrayList<>();
        messages.add(media(5));
        messages.add(new DriveBackfill.Message(4, 1700000000L, null, 0, false, false));
        messages.add(new DriveBackfill.Message(3, 1700000000L, "teledisco-indice.json", 100, true, true));
        messages.add(media(2));
        messages.add(media(1));
        FakeHistory history = new FakeHistory(messages);

        DriveBackfill.Result result = DriveBackfill.scan(history, DriveIndex.empty(), null, 10, 4);
        assertTrue(result.scanComplete);
        assertEquals(3, result.index.size());
        assertNotNull(result.index.byMessageId(5));
        assertNotNull(result.index.byMessageId(2));
        assertNotNull(result.index.byMessageId(1));
        assertNull(result.index.byMessageId(3));
        assertNull(result.index.byMessageId(4));
        assertEquals(5L, result.index.mainChannelLastId);
    }

    @Test public void emptyChannelCompletesWithoutChangingTheBase() throws Exception {
        DriveIndex base = DriveIndex.empty().advanceMainChannelCursor(8);
        DriveBackfill.Result result = DriveBackfill.scan(new FakeHistory(Collections.emptyList()), base, null, 100, 100);
        assertTrue(result.scanComplete);
        assertEquals(8L, result.index.mainChannelLastId);
        assertEquals(0, result.index.size());
    }

    private static DriveBackfill.Message media(long id) {
        return new DriveBackfill.Message(id, 1700000000L, "file_" + id + ".txt", 1, true, false);
    }

    /** Simulates TDLib's newest-first history and offset_id pagination. */
    private static final class FakeHistory implements DriveBackfill.History {
        private final List<DriveBackfill.Message> messages;

        FakeHistory(List<DriveBackfill.Message> messages) {
            this.messages = messages;
        }

        @Override public DriveBackfill.Page page(long fromMessageId, int limit) {
            if (limit <= 0) return new DriveBackfill.Page(Collections.emptyList());
            List<DriveBackfill.Message> page = new ArrayList<>();
            for (DriveBackfill.Message message : messages) {
                if (fromMessageId != 0 && message.id >= fromMessageId) continue;
                page.add(message);
                if (page.size() == limit) break;
            }
            return new DriveBackfill.Page(page);
        }
    }
}
