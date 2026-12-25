package com.shashika.tele2drive.android.drive;

import android.content.Context;
import android.net.Uri;

/** Process-local handoff between the signed-in session and Android DocumentsUI. */
public final class DriveBackendRegistry {
    public static final String AUTHORITY = "com.shashika.tele2drive.android.documents";
    public static final Uri ROOTS_URI = Uri.parse("content://" + AUTHORITY + "/root");

    private static volatile DriveBackend backend;

    private DriveBackendRegistry() { }

    public static DriveBackend get() { return backend; }

    public static void set(Context context, DriveBackend value) {
        backend = value;
        context.getContentResolver().notifyChange(ROOTS_URI, null);
    }
}
