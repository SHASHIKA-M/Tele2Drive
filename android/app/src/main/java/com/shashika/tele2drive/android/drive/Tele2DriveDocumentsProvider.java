package com.shashika.tele2drive.android.drive;

import android.database.Cursor;
import android.database.MatrixCursor;
import android.os.CancellationSignal;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.DocumentsProvider;
import android.webkit.MimeTypeMap;

import com.shashika.tele2drive.android.security.SafeText;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Read-only Android file-picker bridge; the Telegram backend is installed after sign-in. */
public final class Tele2DriveDocumentsProvider extends DocumentsProvider {
    private static final String ROOT_ID = "tele2drive";
    private static final String ROOT_DOCUMENT_ID = "/";
    private static final ExecutorService READERS = Executors.newFixedThreadPool(2, r -> {
        Thread t = new Thread(r, "tele2drive-document-read");
        t.setDaemon(true);
        return t;
    });

    @Override
    public boolean onCreate() { return true; }

    @Override
    public Cursor queryRoots(String[] projection) {
        MatrixCursor cursor = new MatrixCursor(projection == null ? new String[]{
                DocumentsContract.Root.COLUMN_ROOT_ID,
                DocumentsContract.Root.COLUMN_DOCUMENT_ID,
                DocumentsContract.Root.COLUMN_TITLE,
                DocumentsContract.Root.COLUMN_FLAGS,
                DocumentsContract.Root.COLUMN_MIME_TYPES
        } : projection);
        DriveBackend backend = DriveBackendRegistry.get();
        if (backend == null || backend.index() == null) return cursor;
        MatrixCursor.RowBuilder row = cursor.newRow();
        add(row, cursor, DocumentsContract.Root.COLUMN_ROOT_ID, ROOT_ID);
        add(row, cursor, DocumentsContract.Root.COLUMN_DOCUMENT_ID, ROOT_DOCUMENT_ID);
        add(row, cursor, DocumentsContract.Root.COLUMN_TITLE, "Tele2Drive");
        add(row, cursor, DocumentsContract.Root.COLUMN_FLAGS, 0);
        add(row, cursor, DocumentsContract.Root.COLUMN_MIME_TYPES, "*/*");
        return cursor;
    }

    @Override
    public Cursor queryDocument(String documentId, String[] projection) throws FileNotFoundException {
        DriveItem item = resolve(documentId);
        return singleDocumentCursor(item, projection);
    }

    @Override
    public Cursor queryChildDocuments(String parentDocumentId, String[] projection, String sortOrder) throws FileNotFoundException {
        String[] columns = projection == null ? new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_FLAGS,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
        } : projection;
        MatrixCursor cursor = new MatrixCursor(columns);
        DriveBackend backend = DriveBackendRegistry.get();
        if (backend == null || backend.index() == null) return cursor;
        DriveItem parent = backend.index().get(parentDocumentId);
        if (parent == null || !parent.directory) throw new FileNotFoundException(parentDocumentId);
        for (DriveItem child : backend.index().children(parent.path)) addDocumentRow(cursor, child);
        return cursor;
    }

    @Override
    public String getDocumentType(String documentId) throws FileNotFoundException {
        return mimeType(resolve(documentId));
    }

    @Override
    public boolean isChildDocument(String parentDocumentId, String documentId) {
        if (parentDocumentId == null || documentId == null || parentDocumentId.equals(documentId)) return false;
        if (parentDocumentId.equals(ROOT_DOCUMENT_ID)) return documentId.startsWith("/") && !documentId.equals("/");
        return documentId.startsWith(parentDocumentId + "/");
    }

    @Override
    public ParcelFileDescriptor openDocument(String documentId, String mode, CancellationSignal signal) throws FileNotFoundException {
        if (!"r".equals(mode)) throw new FileNotFoundException("Tele2Drive documents are read-only in this build.");
        DriveItem item = resolve(documentId);
        if (item.directory) throw new FileNotFoundException("Cannot open a folder as a file.");
        DriveBackend backend = DriveBackendRegistry.get();
        if (backend == null) throw new FileNotFoundException("Telegram is not connected.");
        try {
            if (signal != null) signal.throwIfCanceled();
            ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
            if (signal != null) signal.setOnCancelListener(() -> { try { pipe[1].close(); } catch (IOException ignored) { } });
            READERS.execute(() -> copyToPipe(backend, item.path, pipe[0], signal));
            return pipe[1];
        } catch (IOException e) {
            throw new FileNotFoundException(SafeText.redact(e.getMessage()));
        }
    }

    private DriveItem resolve(String documentId) throws FileNotFoundException {
        if (documentId == null) throw new FileNotFoundException("Missing document ID");
        DriveBackend backend = DriveBackendRegistry.get();
        if (backend == null || backend.index() == null) throw new FileNotFoundException("Telegram is not connected.");
        DriveItem item = backend.index().get(documentId);
        if (item == null) throw new FileNotFoundException(documentId);
        return item;
    }

    private Cursor singleDocumentCursor(DriveItem item, String[] projection) {
        String[] columns = projection == null ? new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_FLAGS,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
        } : projection;
        MatrixCursor cursor = new MatrixCursor(columns);
        addDocumentRow(cursor, item);
        return cursor;
    }

    private void addDocumentRow(MatrixCursor cursor, DriveItem item) {
        MatrixCursor.RowBuilder row = cursor.newRow();
        add(row, cursor, DocumentsContract.Document.COLUMN_DOCUMENT_ID, item.path);
        add(row, cursor, DocumentsContract.Document.COLUMN_DISPLAY_NAME, item.name);
        add(row, cursor, DocumentsContract.Document.COLUMN_MIME_TYPE, mimeType(item));
        add(row, cursor, DocumentsContract.Document.COLUMN_FLAGS, 0);
        add(row, cursor, DocumentsContract.Document.COLUMN_SIZE, item.directory ? null : item.size);
        add(row, cursor, DocumentsContract.Document.COLUMN_LAST_MODIFIED, item.modifiedAt);
    }

    private static void add(MatrixCursor.RowBuilder row, MatrixCursor cursor, String column, Object value) {
        int index = cursor.getColumnIndex(column);
        if (index >= 0) row.add(column, value);
    }

    private String mimeType(DriveItem item) {
        if (item.directory) return DocumentsContract.Document.MIME_TYPE_DIR;
        int dot = item.name.lastIndexOf('.');
        if (dot < 0 || dot == item.name.length() - 1) return "application/octet-stream";
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(item.name.substring(dot + 1).toLowerCase());
        return mime == null ? "application/octet-stream" : mime;
    }

    private void copyToPipe(DriveBackend backend, String path, ParcelFileDescriptor writeEnd, CancellationSignal signal) {
        try (ParcelFileDescriptor.AutoCloseOutputStream output = new ParcelFileDescriptor.AutoCloseOutputStream(writeEnd);
             InputStream input = backend.openFile(path)) {
            byte[] buffer = new byte[64 * 1024];
            int count;
            while ((count = input.read(buffer)) != -1) {
                if (signal != null) signal.throwIfCanceled();
                output.write(buffer, 0, count);
            }
        } catch (IOException ignored) {
            // The consumer receives EOF; detailed transfer errors belong in the app's sync UI.
            try { writeEnd.close(); } catch (IOException ignoredClose) { }
        } finally {
            if (signal != null) signal.setOnCancelListener(null);
        }
    }

}
