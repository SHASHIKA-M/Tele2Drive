package com.shashika.tele2drive.android.drive;

import org.junit.Test;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public final class DriveIndexCacheTest {
    @Test public void cacheRoundTripsAndSeparatesChannels() throws Exception {
        File folder = Files.createTempDirectory("tele2drive-cache-test").toFile();
        try {
            DriveIndexCache cache = new DriveIndexCache(new File(folder, "index.json"));
            DriveIndex index = DriveIndex.empty().withMainChannelFile("cached.txt", 7, 3, 100);
            cache.write(42, index);

            DriveIndex restored = cache.read(42);
            assertNotNull(restored.get("/cached.txt"));
            assertEquals(7, restored.byMessageId(7).parts.get(0).messageId);
            assertNull(cache.read(99));

            DriveIndex updated = index.withMainChannelFile("new.txt", 8, 2, 200);
            cache.write(42, updated);
            assertNotNull(cache.read(42).get("/new.txt"));
        } finally {
            deleteRecursively(folder);
        }
    }

    @Test public void interruptedTemporaryWritesPreserveCommittedSnapshot() throws Exception {
        File folder = Files.createTempDirectory("tele2drive-cache-interrupted-test").toFile();
        try {
            File file = new File(folder, "index.json");
            DriveIndexCache cache = new DriveIndexCache(file);
            DriveIndex original = DriveIndex.empty().withMainChannelFile("original.txt", 7, 3, 100);
            cache.write(42, original);

            // A directory at the temporary path forces the write to fail before replacement.
            File temporary = new File(file.getPath() + ".tmp");
            assertTrue(temporary.mkdir());
            try {
                cache.write(42, original.withMainChannelFile("new.txt", 8, 2, 200));
                fail("The interrupted write must be reported.");
            } catch (IOException expected) { }
            DriveIndex restored = cache.read(42);
            assertNotNull(restored.get("/original.txt"));
            assertNull(restored.get("/new.txt"));

            // A process can die after writing only part of a temporary file. It is never loaded.
            Files.write(temporary.toPath(), "partial json".getBytes(StandardCharsets.UTF_8));
            restored = cache.read(42);
            assertNotNull(restored.get("/original.txt"));
            assertNull(restored.get("/new.txt"));
        } finally {
            deleteRecursively(folder);
        }
    }

    @Test public void corruptCacheIsNotSilentlyDiscarded() throws Exception {
        File folder = Files.createTempDirectory("tele2drive-cache-corrupt-test").toFile();
        try {
            File file = new File(folder, "index.json");
            Files.write(file.toPath(), "not json".getBytes(StandardCharsets.UTF_8));
            DriveIndexCache cache = new DriveIndexCache(file);
            try {
                cache.read(42);
                fail("Corrupt cache must fail closed");
            } catch (IOException expected) {
                assertTrue(file.exists());
            }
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
