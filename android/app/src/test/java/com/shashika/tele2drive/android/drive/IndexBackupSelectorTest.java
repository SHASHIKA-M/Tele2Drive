package com.shashika.tele2drive.android.drive;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class IndexBackupSelectorTest {
    @Test public void higherRevisionWinsEvenWhenMessageIsOlder() {
        assertTrue(IndexBackupSelector.isPreferred(100, 12, 200, 11));
        assertFalse(IndexBackupSelector.isPreferred(200, 11, 100, 12));
    }

    @Test public void sameRevisionUsesNewerMessageAsTieBreaker() {
        assertTrue(IndexBackupSelector.isPreferred(200, 12, 100, 12));
        assertFalse(IndexBackupSelector.isPreferred(100, 12, 200, 12));
    }

    @Test public void unknownRevisionFallsBackToMessageOrder() {
        assertTrue(IndexBackupSelector.isPreferred(200, -1, 100, 12));
        assertFalse(IndexBackupSelector.isPreferred(100, -1, 200, 12));
    }

    @Test public void readsRevisionCaptionAndRejectsMalformedValues() {
        assertEquals(42, IndexBackupSelector.revisionFromCaption("#teledisco-v1 index rev 42"));
        assertEquals(7, IndexBackupSelector.revisionFromCaption("backup #teledisco-v1 index rev 7 complete"));
        assertEquals(-1, IndexBackupSelector.revisionFromCaption(null));
        assertEquals(-1, IndexBackupSelector.revisionFromCaption("#teledisco-v1 index rev unknown"));
        assertEquals(-1, IndexBackupSelector.revisionFromCaption("#teledisco-v1 index rev 999999999999999999999"));
    }
}
