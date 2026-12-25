package com.shashika.tele2drive.android.drive;

/** Selects between pinned and timeline index backups without trusting message ID alone. */
final class IndexBackupSelector {
    private static final String REVISION_MARKER = "#teledisco-v1 index rev ";
    private static final long UNKNOWN_REVISION = -1;

    private IndexBackupSelector() { }

    static long revisionFromCaption(String caption) {
        if (caption == null) return UNKNOWN_REVISION;
        int marker = caption.lastIndexOf(REVISION_MARKER);
        if (marker < 0) return UNKNOWN_REVISION;
        int start = marker + REVISION_MARKER.length();
        int end = start;
        while (end < caption.length()) {
            char c = caption.charAt(end);
            if (c < '0' || c > '9') break;
            end++;
        }
        if (end == start) return UNKNOWN_REVISION;
        try {
            return Long.parseLong(caption.substring(start, end));
        } catch (NumberFormatException ignored) {
            return UNKNOWN_REVISION;
        }
    }

    static boolean isPreferred(long candidateId, long candidateRevision,
                               long currentId, long currentRevision) {
        if (candidateRevision >= 0 && currentRevision >= 0 && candidateRevision != currentRevision) {
            return candidateRevision > currentRevision;
        }
        // Legacy backups may not have a revision caption; message order is the safe fallback.
        return candidateId > currentId;
    }
}
