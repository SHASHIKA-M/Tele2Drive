package com.shashika.tele2drive.android.drive;

import com.shashika.tele2drive.android.security.FileKeyVault;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public final class DriveIndexTest {
    private static boolean hasRecycleBinEntry(DriveIndex index, String id) {
        JSONArray bin = index.recycleBin();
        for (int i = 0; i < bin.length(); i++) {
            JSONObject entry = bin.optJSONObject(i);
            if (entry != null && id.equals(entry.optString("id"))) return true;
        }
        return false;
    }

    private String desktopFixture() {
        return "{\"app\":\"xerife-teledisco\",\"version\":1,\"rev\":7,\"savedAt\":99,"
                + "\"nodes\":[{\"path\":\"/\",\"type\":\"dir\",\"mtime\":1,\"ctime\":1},"
                + "{\"path\":\"/Folder\",\"type\":\"dir\",\"mtime\":10,\"ctime\":8},"
                + "{\"path\":\"/Folder/locked.bin\",\"type\":\"file\",\"size\":5,\"mtime\":12,\"ctime\":9,"
                + "\"sha256\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\","
                + "\"customDesktopField\":\"keep\",\"parts\":[{\"msgId\":42,\"size\":5,\"cx\":\"AAECAwQFBgcICQoLDA0ODw==\",\"dono\":true}]}],"
                + "\"meta\":{\"mainChannelLastId\":50,\"cifra\":{\"v\":1,\"id\":\"abcdef0123456789\",\"sal\":\"AA==\","
                + "\"iv\":\"AA==\",\"chave\":\"AA==\",\"tag\":\"AA==\",\"at\":4},\"sync\":{\"preserve\":true}}}";
    }

    @Test public void roundTripsDesktopMetadataEncryptionAndUnknownFields() throws Exception {
        DriveIndex index = DriveIndex.parse(desktopFixture());
        DriveItem item = index.get("/folder/LOCKED.bin");
        assertNotNull(item);
        assertEquals("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", item.sha256);
        assertEquals("AAECAwQFBgcICQoLDA0ODw==", item.parts.get(0).cipherIv);
        assertTrue(item.parts.get(0).owned);
        assertNotNull(index.encryptionVault());
        assertEquals(2, index.allItems().size());

        DriveIndex reread = DriveIndex.parse(index.toJsonString());
        assertEquals(50, reread.mainChannelLastId);
        assertEquals("keep", reread.get("/Folder/locked.bin").sourceJson.optString("customDesktopField"));
        assertEquals("abcdef0123456789", reread.encryptionVault().id);
        assertTrue(reread.metadata().optJSONObject("sync").optBoolean("preserve"));
    }

    @Test public void writesEncryptedMainChannelPartWithDesktopFields() throws Exception {
        DriveIndex index = DriveIndex.empty().withMainChannelFile("report.pdf", 77, 123, 456,
                "AAECAwQFBgcICQoLDA0ODw==", "b".repeat(64));
        DriveIndex parsed = DriveIndex.parse(index.toJsonString());
        DriveItem saved = parsed.byMessageId(77);
        assertNotNull(saved);
        assertEquals("/report.pdf", saved.path);
        assertEquals("AAECAwQFBgcICQoLDA0ODw==", saved.parts.get(0).cipherIv);
        assertEquals("b".repeat(64), saved.sha256);
        assertTrue(parsed.mainChannelLastId >= 77);
        assertTrue(parsed.revision > 0);
    }

    @Test public void moveToRecycleBinCanRestoreEncryptedFolderAndPartMetadata() throws Exception {
        DriveIndex index = DriveIndex.parse(desktopFixture());
        DriveIndex.RecycleResult trashed = index.moveToRecycleBin("/Folder");
        assertNull(trashed.index.get("/Folder"));
        assertEquals(1, trashed.index.recycleBin().length());
        assertTrue(trashed.index.metadata().optJSONObject("tombstones").has("/folder"));

        DriveIndex restored = trashed.index.restoreFromRecycleBin(trashed.id);
        DriveItem file = restored.get("/Folder/locked.bin");
        assertNotNull(file);
        assertEquals("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", file.sha256);
        assertEquals("AAECAwQFBgcICQoLDA0ODw==", file.parts.get(0).cipherIv);
        assertEquals(0, restored.recycleBin().length());
        assertFalse(restored.metadata().has("tombstones"));
    }

    @Test public void localSnapshotMergeHonorsRemoteTombstonesAndKeepsNewLocalItems() throws Exception {
        DriveIndex local = DriveIndex.empty()
                .withMainChannelFile("local.txt", 11, 3, 200)
                .withMainChannelFile("deleted.txt", 12, 4, 100);
        JSONObject remoteJson = new JSONObject(DriveIndex.empty().toJsonString());
        remoteJson.put("meta", new JSONObject().put("mainChannelLastId", 20)
                .put("tombstones", new JSONObject().put("/deleted.txt", 150)));
        DriveIndex remote = DriveIndex.parse(remoteJson.toString());
        DriveIndex merged = DriveIndex.mergeSnapshots(local, remote);
        assertNotNull(merged.get("/local.txt"));
        assertNull(merged.get("/deleted.txt"));
        assertEquals(20, merged.mainChannelLastId);
    }

    @Test public void localTombstonePreventsRemoteItemResurrection() throws Exception {
        DriveIndex local = DriveIndex.empty().withMainChannelFile("deleted.txt", 12, 4, 100);
        DriveIndex deleted = local.moveToRecycleBin("/deleted.txt").index;
        DriveIndex remote = DriveIndex.empty().withMainChannelFile("deleted.txt", 12, 4, 100);
        DriveIndex merged = DriveIndex.mergeSnapshots(deleted, remote);
        assertNull(merged.get("/deleted.txt"));
        assertTrue(merged.metadata().optJSONObject("tombstones").has("/deleted.txt"));
    }

    @Test public void newerRemoteRecreationClearsStaleLocalTombstone() throws Exception {
        long now = System.currentTimeMillis();
        DriveIndex local = DriveIndex.empty().withMainChannelFile("recreated.txt", 12, 4, 100);
        DriveIndex deleted = local.moveToRecycleBin("/recreated.txt").index;
        DriveIndex remote = DriveIndex.empty().withMainChannelFile("recreated.txt", 13, 4, now + 10000);
        DriveIndex merged = DriveIndex.mergeSnapshots(deleted, remote);
        assertNotNull(merged.get("/recreated.txt"));
        assertFalse(merged.metadata().has("tombstones"));
    }

    @Test public void newerLocalRecreationClearsStaleRemoteTombstone() throws Exception {
        long now = System.currentTimeMillis();
        DriveIndex remote = DriveIndex.empty().withMainChannelFile("recreated.txt", 12, 4, 100);
        DriveIndex deletedRemote = remote.moveToRecycleBin("/recreated.txt").index;
        DriveIndex local = DriveIndex.empty().withMainChannelFile("recreated.txt", 13, 4, now + 10000);
        DriveIndex merged = DriveIndex.mergeSnapshots(local, deletedRemote);
        assertNotNull(merged.get("/recreated.txt"));
        assertFalse(merged.metadata().has("tombstones"));
    }

    @Test public void zeroTimestampItemSurvivesMergeWithoutTombstone() throws Exception {
        DriveIndex local = DriveIndex.empty().withMainChannelFile("zero.txt", 1, 0, 0);
        DriveIndex merged = DriveIndex.mergeSnapshots(local, DriveIndex.empty());
        assertNotNull(merged.get("/zero.txt"));
    }

    @Test public void rejectsMalformedIndexEntriesInsteadOfSilentlyDroppingThem() throws Exception {
        String[] invalid = {
                "{\"nodes\":[null]}",
                "{\"nodes\":[{\"path\":\"/bad\",\"type\":\"file\",\"size\":1}]}",
                "{\"nodes\":[{\"path\":\"/bad\",\"type\":\"file\",\"size\":1,\"parts\":\"bad\"}]}",
                "{\"nodes\":[{\"path\":\"/bad\",\"type\":\"file\",\"size\":1,\"parts\":[null]}]}",
                "{\"nodes\":[{\"path\":\"/bad\",\"type\":\"file\",\"size\":1,\"parts\":[{\"msgId\":0,\"size\":1}]}]}",
                "{\"nodes\":[{\"path\":\"/bad\",\"type\":\"file\",\"size\":1,\"parts\":[{\"msgId\":1,\"size\":-1}]}]}",
                "{\"nodes\":[{\"path\":\"/bad\",\"type\":\"file\",\"size\":-1,\"parts\":[]}]}",
                "{\"nodes\":[{\"path\":\"/bad\",\"type\":\"unknown\"}]}",
                "{\"nodes\":[{\"path\":\"/\",\"type\":\"file\"}]}",
                "{\"nodes\":[],\"meta\":[]}"
        };
        for (String json : invalid) {
            try {
                DriveIndex.parse(json);
                fail("Malformed index must be rejected: " + json);
            } catch (org.json.JSONException | IllegalArgumentException expected) { }
        }

        DriveIndex validEmptyFile = DriveIndex.parse(
                "{\"nodes\":[{\"path\":\"/empty.txt\",\"type\":\"file\",\"size\":0,\"parts\":[]}]}");
        assertNotNull(validEmptyFile.get("/empty.txt"));
        assertTrue(validEmptyFile.get("/empty.txt").parts.isEmpty());
    }

    @Test public void mergeKeepsNewestEncryptionVaultAndDesktopTieBreaker() throws Exception {
        FileKeyVault oldVault = new FileKeyVault(1, "old-vault", "sal", "iv", "chave", "tag", 10);
        FileKeyVault newVault = new FileKeyVault(1, "new-vault", "sal", "iv", "chave", "tag", 20);
        DriveIndex oldIndex = DriveIndex.empty().withEncryptionVault(oldVault);
        DriveIndex newIndex = DriveIndex.empty().withEncryptionVault(newVault);
        assertEquals("new-vault", DriveIndex.mergeSnapshots(oldIndex, newIndex).encryptionVault().id);
        assertEquals("new-vault", DriveIndex.mergeSnapshots(newIndex, oldIndex).encryptionVault().id);

        FileKeyVault localTie = new FileKeyVault(1, "local-tie", "sal", "iv", "chave", "tag", 20);
        FileKeyVault remoteTie = new FileKeyVault(1, "remote-tie", "sal", "iv", "chave", "tag", 20);
        DriveIndex merged = DriveIndex.mergeSnapshots(
                DriveIndex.empty().withEncryptionVault(localTie),
                DriveIndex.empty().withEncryptionVault(remoteTie));
        assertEquals("local-tie", merged.encryptionVault().id);
    }

    @Test public void mergeSyncMetadataKeepsNewestChatAndHighestCursor() throws Exception {
        JSONObject localRoot = new JSONObject(desktopFixture());
        JSONObject localSync = new JSONObject().put("preserve", true).put("chats", new JSONObject()
                .put("self", new JSONObject().put("lastId", 50).put("at", 30).put("source", "local")));
        localRoot.optJSONObject("meta").put("sync", localSync);
        JSONObject remoteRoot = new JSONObject(DriveIndex.empty().toJsonString());
        JSONObject remoteSync = new JSONObject().put("preserve", false).put("chats", new JSONObject()
                .put("self", new JSONObject().put("lastId", 80).put("at", 20).put("source", "remote"))
                .put("other", new JSONObject().put("lastId", 9).put("at", 1)));
        remoteRoot.optJSONObject("meta").put("sync", remoteSync);

        DriveIndex merged = DriveIndex.mergeSnapshots(DriveIndex.parse(localRoot.toString()),
                DriveIndex.parse(remoteRoot.toString()));
        JSONObject sync = merged.metadata().optJSONObject("sync");
        assertTrue(sync.optBoolean("preserve"));
        JSONObject self = sync.optJSONObject("chats").optJSONObject("self");
        assertEquals("local", self.optString("source"));
        assertEquals(30, self.optLong("at"));
        assertEquals(80, self.optLong("lastId"));
        assertNotNull(sync.optJSONObject("chats").optJSONObject("other"));
    }

    @Test public void mergePastasMetadataKeepsChannelStateAndHighestCursor() throws Exception {
        JSONObject localRoot = new JSONObject(desktopFixture());
        JSONObject localEntry = new JSONObject().put("path", "/Folder").put("title", "Local")
                .put("ref", new JSONObject().put("type", "channel").put("id", "123").put("hash", "local"))
                .put("lastId", 50).put("at", 30).put("source", "local");
        localRoot.optJSONObject("meta").put("pastas", new JSONObject().put("/Folder", localEntry));
        JSONObject remoteRoot = new JSONObject(DriveIndex.empty().toJsonString());
        JSONObject remoteEntry = new JSONObject().put("path", "/RemoteFolder").put("title", "Remote")
                .put("ref", new JSONObject().put("type", "channel").put("id", "123").put("hash", "remote"))
                .put("lastId", 80).put("at", 20).put("source", "remote");
        JSONObject otherEntry = new JSONObject().put("path", "/Other").put("title", "Other")
                .put("ref", new JSONObject().put("type", "channel").put("id", "456"))
                .put("lastId", 9).put("at", 1);
        remoteRoot.optJSONObject("meta").put("pastas", new JSONObject()
                .put("/RemoteFolder", remoteEntry).put("/Other", otherEntry));

        DriveIndex merged = DriveIndex.mergeSnapshots(DriveIndex.parse(localRoot.toString()),
                DriveIndex.parse(remoteRoot.toString()));
        JSONObject pastas = merged.metadata().optJSONObject("pastas");
        assertEquals(2, pastas.length());
        JSONObject folder = pastas.optJSONObject("/folder");
        assertNotNull(folder);
        assertEquals("local", folder.optString("source"));
        assertEquals("/Folder", folder.optString("path"));
        assertEquals(30, folder.optLong("at"));
        assertEquals(80, folder.optLong("lastId"));
        assertNotNull(pastas.optJSONObject("/other"));
    }

    @Test public void explicitRecreationClearsStaleTombstone() throws Exception {
        DriveIndex deleted = DriveIndex.empty().withMainChannelFile("recreated.txt", 12, 4, 100)
                .moveToRecycleBin("/recreated.txt").index;
        DriveIndex recreated = deleted.withMainChannelFile("recreated.txt", 13, 4, 200);
        assertNotNull(recreated.get("/recreated.txt"));
        assertFalse(recreated.metadata().has("tombstones"));
    }

    @Test public void backfillHonorsDeletionTombstones() throws Exception {
        DriveIndex deleted = DriveIndex.empty().withMainChannelFile("old.txt", 12, 4, 100)
                .moveToRecycleBin("/old.txt").index;
        DriveIndex scanned = deleted.withMainChannelFileForBackfill("old.txt", 13, 4, 200);
        assertNull(scanned.get("/old.txt"));
        assertTrue(scanned.metadata().optJSONObject("tombstones").has("/old.txt"));

        DriveIndex recreated = deleted.withMainChannelFileForBackfill("old.txt", 13, 4,
                System.currentTimeMillis() + 10000);
        assertNotNull(recreated.get("/old.txt"));
        assertFalse(recreated.metadata().has("tombstones"));
    }

    @Test public void recycleBinEntriesMergeAcrossSnapshots() throws Exception {
        DriveIndex local = DriveIndex.empty().withMainChannelFile("local.txt", 1, 1, 100);
        DriveIndex.RecycleResult localTrash = local.moveToRecycleBin("/local.txt");
        DriveIndex remote = DriveIndex.empty().withMainChannelFile("remote.txt", 2, 1, 100);
        DriveIndex.RecycleResult remoteTrash = remote.moveToRecycleBin("/remote.txt");

        DriveIndex merged = DriveIndex.mergeSnapshots(localTrash.index, remoteTrash.index);
        assertEquals(2, merged.recycleBin().length());
        assertTrue(hasRecycleBinEntry(merged, localTrash.id));
        assertTrue(hasRecycleBinEntry(merged, remoteTrash.id));
    }

    @Test public void restoredItemSurvivesMergeWithStaleRemoteSnapshot() throws Exception {
        DriveIndex original = DriveIndex.empty().withMainChannelFile("stale.txt", 3, 1, 100);
        DriveIndex.RecycleResult trash = original.moveToRecycleBin("/stale.txt");
        DriveIndex staleRemote = trash.index;
        DriveIndex restored = staleRemote.restoreFromRecycleBin(trash.id);

        DriveIndex merged = DriveIndex.mergeSnapshots(restored, staleRemote);
        assertNotNull(merged.get("/stale.txt"));
        assertEquals(0, merged.recycleBin().length());
        assertTrue(merged.metadata().optJSONObject("recycleBinRemoved").has(trash.id));
    }

    @Test public void incompleteBackfillAndUploadsDoNotAdvanceCursor() throws Exception {
        DriveIndex base = DriveIndex.empty().advanceMainChannelCursor(10);
        DriveIndex scanned = base.withMainChannelFileForBackfill("backfill.txt", 20, 1, 100);
        assertNotNull(scanned.get("/backfill.txt"));
        assertEquals(10, scanned.mainChannelLastId);

        DriveIndex incomplete = scanned.advanceMainChannelCursorAfterScan(30, false);
        assertEquals(10, incomplete.mainChannelLastId);
        DriveIndex pendingUpload = incomplete.withMainChannelFileForUpload("upload.txt", 40, 1, 200, null, null);
        assertEquals(10, pendingUpload.mainChannelLastId);

        DriveIndex complete = scanned.advanceMainChannelCursorAfterScan(30, true);
        assertEquals(30, complete.mainChannelLastId);
        DriveIndex uploaded = complete.withMainChannelFileForUpload("upload.txt", 40, 1, 200, null, null);
        assertEquals(30, uploaded.mainChannelLastId);
        DriveIndex nextCompleteScan = uploaded.advanceMainChannelCursorAfterScan(40, true);
        assertEquals(40, nextCompleteScan.mainChannelLastId);
    }
}
