package com.shashika.tele2drive.android.drive;

import org.json.JSONException;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.*;

public final class DriveIndexTest {
    private static final String SAMPLE = "{"
            + "\"meta\":{\"mainChannelLastId\":42},"
            + "\"nodes\":["
            + "{\"path\":\"/Docs\",\"type\":\"dir\"},"
            + "{\"path\":\"/Docs/Report.pdf\",\"type\":\"file\",\"size\":2048,\"mtime\":100,"
            + "\"parts\":[{\"msgId\":7,\"size\":2048}]},"
            + "{\"path\":\"/photo.jpg\",\"type\":\"file\",\"size\":512,\"mtime\":200,"
            + "\"parts\":[{\"msgId\":8,\"size\":512}]},"
            + "{\"path\":\"/video.mp4\",\"type\":\"file\",\"size\":4096,\"mtime\":50,"
            + "\"parts\":[{\"msgId\":9,\"size\":4096}]}"
            + "]}";

    @Test public void parsesIndexAndBuildsFolderTree() throws Exception {
        DriveIndex index = DriveIndex.parse(SAMPLE);
        assertEquals(3, index.size());
        assertEquals(42, index.mainChannelLastId);
        assertTrue(index.get("/Docs").directory);
        assertEquals("Report.pdf", index.get("/Docs/Report.pdf").name);
        assertEquals(1, index.children("/Docs").size());
        assertEquals(3, index.children("/").size());
    }

    @Test public void searchIsCaseInsensitiveAndIncludesNestedPaths() throws Exception {
        DriveIndex index = DriveIndex.parse(SAMPLE);
        List<DriveItem> results = index.search("REPORT");
        assertEquals(1, results.size());
        assertEquals("/Docs/Report.pdf", results.get(0).path);
        assertEquals(1, index.search(".mp").size());
        assertTrue(index.search("   ").isEmpty());
    }

    @Test public void sortsBySizeAndModificationTime() throws Exception {
        DriveIndex index = DriveIndex.parse(SAMPLE);
        List<DriveItem> bySize = index.children("/", DriveIndex.SortOrder.SIZE_DESC);
        assertEquals("video.mp4", bySize.get(1).name);
        assertEquals("Report.pdf", bySize.get(2).name);
        assertEquals("photo.jpg", bySize.get(3).name);
        List<DriveItem> newest = index.children("/", DriveIndex.SortOrder.MODIFIED_NEWEST);
        assertEquals("photo.jpg", newest.get(1).name);
    }

    @Test public void rejectsTraversalPaths() {
        try {
            DriveIndex.parse("{\"nodes\":[{\"path\":\"/../secret\",\"type\":\"file\"}]}");
            fail("Traversal path must be rejected");
        } catch (JSONException | IllegalArgumentException expected) {
            // Expected: malformed or unsafe index paths are not accepted.
        }
    }

    @Test public void rejectsCaseInsensitiveDuplicatePaths() {
        try {
            DriveIndex.parse("{\"nodes\":["
                    + "{\"path\":\"/Docs/A.txt\",\"type\":\"file\"},"
                    + "{\"path\":\"/docs/a.TXT\",\"type\":\"file\"}]}");
            fail("Case-insensitive duplicate paths must be rejected");
        } catch (JSONException expected) {
            assertTrue(expected.getMessage().contains("Duplicate"));
        }
    }

    @Test public void sanitizesWindowsReservedNamesAndInvalidCharacters() {
        assertEquals("_CON.txt", DriveIndex.safeFileName("CON.txt", 1));
        assertEquals("a_b_c.txt", DriveIndex.safeFileName("a:b?c.txt", 2));
        assertEquals("file_3", DriveIndex.safeFileName("..", 3));
    }

    @Test public void preservesMainChannelCursorWhenAddingAnUpload() throws Exception {
        DriveIndex index = DriveIndex.parse(SAMPLE).withMainChannelFile("photo.jpg", 99, 12, 300);
        assertTrue(index.mainChannelLastId >= 99);
        assertNotNull(index.byMessageId(99));
        assertEquals("photo (2).jpg", index.byMessageId(99).name);
    }
}
