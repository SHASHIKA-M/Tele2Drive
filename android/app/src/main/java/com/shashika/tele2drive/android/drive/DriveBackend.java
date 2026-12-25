package com.shashika.tele2drive.android.drive;

import java.io.IOException;
import java.io.InputStream;

/** Adapter implemented by the authenticated Telegram session. */
public interface DriveBackend {
    DriveIndex index();
    InputStream openFile(String indexedPath) throws IOException;
}
