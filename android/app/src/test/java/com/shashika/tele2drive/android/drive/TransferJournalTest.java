package com.shashika.tele2drive.android.drive;

import org.junit.Test;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public final class TransferJournalTest {
    @Test public void interruptedUploadsRequireVerificationAndHistoryIsBounded() throws Exception {
        File folder = Files.createTempDirectory("tele2drive-journal-test").toFile();
        try {
            File file = new File(folder, "journal.json");
            TransferJournal journal = new TransferJournal(file, 42, 2);
            String one = journal.beginUpload("private filename.txt", 3);
            String two = journal.beginUpload("second.txt", 10);
            assertTrue(journal.finish(one, true, false));
            assertFalse(journal.finish(one, false, false));

            TransferJournal restarted = new TransferJournal(file, 42, 2);
            TransferJournal.Summary summary = restarted.summary();
            assertEquals(1, summary.counts.get("RequiresUserAction").intValue());
            assertFalse(restarted.finish(two, false, false));

            restarted.beginUpload("third.txt", 1);
            summary = restarted.summary();
            assertEquals(2, summary.count);
            assertFalse(summary.recent.toString().contains(folder.getAbsolutePath()));
            assertTrue(file.exists());
        } finally {
            deleteRecursively(folder);
        }
    }

    @Test public void uncertainOutcomeCannotBeCompletedAutomatically() throws Exception {
        File folder = Files.createTempDirectory("tele2drive-journal-uncertain-test").toFile();
        try {
            File file = new File(folder, "journal.json");
            TransferJournal journal = new TransferJournal(file, 42);
            String id = journal.beginUpload("uncertain.txt", 12);
            assertTrue(journal.requiresUserAction(id, "Verify the Telegram channel."));
            assertFalse(journal.finish(id, true, false));

            TransferJournal restarted = new TransferJournal(file, 42);
            assertEquals(1, restarted.summary().counts.get("RequiresUserAction").intValue());
            assertEquals("Verify the Telegram channel.",
                    restarted.summary().recent.get(0).optString("reason"));
            assertNotNull(restarted.warning());
        } finally {
            deleteRecursively(folder);
        }
    }

    @Test public void corruptJournalIsPreservedAndBlocksUploads() throws Exception {
        File folder = Files.createTempDirectory("tele2drive-journal-corrupt-test").toFile();
        try {
            File file = new File(folder, "journal.json");
            byte[] broken = "{broken".getBytes(StandardCharsets.UTF_8);
            Files.write(file.toPath(), broken);
            TransferJournal journal = new TransferJournal(file, 42);
            assertFalse(journal.isAvailable());
            assertNotNull(journal.warning());
            try {
                journal.beginUpload("blocked.txt", 1);
                fail("A corrupt journal must block new uploads.");
            } catch (IOException expected) { }
            assertEquals("{broken", new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
        } finally {
            deleteRecursively(folder);
        }
    }

    @Test public void journalIsChannelScopedAndTerminalStatesPersist() throws Exception {
        File folder = Files.createTempDirectory("tele2drive-journal-channel-test").toFile();
        try {
            File file = new File(folder, "journal.json");
            TransferJournal journal = new TransferJournal(file, 42);
            String failed = journal.beginUpload("failed.txt", 1);
            assertTrue(journal.finish(failed, false, false));
            String cancelled = journal.beginUpload("cancelled.txt", 1);
            assertTrue(journal.finish(cancelled, false, true));

            TransferJournal restarted = new TransferJournal(file, 42);
            assertEquals(1, restarted.summary().counts.get("Failed").intValue());
            assertEquals(1, restarted.summary().counts.get("Cancelled").intValue());
            assertNull(restarted.warning());

            TransferJournal otherChannel = new TransferJournal(file, 99);
            assertFalse(otherChannel.isAvailable());
            assertEquals(2, restarted.summary().count);
        } finally {
            deleteRecursively(folder);
        }
    }

    private static void deleteRecursively(File file) {
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) for (File child : children) deleteRecursively(child);
        }
        file.delete();
    }
}
