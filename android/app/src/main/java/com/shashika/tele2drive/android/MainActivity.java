package com.shashika.tele2drive.android;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.res.ColorStateList;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.webkit.MimeTypeMap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Bundle;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import com.shashika.tele2drive.android.drive.DriveBackendRegistry;
import com.shashika.tele2drive.android.drive.DriveIndex;
import com.shashika.tele2drive.android.drive.DriveItem;
import com.shashika.tele2drive.android.drive.TelegramDriveBackend;
import com.shashika.tele2drive.android.security.SafeText;
import com.shashika.tele2drive.android.security.SecureValues;
import com.shashika.tele2drive.android.telegram.TelegramSession;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import org.json.JSONArray;

/** Native Android companion UI backed by TDLib and Android DocumentsUI. */
public final class MainActivity extends Activity {
    private static final int BG = Color.rgb(10, 15, 29);
    private static final int CARD = Color.rgb(19, 28, 48);
    private static final int CARD_LIGHT = Color.rgb(25, 38, 64);
    private static final int WHITE = Color.rgb(241, 247, 255);
    private static final int MUTED = Color.rgb(156, 174, 201);
    private static final int BLUE = Color.rgb(112, 180, 255);
    private static final int MINT = Color.rgb(91, 226, 207);
    private static final int BORDER = Color.rgb(43, 59, 88);
    private static final int REQUEST_OPEN_CLOUD = 201;
    private static final int REQUEST_UPLOAD = 202;
    private static final int REQUEST_DOWNLOAD = 203;
    private static final ExecutorService TASKS = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "tele2drive-android-work");
        thread.setDaemon(true);
        return thread;
    });

    private LinearLayout actions;
    private ScrollView rootScroll;
    private View browserAnchor;
    private TextView stateView;
    private TextView messageView;
    private TextView languageChip;
    private LinearLayout fileRows;
    private TextView currentFolderLabel;
    private String currentPath = "/";
    private String searchQuery = "";
    private int sortMode;
    private int visibleLimit = 100;
    private boolean useSinhala;
    private final Set<String> favorites = new HashSet<>();
    private String pendingDownloadPath;
    private TelegramSession.Step activeStep = TelegramSession.Step.STARTING;
    private Tele2DriveApplication app;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);

        rootScroll = new ScrollView(this);
        rootScroll.setFillViewport(true);
        rootScroll.setFitsSystemWindows(true);
        rootScroll.setClipToPadding(false);
        rootScroll.setBackgroundColor(BG);
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(22), dp(22), dp(22), dp(36));
        rootScroll.addView(page);

        LinearLayout brand = new LinearLayout(this);
        brand.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout mark = new LinearLayout(this);
        mark.setGravity(Gravity.CENTER);
        GradientDrawable markBg = rounded(MINT, 15, null);
        mark.setBackground(markBg);
        TextView markText = text("T", 22, BG, true);
        mark.addView(markText);
        brand.addView(mark, new LinearLayout.LayoutParams(dp(46), dp(46)));
        LinearLayout brandCopy = new LinearLayout(this);
        brandCopy.setOrientation(LinearLayout.VERTICAL);
        brandCopy.setPadding(dp(12), 0, 0, 0);
        brandCopy.addView(text("tele2drive", 19, WHITE, true));
        TextView tagline = text("PRIVATE CLOUD · TELEGRAM POWERED", 9, MUTED, true);
        tagline.setLetterSpacing(0.08f);
        brandCopy.addView(tagline);
        brand.addView(brandCopy, new LinearLayout.LayoutParams(0, -2, 1));
        brand.addView(pill("ANDROID", CARD_LIGHT, BLUE));
        languageChip = pill("සිං", Color.rgb(22, 61, 69), MINT);
        languageChip.setContentDescription("Switch interface language between English and Sinhala");
        languageChip.setClickable(true);
        languageChip.setFocusable(true);
        languageChip.setOnClickListener(v -> {
            useSinhala = !useSinhala;
            SecureValues.put(this, "ui.language", useSinhala ? "si" : "en");
            languageChip.setText(useSinhala ? "EN" : "සිං");
            if (app != null && app.getDriveBackend() != null) renderDriveControls();
            else if (activeStep != TelegramSession.Step.STARTING) renderControls(activeStep, null);
            else if (actions != null && actions.getChildCount() > 0) renderApiForm("Enter your Telegram API credentials to continue.");
        });
        LinearLayout.LayoutParams langParams = new LinearLayout.LayoutParams(-2, -2);
        langParams.leftMargin = dp(5);
        brand.addView(languageChip, langParams);
        page.addView(brand);
        addGap(page, 24);

        LinearLayout hero = new LinearLayout(this);
        hero.setOrientation(LinearLayout.VERTICAL);
        hero.setPadding(dp(22), dp(23), dp(22), dp(22));
        hero.setBackground(heroBackground());
        TextView heroEyebrow = text("YOUR FILES, ON YOUR TERMS", 10, MINT, true);
        heroEyebrow.setLetterSpacing(0.12f);
        hero.addView(heroEyebrow);
        addGap(hero, 12);
        hero.addView(text("A calmer home\nfor your files.", 31, WHITE, true));
        addGap(hero, 10);
        hero.addView(text("Private storage backed by the Telegram account you already use.", 14, MUTED, false));
        addGap(hero, 20);
        LinearLayout live = new LinearLayout(this);
        live.setGravity(Gravity.CENTER_VERTICAL);
        View liveDot = new View(this);
        liveDot.setBackground(rounded(MINT, 20, null));
        live.addView(liveDot, new LinearLayout.LayoutParams(dp(8), dp(8)));
        stateView = text("Starting securely", 14, WHITE, true);
        LinearLayout.LayoutParams stateParams = new LinearLayout.LayoutParams(-2, -2);
        stateParams.leftMargin = dp(9);
        live.addView(stateView, stateParams);
        hero.addView(live);
        addGap(hero, 6);
        messageView = text("Telegram connection status will appear here.", 13, MUTED, false);
        messageView.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        stateView.setContentDescription("Telegram connection status");
        hero.addView(messageView);
        page.addView(hero, matchWrap());
        addGap(page, 23);

        actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.VERTICAL);
        page.addView(actions, matchWrap());
        addGap(page, 20);
        LinearLayout footer = new LinearLayout(this);
        footer.setGravity(Gravity.CENTER);
        footer.addView(text("ENCRYPTED ON YOUR DEVICE  ·  BUILT FOR TELEGRAM", 9, MUTED, true));
        page.addView(footer, matchWrap());

        setContentView(rootScroll);
        app = (Tele2DriveApplication) getApplication();
        useSinhala = "si".equals(SecureValues.get(this, "ui.language"));
        languageChip.setText(useSinhala ? "EN" : "සිං");
        loadFavorites();
        app.setScreenListener((step, message) -> runOnUiThread(() -> render(step, message)));
        if (app.getSession() == null) {
            String apiId = SecureValues.get(this, "telegram.api-id");
            String apiHash = SecureValues.get(this, "telegram.api-hash");
            if (apiId != null && apiHash != null) {
                try { app.connect(Integer.parseInt(apiId), apiHash); }
                catch (NumberFormatException e) { renderApiForm("Saved Telegram API ID is invalid."); }
            } else {
                renderApiForm("Enter your own Telegram API credentials to continue.");
            }
        }
    }

    @Override
    protected void onDestroy() {
        if (app != null) app.setScreenListener(null);
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (!"/".equals(currentPath)) {
            int slash = currentPath.lastIndexOf('/');
            currentPath = slash <= 0 ? "/" : currentPath.substring(0, slash);
            searchQuery = "";
            renderDriveControls();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_DOWNLOAD) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) startDownload(data.getData());
            else { pendingDownloadPath = null; showMessage("Download cancelled."); }
            return;
        }
        if (requestCode != REQUEST_UPLOAD || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        TelegramDriveBackend backend = app.getDriveBackend();
        if (backend == null) { showMessage("Load the Tele2Drive channel before uploading."); return; }

        AtomicBoolean cancelled = new AtomicBoolean(false);
        TextView progressText = text("Preparing selected file…", 14, WHITE, true);
        ProgressBar progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setProgress(2);
        progressBar.setProgressTintList(ColorStateList.valueOf(MINT));
        progressBar.setProgressBackgroundTintList(ColorStateList.valueOf(BORDER));
        LinearLayout progressPanel = card();
        progressPanel.addView(progressText);
        addGap(progressPanel, 12);
        progressPanel.addView(progressBar, matchWrap());
        addGap(progressPanel, 8);
        progressPanel.addView(text("The app keeps this transfer active while it is open.", 12, MUTED, false));
        AlertDialog progressDialog = new AlertDialog.Builder(this)
                .setTitle("Uploading to your drive")
                .setView(progressPanel)
                .setNegativeButton("Cancel", (dialog, which) -> cancelled.set(true))
                .create();
        progressDialog.setOnCancelListener(dialog -> cancelled.set(true));
        progressDialog.show();
        stateView.setText("Uploading file");
        messageView.setText("Preparing a secure upload.");
        TASKS.execute(() -> {
            try {
                DriveItem item = backend.upload(getApplicationContext(), uri, new TelegramDriveBackend.TransferListener() {
                    @Override public void onProgress(String stage, int percent) {
                        runOnUiThread(() -> {
                            if (isDestroyed()) return;
                            progressText.setText(stage);
                            if (percent >= 0) progressBar.setProgress(percent);
                            if (stage.startsWith("Uploading to Telegram")) {
                                progressBar.setIndeterminate(true);
                                progressText.setText("Uploading to Telegram… You can cancel; check the channel before retrying.");
                            }
                        });
                    }
                    @Override public boolean isCancelled() { return cancelled.get(); }
                });
                runOnUiThread(() -> {
                    progressDialog.dismiss();
                    if (isDestroyed()) return;
                    currentPath = "/";
                    stateView.setText("Telegram connected");
                    renderDriveControls();
                    messageView.setText("Uploaded " + item.name + " to the main storage channel.");
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    progressDialog.dismiss();
                    if (isDestroyed()) return;
                    stateView.setText(cancelled.get() ? "Upload cancelled" : "Upload failed");
                    renderDriveControls();
                    showError(e.getMessage() == null ? "Could not upload this file." : e.getMessage());
                });
            }
        });
    }

    private void renderDriveControls() {
        actions.removeAllViews();
        TelegramDriveBackend backend = app.getDriveBackend();
        if (backend == null) {
            actions.addView(sectionLabel("GET STARTED"));
            addGap(actions, 10);
            LinearLayout intro = card();
            intro.addView(text("Connect your existing drive", 18, WHITE, true));
            addGap(intro, 7);
            intro.addView(text("We'll locate the Tele2Drive channel and load its shared index. Your files stay in your Telegram account.", 14, MUTED, false));
            addGap(intro, 16);
            Button find = button("Find my storage channel  →");
            find.setOnClickListener(v -> discoverDrive(find));
            intro.addView(find, matchWrap());
            actions.addView(intro, matchWrap());
            return;
        }

        DriveIndex index = backend.index();
        if (!"/".equals(currentPath)) {
            DriveItem currentFolder = index.get(currentPath);
            if (currentFolder == null || !currentFolder.directory) currentPath = "/";
        }
        boolean hasVault = backend.hasEncryptionVault();
        boolean unlocked = backend.hasUnlockedEncryptionKey();
        showMessage("Drive is ready · " + (hasVault ? (unlocked ? "vault unlocked" : "vault locked") : "personal cloud storage"));
        List<DriveItem> rootItems = index.children("/");
        int files = 0, folders = 0;
        for (DriveItem item : rootItems) if (item.directory) folders++; else files++;

        actions.addView(sectionLabel("AT A GLANCE"));
        addGap(actions, 10);
        LinearLayout summary = card();
        summary.setOrientation(LinearLayout.HORIZONTAL);
        addMetric(summary, String.valueOf(index.size()), "INDEXED ITEMS");
        View divider = new View(this);
        divider.setBackgroundColor(BORDER);
        LinearLayout.LayoutParams dividerParams = new LinearLayout.LayoutParams(dp(1), dp(42));
        dividerParams.leftMargin = dp(14);
        dividerParams.rightMargin = dp(14);
        dividerParams.gravity = Gravity.CENTER_VERTICAL;
        summary.addView(divider, dividerParams);
        addMetric(summary, files + " files", folders + " folders at top level");
        actions.addView(summary, matchWrap());
        addGap(actions, 22);

        String recoveryWarning = backend.transferRecoveryWarning();
        if (recoveryWarning != null) {
            actions.addView(sectionLabel("TRANSFER RECOVERY"));
            addGap(actions, 10);
            LinearLayout recovery = card();
            recovery.addView(text(recoveryWarning, 13, MUTED, false));
            actions.addView(recovery, matchWrap());
            addGap(actions, 22);
        }

        actions.addView(sectionLabel("QUICK ACTIONS"));
        addGap(actions, 10);
        actions.addView(actionTile("▦", "Browse files", "Search and explore folders in your drive", BLUE, v -> scrollToBrowser()), matchWrap());
        addGap(actions, 9);
        actions.addView(actionTile("↑", "Upload from this phone", "Send a file to your Telegram drive", MINT, v -> openUploadPicker()), matchWrap());
        addGap(actions, 22);

        actions.addView(sectionLabel("PRIVACY & SECURITY"));
        addGap(actions, 10);
        LinearLayout security = card();
        LinearLayout securityTop = new LinearLayout(this);
        securityTop.setGravity(Gravity.CENTER_VERTICAL);
        TextView securityIcon = text("◆", 17, MINT, true);
        LinearLayout.LayoutParams iconParams = new LinearLayout.LayoutParams(dp(36), dp(36));
        securityIcon.setGravity(Gravity.CENTER);
        securityIcon.setBackground(rounded(Color.rgb(22, 61, 69), 12, null));
        securityTop.addView(securityIcon, iconParams);
        LinearLayout securityCopy = new LinearLayout(this);
        securityCopy.setOrientation(LinearLayout.VERTICAL);
        securityCopy.setPadding(dp(11), 0, 0, 0);
        securityCopy.addView(text("File encryption", 16, WHITE, true));
        String status = !hasVault ? "Not set up yet" : unlocked ? "Vault unlocked" : "Password required";
        securityCopy.addView(text(status, 12, MUTED, false));
        securityTop.addView(securityCopy, new LinearLayout.LayoutParams(0, -2, 1));
        securityTop.addView(pill(!hasVault ? "OPTIONAL" : unlocked ? "READY" : "LOCKED",
                !hasVault ? CARD_LIGHT : unlocked ? Color.rgb(22, 61, 69) : Color.rgb(67, 47, 32),
                !hasVault ? MUTED : unlocked ? MINT : Color.rgb(255, 195, 120)));
        security.addView(securityTop);
        addGap(security, 14);
        security.addView(text("Protect new uploads with a password shared across Windows and Android. Existing encrypted files stay encrypted when you turn uploads off.", 13, MUTED, false));
        addGap(security, 14);
        Button encryption = button(hasVault ? (unlocked ? "Unlock / enable encrypted uploads" : "Unlock encryption vault") : "Set up encryption");
        encryption.setOnClickListener(v -> promptEncryptionPassword(backend));
        security.addView(encryption, matchWrap());
        if (unlocked) {
            addGap(security, 7);
            Button plaintext = quietButton("Turn off encryption for new uploads");
            plaintext.setOnClickListener(v -> {
                backend.disableEncryptionForNewUploads();
                renderDriveControls();
                messageView.setText("Drive is ready · new uploads will be plaintext");
            });
            security.addView(plaintext, matchWrap());
        }
        if (hasVault) {
            addGap(security, 7);
            Button changePassword = quietButton("Change vault password");
            changePassword.setOnClickListener(v -> promptChangeEncryptionPassword(backend));
            security.addView(changePassword, matchWrap());
        }
        actions.addView(security, matchWrap());
        addGap(actions, 22);

        renderFileBrowser(index);
        renderRecycleBin(index);
        addGap(actions, 18);
        Button refresh = quietButton("↻   Refresh from Telegram");
        refresh.setContentDescription("Refresh the Tele2Drive index from Telegram");
        refresh.setOnClickListener(v -> refreshDrive(refresh));
        actions.addView(refresh, matchWrap());
    }

    private void renderFileBrowser(DriveIndex index) {
        browserAnchor = sectionLabel("YOUR FILES");
        actions.addView(browserAnchor);
        addGap(actions, 9);
        LinearLayout browserHead = new LinearLayout(this);
        browserHead.setGravity(Gravity.CENTER_VERTICAL);
        currentFolderLabel = text("/".equals(currentPath) ? "All files" : currentPath.substring(currentPath.lastIndexOf('/') + 1), 18, WHITE, true);
        browserHead.addView(currentFolderLabel, new LinearLayout.LayoutParams(0, -2, 1));
        Button sort = quietButton(sortMode == 0 ? "Sort · A–Z" : sortMode == 1 ? "Sort · Newest" : "Sort · Largest");
        sort.setTextSize(11);
        sort.setMinHeight(dp(38));
        sort.setContentDescription("Choose file list sorting");
        sort.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle("Sort files")
                .setSingleChoiceItems(new String[]{"Name · A–Z", "Recently modified", "Largest first"}, sortMode, (dialog, which) -> {
                    sortMode = which;
                    dialog.dismiss();
                    renderDriveControls();
                }).setNegativeButton("Cancel", null).show());
        browserHead.addView(sort, new LinearLayout.LayoutParams(-2, -2));
        actions.addView(browserHead, matchWrap());

        if (!"/".equals(currentPath)) {
            TextView breadcrumb = text("‹   Back to " + parentPathLabel(currentPath), 12, BLUE, true);
            breadcrumb.setPadding(0, dp(7), 0, dp(7));
            breadcrumb.setContentDescription("Go to parent folder");
            breadcrumb.setOnClickListener(v -> {
                currentPath = parentPath(currentPath);
                searchQuery = "";
                renderDriveControls();
            });
            actions.addView(breadcrumb, matchWrap());
        }

        addGap(actions, 9);
        EditText search = input("Search files and folders", InputType.TYPE_CLASS_TEXT);
        search.setSingleLine(true);
        search.setContentDescription("Search all indexed files and folders");
        search.setText(searchQuery);
        actions.addView(search, matchWrap());
        addGap(actions, 8);
        fileRows = new LinearLayout(this);
        fileRows.setOrientation(LinearLayout.VERTICAL);
        actions.addView(fileRows, matchWrap());
        search.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                searchQuery = s.toString().trim();
                visibleLimit = 100;
                updateFileRows(index);
            }
            @Override public void afterTextChanged(Editable editable) { }
        });
        updateFileRows(index);

        List<DriveItem> starred = new ArrayList<>();
        for (String path : favorites) {
            DriveItem item = index.get(path);
            if (item != null) starred.add(item);
        }
        if (!starred.isEmpty()) {
            addGap(actions, 15);
            actions.addView(sectionLabel("STARRED"));
            addGap(actions, 8);
            for (DriveItem item : starred) {
                View tile = fileTile(item, item.directory ? "Folder" : android.text.format.Formatter.formatFileSize(this, item.size) + " · Starred");
                tile.setOnClickListener(v -> onDriveItemSelected(item));
                actions.addView(tile, matchWrap());
                addGap(actions, 6);
            }
        }
    }

    private void updateFileRows(DriveIndex index) {
        if (fileRows == null) return;
        fileRows.removeAllViews();
        List<DriveItem> visible = new ArrayList<>();
        String query = searchQuery.toLowerCase(Locale.ROOT);
        if (query.isEmpty()) visible.addAll(index.children(currentPath));
        else for (DriveItem item : index.allItems()) {
            if (item.path.toLowerCase(Locale.ROOT).contains(query)) visible.add(item);
        }
        Comparator<DriveItem> comparator;
        if (sortMode == 1) comparator = Comparator.comparingLong((DriveItem item) -> item.modifiedAt).reversed();
        else if (sortMode == 2) comparator = Comparator.comparingLong((DriveItem item) -> item.size).reversed();
        else comparator = Comparator.comparing((DriveItem item) -> !item.directory)
                .thenComparing(item -> item.name.toLowerCase(Locale.ROOT));
        visible.sort(comparator);
        if (visible.isEmpty()) {
            LinearLayout empty = card();
            empty.addView(text(query.isEmpty() ? "Nothing here yet" : "No matching files", 14, WHITE, true));
            addGap(empty, 5);
            empty.addView(text(query.isEmpty() ? "Upload a file or choose another folder." : "Try another name or clear the search.", 12, MUTED, false));
            fileRows.addView(empty, matchWrap());
            return;
        }
        int shownCount = Math.min(visibleLimit, visible.size());
        for (int i = 0; i < shownCount; i++) {
            DriveItem item = visible.get(i);
            String detail = item.directory ? "Folder" : android.text.format.Formatter.formatFileSize(this, item.size);
            if (!query.isEmpty()) detail = item.path + "  ·  " + detail;
            if (isFavorite(item.path)) detail += "  ·  ★";
            View tile = fileTile(item, detail);
            tile.setContentDescription((item.directory ? "Folder " : "File ") + item.name + ", " + detail);
            tile.setOnClickListener(v -> onDriveItemSelected(item));
            fileRows.addView(tile, matchWrap());
            if (i + 1 < visible.size()) addGap(fileRows, 6);
        }
        if (shownCount < visible.size()) {
            TextView more = text("Show next " + Math.min(100, visible.size() - shownCount) + " items", 12, BLUE, true);
            more.setPadding(dp(4), dp(10), dp(4), dp(10));
            more.setContentDescription("Load more files");
            more.setOnClickListener(v -> { visibleLimit += 100; updateFileRows(index); });
            fileRows.addView(more, matchWrap());
        }
    }

    private void onDriveItemSelected(DriveItem item) {
        if (item.directory) {
            currentPath = item.path;
            searchQuery = "";
            renderDriveControls();
            return;
        }
        String[] actions = {"Open", "Share", "Save a copy to device", isFavorite(item.path) ? "Remove star" : "Add to starred", "Move to Recycle Bin"};
        new AlertDialog.Builder(this).setTitle(item.name).setItems(actions, (dialog, which) -> {
            if (which == 0) openDocument(item, false);
            else if (which == 1) openDocument(item, true);
            else if (which == 2) requestDownload(item);
            else if (which == 3) { toggleFavorite(item.path); renderDriveControls(); }
            else confirmMoveToRecycleBin(item);
        }).show();
    }

    private void openDocument(DriveItem item, boolean share) {
        try {
            Uri uri = DocumentsContract.buildDocumentUri(DriveBackendRegistry.AUTHORITY, item.path);
            String mime = mimeType(item.name);
            Intent intent = new Intent(share ? Intent.ACTION_SEND : Intent.ACTION_VIEW);
            intent.setDataAndType(uri, mime);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (share) {
                intent.putExtra(Intent.EXTRA_STREAM, uri);
                intent.setClipData(ClipData.newUri(getContentResolver(), item.name, uri));
            }
            startActivity(Intent.createChooser(intent, share ? "Share " + item.name : "Open " + item.name));
        } catch (Exception e) {
            showMessage("No compatible app could open this file. Try Save a copy instead.");
        }
    }

    private void requestDownload(DriveItem item) {
        pendingDownloadPath = item.path;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType(item.name));
        intent.putExtra(Intent.EXTRA_TITLE, item.name);
        try { startActivityForResult(intent, REQUEST_DOWNLOAD); }
        catch (Exception e) { pendingDownloadPath = null; showMessage("Android could not open the save-file picker."); }
    }

    private void startDownload(Uri destination) {
        String path = pendingDownloadPath;
        pendingDownloadPath = null;
        TelegramDriveBackend backend = app.getDriveBackend();
        if (path == null || backend == null) { showMessage("The drive is not ready for download."); return; }
        stateView.setText("Saving file to device");
        messageView.setText("Downloading " + path.substring(path.lastIndexOf('/') + 1) + " from Telegram.");
        TASKS.execute(() -> {
            try (InputStream input = backend.openFile(path); OutputStream output = getContentResolver().openOutputStream(destination, "wt")) {
                if (output == null) throw new IOException("Could not create the selected destination file.");
                byte[] buffer = new byte[64 * 1024];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                output.flush();
                runOnUiThread(() -> { if (!isDestroyed()) { stateView.setText("Telegram connected"); showMessage("Saved copy to your device."); } });
            } catch (Exception e) {
                runOnUiThread(() -> { if (!isDestroyed()) { stateView.setText("Download failed"); showError(e.getMessage() == null ? "Could not save this file." : e.getMessage()); } });
            }
        });
    }

    private void confirmMoveToRecycleBin(DriveItem item) {
        String detail = item.directory ? "This folder and its indexed contents" : "This file";
        new AlertDialog.Builder(this).setTitle("Move to Recycle Bin?")
                .setMessage(detail + " will disappear from the drive index. Its Telegram message is retained so you can restore it later.")
                .setNegativeButton("Keep it", null)
                .setPositiveButton("Move to Recycle Bin", (dialog, which) -> {
                    TelegramDriveBackend backend = app.getDriveBackend();
                    if (backend == null) return;
                    TASKS.execute(() -> {
                        try {
                            backend.moveToRecycleBin(item.path);
                            currentPath = "/";
                            runOnUiThread(() -> { if (!isDestroyed()) { renderDriveControls(); showMessage("Moved to Recycle Bin. The Telegram message is retained for recovery."); } });
                        } catch (Exception e) {
                            runOnUiThread(() -> { if (!isDestroyed()) showError(e.getMessage() == null ? "Could not move this item." : e.getMessage()); });
                        }
                    });
                }).show();
    }

    private void renderRecycleBin(DriveIndex index) {
        JSONArray bin = index.recycleBin();
        if (bin.length() == 0) return;
        addGap(actions, 18);
        actions.addView(sectionLabel("RECYCLE BIN  ·  " + bin.length()));
        addGap(actions, 8);
        for (int i = 0; i < bin.length(); i++) {
            org.json.JSONObject entry = bin.optJSONObject(i);
            if (entry == null) continue;
            String id = entry.optString("id", "");
            String path = entry.optString("path", "Recovered file");
            JSONArray savedNodes = entry.optJSONArray("nodes");
            int savedCount = savedNodes == null ? 0 : savedNodes.length();
            LinearLayout row = new LinearLayout(this);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(dp(12), dp(10), dp(12), dp(10));
            row.setBackground(rounded(CARD, 15, BORDER));
            TextView label = text("↶", 18, BLUE, true);
            row.addView(label, new LinearLayout.LayoutParams(dp(32), dp(32)));
            LinearLayout copy = new LinearLayout(this);
            copy.setOrientation(LinearLayout.VERTICAL);
            copy.addView(text(path.substring(path.lastIndexOf('/') + 1), 13, WHITE, true));
            addGap(copy, 3);
            copy.addView(text("Deleted · " + savedCount + " indexed item(s)", 10, MUTED, false));
            row.addView(copy, new LinearLayout.LayoutParams(0, -2, 1));
            Button restore = quietButton("Restore");
            restore.setTextSize(10);
            restore.setMinHeight(dp(34));
            restore.setOnClickListener(v -> restoreRecycleBinItem(id));
            row.addView(restore);
            actions.addView(row, matchWrap());
            if (i + 1 < bin.length()) addGap(actions, 6);
        }
    }

    private void restoreRecycleBinItem(String id) {
        TelegramDriveBackend backend = app.getDriveBackend();
        if (backend == null) return;
        TASKS.execute(() -> {
            try {
                String path = backend.restoreFromRecycleBin(id);
                runOnUiThread(() -> { if (!isDestroyed()) { currentPath = "/"; renderDriveControls(); showMessage("Restored " + (path == null ? "item" : path) + "."); } });
            } catch (Exception e) {
                runOnUiThread(() -> { if (!isDestroyed()) showError(e.getMessage() == null ? "Could not restore this item." : e.getMessage()); });
            }
        });
    }

    private void toggleFavorite(String path) {
        String key = path.toLowerCase(Locale.ROOT);
        if (!favorites.remove(key)) favorites.add(key);
        JSONArray saved = new JSONArray();
        for (String favorite : favorites) saved.put(favorite);
        SecureValues.put(this, "ui.starred-paths", saved.toString());
    }

    private boolean isFavorite(String path) { return favorites.contains(path.toLowerCase(Locale.ROOT)); }

    private void loadFavorites() {
        try {
            String saved = SecureValues.get(this, "ui.starred-paths");
            if (saved == null) return;
            JSONArray values = new JSONArray(saved);
            for (int i = 0; i < values.length(); i++) favorites.add(values.optString(i).toLowerCase(Locale.ROOT));
        } catch (Exception ignored) { favorites.clear(); }
    }

    private String mimeType(String name) {
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) return "application/octet-stream";
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(Locale.ROOT));
        return type == null ? "application/octet-stream" : type;
    }

    private String parentPath(String path) {
        int slash = path.lastIndexOf('/');
        return slash <= 0 ? "/" : path.substring(0, slash);
    }

    private String parentPathLabel(String path) {
        String parent = parentPath(path);
        return "/".equals(parent) ? "All files" : parent.substring(parent.lastIndexOf('/') + 1);
    }

    private void showMessage(String message) {
        if (messageView != null) messageView.setText(translate(message));
    }

    private void showError(String message) {
        showMessage(SafeText.redact(message));
    }

    private void promptChangeEncryptionPassword(TelegramDriveBackend backend) {
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        fields.setPadding(dp(22), dp(8), dp(22), 0);
        EditText current = input("Current vault password", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        EditText next = input("New password · at least 6 characters", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        EditText confirm = input("Confirm new password", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        fields.addView(current, matchWrap());
        addGap(fields, 6);
        fields.addView(next, matchWrap());
        addGap(fields, 6);
        fields.addView(confirm, matchWrap());
        new AlertDialog.Builder(this).setTitle("Change encryption password")
                .setMessage("Only the vault wrapper changes; the file encryption key and existing files stay the same.")
                .setView(fields).setNegativeButton("Cancel", null)
                .setPositiveButton("Update password", (dialog, which) -> {
                    String newValue = next.getText().toString();
                    if (!newValue.equals(confirm.getText().toString())) { showMessage("The new passwords do not match."); return; }
                    TASKS.execute(() -> {
                        try {
                            backend.changeEncryptionPassword(current.getText().toString(), newValue);
                            runOnUiThread(() -> { if (!isDestroyed()) { renderDriveControls(); showMessage("Vault password changed and shared index updated."); } });
                        } catch (Exception e) {
                            runOnUiThread(() -> { if (!isDestroyed()) showError(e.getMessage() == null ? "Could not change the vault password." : e.getMessage()); });
                        }
                    });
                }).show();
    }

    private void promptEncryptionPassword(TelegramDriveBackend backend) {
        EditText password = new EditText(this);
        password.setSingleLine(true);
        password.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        password.setHint("At least 6 characters");
        int pad = dp(24);
        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(pad, dp(8), pad, 0);
        container.addView(password, matchWrap());
        boolean creating = !backend.hasEncryptionVault();
        final EditText confirmation = creating ? new EditText(this) : null;
        if (creating) {
            password.setHint("New password (at least 6 characters)");
            confirmation.setSingleLine(true);
            confirmation.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            confirmation.setHint("Confirm new password");
            container.addView(confirmation, matchWrap());
        }
        new AlertDialog.Builder(this)
                .setTitle(creating ? "Create encryption password" : "Unlock encryption vault")
                .setMessage(creating
                        ? "The password protects a random file key shared through the Tele2Drive index. Keep it safe; it cannot be recovered."
                        : "Enter the same password used by the Windows Tele2Drive client.")
                .setView(container)
                .setNegativeButton("Cancel", null)
                .setPositiveButton(creating ? "Create and enable" : "Unlock and enable", (dialog, which) -> {
                    String value = password.getText().toString();
                    if (creating && !value.equals(confirmation.getText().toString())) {
                        new AlertDialog.Builder(this).setMessage("The passwords do not match. No encryption key was created.")
                                .setPositiveButton("OK", null).show();
                        return;
                    }
                    stateView.setText("Preparing encryption");
                    messageView.setText("Deriving the vault key and saving the shared index to Telegram.");
                    TASKS.execute(() -> {
                        try {
                            backend.enableEncryption(value);
                            app.setDriveBackend(backend);
                            runOnUiThread(() -> {
                                if (isDestroyed()) return;
                                stateView.setText("Telegram connected");
                                renderDriveControls();
                                messageView.setText("Encryption is enabled for new uploads. Keep the password to unlock these files on Windows and Android.");
                            });
                        } catch (Exception e) {
                            runOnUiThread(() -> {
                                if (isDestroyed()) return;
                                stateView.setText("Encryption setup failed");
                                renderDriveControls();
                                showError(e.getMessage() == null ? "Could not set up encryption." : e.getMessage());
                            });
                        }
                    });
                }).show();
    }

    private void discoverDrive(Button button) {
        button.setEnabled(false);
        stateView.setText("Finding storage channel");
        messageView.setText("Checking your main and archived Telegram chats for the Tele2Drive channel.");
        TASKS.execute(() -> {
            try {
                TelegramDriveBackend backend = TelegramDriveBackend.discover(getApplicationContext(), app.getSession());
                app.setDriveBackend(backend);
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    stateView.setText("Telegram connected");
                    messageView.setText("Tele2Drive channel found and index loaded.");
                    renderDriveControls();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    stateView.setText("Could not load drive");
                    showError(e.getMessage() == null ? "Could not load the Tele2Drive channel." : e.getMessage());
                    renderDriveControls();
                });
            }
        });
    }

    private void refreshDrive(Button button) {
        button.setEnabled(false);
        stateView.setText("Refreshing drive");
        TASKS.execute(() -> {
            try {
                TelegramDriveBackend backend = TelegramDriveBackend.discover(getApplicationContext(), app.getSession());
                app.setDriveBackend(backend);
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    stateView.setText("Telegram connected");
                    renderDriveControls();
                    showMessage("Drive refreshed from Telegram.");
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    stateView.setText("Refresh failed");
                    renderDriveControls();
                    showError(e.getMessage() == null ? "Could not refresh the drive." : e.getMessage());
                });
            }
        });
    }

    private void scrollToBrowser() {
        if (rootScroll == null || browserAnchor == null) return;
        rootScroll.post(() -> rootScroll.smoothScrollTo(0, actions.getTop() + browserAnchor.getTop()));
    }

    private void openCloudPicker() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DocumentsContract.buildRootUri(DriveBackendRegistry.AUTHORITY, "tele2drive"));
        try { startActivityForResult(intent, REQUEST_OPEN_CLOUD); }
        catch (Exception e) { messageView.setText("Android file picker is unavailable on this device."); }
    }

    private void openUploadPicker() {
        Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try { startActivityForResult(intent, REQUEST_UPLOAD); }
        catch (Exception e) { messageView.setText("Android file picker is unavailable on this device."); }
    }

    private void render(TelegramSession.Step step, String message) {
        if (isFinishing() || isDestroyed()) return;
        if (step != TelegramSession.Step.ERROR) activeStep = step;
        stateView.setText(translate(step == TelegramSession.Step.ERROR ? "Needs attention" : label(step)));
        if (step == TelegramSession.Step.ERROR) showError(message);
        else showMessage(message);
        if (step == TelegramSession.Step.ERROR) renderControls(activeStep, message);
        else renderControls(step, null);
    }

    private void renderApiForm(String message) {
        activeStep = TelegramSession.Step.STARTING;
        stateView.setText("Set up your connection");
        showError(message);
        actions.removeAllViews();
        actions.addView(sectionLabel("CONNECT TELEGRAM"));
        addGap(actions, 10);
        LinearLayout form = card();
        form.addView(text("Your account, securely linked", 18, WHITE, true));
        addGap(form, 6);
        form.addView(text("Use the API credentials from my.telegram.org. They are encrypted locally with Android Keystore.", 13, MUTED, false));
        addGap(form, 18);
        EditText apiId = input("API ID · numbers only", InputType.TYPE_CLASS_NUMBER);
        EditText apiHash = input("API hash · 32 characters", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        String savedId = SecureValues.get(this, "telegram.api-id");
        String savedHash = SecureValues.get(this, "telegram.api-hash");
        if (savedId != null) apiId.setText(savedId);
        if (savedHash != null) apiHash.setText(savedHash);
        form.addView(apiId, matchWrap());
        addGap(form, 7);
        form.addView(apiHash, matchWrap());
        addGap(form, 16);
        Button connect = button("Save securely and connect  →");
        connect.setOnClickListener(v -> {
            String id = apiId.getText().toString().trim();
            String hash = apiHash.getText().toString().trim();
            if (!id.matches("\\d{5,12}") || !hash.matches("(?i)[0-9a-f]{32}")) {
                messageView.setText("Check the API ID (5–12 digits) and API hash (32 hexadecimal characters).");
                return;
            }
            SecureValues.put(this, "telegram.api-id", id);
            SecureValues.put(this, "telegram.api-hash", hash);
            app.connect(Integer.parseInt(id), hash);
        });
        form.addView(connect, matchWrap());
        actions.addView(form, matchWrap());
    }

    private void renderControls(TelegramSession.Step step, String error) {
        if (step == TelegramSession.Step.STARTING) {
            if (error != null) renderApiForm(error);
            else actions.removeAllViews();
            return;
        }
        if (step == TelegramSession.Step.PHONE || step == TelegramSession.Step.CODE || step == TelegramSession.Step.PASSWORD || step == TelegramSession.Step.EMAIL || step == TelegramSession.Step.EMAIL_CODE) {
            actions.removeAllViews();
            final int type;
            final String hint;
            final String action;
            final String instruction;
            if (step == TelegramSession.Step.PHONE) {
                type = InputType.TYPE_CLASS_PHONE; hint = "+65… phone number"; action = "Request Telegram code"; instruction = "Enter the number linked to your Telegram account.";
            } else if (step == TelegramSession.Step.CODE) {
                type = InputType.TYPE_CLASS_NUMBER; hint = "Telegram login code"; action = "Verify code"; instruction = "Check Telegram for the sign-in code we just sent.";
            } else if (step == TelegramSession.Step.PASSWORD) {
                type = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD; hint = "Two-step verification password"; action = "Verify password"; instruction = "Enter your Telegram two-step verification password.";
            } else if (step == TelegramSession.Step.EMAIL) {
                type = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS; hint = "Account email address"; action = "Continue with email"; instruction = "Telegram needs your account email to continue.";
            } else {
                type = InputType.TYPE_CLASS_NUMBER; hint = "Email login code"; action = "Verify email code"; instruction = "Enter the verification code sent to your email.";
            }
            actions.addView(sectionLabel("TELEGRAM SIGN-IN"));
            addGap(actions, 10);
            LinearLayout form = card();
            form.addView(text(label(step), 18, WHITE, true));
            addGap(form, 6);
            form.addView(text(instruction, 13, MUTED, false));
            if (error != null) {
                addGap(form, 10);
                form.addView(text(SafeText.redact(error), 13, Color.rgb(255, 165, 153), true));
            }
            addGap(form, 16);
            EditText value = input(hint, type);
            form.addView(value, matchWrap());
            addGap(form, 12);
            Button submit = button(action + "  →");
            submit.setOnClickListener(v -> {
                String entered = value.getText().toString();
                if (entered.trim().isEmpty()) { messageView.setText("Enter the requested value first."); return; }
                if (step == TelegramSession.Step.PHONE) app.getSession().submitPhone(entered);
                else if (step == TelegramSession.Step.CODE) app.getSession().submitCode(entered);
                else if (step == TelegramSession.Step.PASSWORD) app.getSession().submitPassword(entered);
                else if (step == TelegramSession.Step.EMAIL) app.getSession().submitEmail(entered);
                else app.getSession().submitEmailCode(entered);
                stateView.setText("Checking…");
                messageView.setText("Waiting for Telegram.");
            });
            form.addView(submit, matchWrap());
            actions.addView(form, matchWrap());
            return;
        }
        actions.removeAllViews();
        if (step == TelegramSession.Step.READY) {
            renderDriveControls();
        } else if (step == TelegramSession.Step.CLOSED) {
            Button reconnect = button("Reconnect to Telegram");
            reconnect.setOnClickListener(v -> {
                String id = SecureValues.get(this, "telegram.api-id");
                String hash = SecureValues.get(this, "telegram.api-hash");
                if (id == null || hash == null) renderApiForm("Enter your Telegram API credentials.");
                else app.connect(Integer.parseInt(id), hash);
            });
            actions.addView(reconnect, matchWrap());
        } else if (step == TelegramSession.Step.OTHER) {
            actions.addView(text("This authorization state needs an additional Telegram login step; it is not handled in this first pass.", 14, MUTED, false));
        } else if (step == TelegramSession.Step.ERROR && error != null) {
            actions.addView(text(SafeText.redact(error), 14, Color.rgb(255, 170, 150), false));
        }
    }

    private String label(TelegramSession.Step step) {
        switch (step) {
            case STARTING: return "Connecting to Telegram";
            case PHONE: return "Phone number";
            case CODE: return "Login code";
            case PASSWORD: return "Two-step password";
            case EMAIL: return "Account email";
            case EMAIL_CODE: return "Email verification";
            case READY: return "Telegram connected";
            case CLOSED: return "Telegram disconnected";
            case OTHER: return "Additional login step";
            case ERROR: return "Needs attention";
            default: return "Telegram";
        }
    }

    private String translate(String value) {
        if (!useSinhala || value == null) return value;
        if (value.startsWith("RECYCLE BIN  ·  ")) return "ප්‍රතිචක්‍රීකරණ බඳුන  ·  " + value.substring("RECYCLE BIN  ·  ".length());
        switch (value) {
            case "PRIVATE CLOUD · TELEGRAM POWERED": return "පෞද්ගලික වලාකුළ · TELEGRAM මඟින්";
            case "YOUR FILES, ON YOUR TERMS": return "ඔබේ ගොනු · ඔබේ පාලනයේ";
            case "A calmer home\nfor your files.": return "ඔබේ ගොනු\nසඳහා සරල ඉඩක්.";
            case "Private storage backed by the Telegram account you already use.": return "ඔබ දැනටමත් භාවිත කරන Telegram ගිණුමෙන් ආරක්ෂිත ගබඩාවක්.";
            case "AT A GLANCE": return "කෙටි සාරාංශය";
            case "QUICK ACTIONS": return "ඉක්මන් ක්‍රියා";
            case "PRIVACY & SECURITY": return "පෞද්ගලිකත්වය සහ ආරක්ෂාව";
            case "YOUR FILES": return "ඔබේ ගොනු";
            case "IN YOUR DRIVE": return "ඔබේ Drive එකේ";
            case "STARRED": return "තරු දැමූ ගොනු";
            case "GET STARTED": return "ආරම්භ කරන්න";
            case "CONNECT TELEGRAM": return "TELEGRAM සම්බන්ධ කරන්න";
            case "Browse files": return "ගොනු බලන්න";
            case "Open your cloud in Android's file picker": return "Android ගොනු තේරීමෙන් Drive එක බලන්න";
            case "Upload from this phone": return "මෙම දුරකථනයෙන් උඩුගත කරන්න";
            case "Send a file to your Telegram drive": return "ගොනුවක් Telegram Drive එකට යවන්න";
            case "File encryption": return "ගොනු සංකේතනය";
            case "Vault unlocked": return "Vault එක විවෘතයි";
            case "Password required": return "මුරපදය අවශ්‍යයි";
            case "Not set up yet": return "තවම සකසා නැත";
            case "OPTIONAL": return "විකල්පය";
            case "READY": return "සූදානම්";
            case "LOCKED": return "අගුළු දමා ඇත";
            case "Protect new uploads with a password shared across Windows and Android. Existing encrypted files stay encrypted when you turn uploads off.": return "Windows සහ Android දෙකේම භාවිත කරන මුරපදයකින් නව උඩුගත කිරීම් සංකේතනය කරන්න. මෙය නතර කළත් පැරණි සංකේතනය කළ ගොනු ආරක්ෂිතයි.";
            case "Set up encryption": return "සංකේතනය සකසන්න";
            case "Unlock encryption vault": return "සංකේතන Vault එක විවෘත කරන්න";
            case "Unlock / enable encrypted uploads": return "විවෘත කර සංකේතනය සක්‍රිය කරන්න";
            case "Turn off encryption for new uploads": return "නව උඩුගත කිරීම් සඳහා සංකේතනය නවත්වන්න";
            case "Change vault password": return "Vault මුරපදය වෙනස් කරන්න";
            case "All files": return "සියලු ගොනු";
            case "Folder": return "ෆෝල්ඩරය";
            case "Nothing here yet": return "මෙහි තවම කිසිවක් නැහැ";
            case "No matching files": return "ගැළපෙන ගොනු හමු නොවීය";
            case "Upload a file or choose another folder.": return "ගොනුවක් උඩුගත කරන්න හෝ වෙනත් ෆෝල්ඩරයක් තෝරන්න.";
            case "Try another name or clear the search.": return "වෙනත් නමක් සොයන්න හෝ සෙවුම මකන්න.";
            case "Search files and folders": return "ගොනු සහ ෆෝල්ඩර සොයන්න";
            case "Sort · A–Z": return "අනුපිළිවෙළ · A–Z";
            case "Sort · Newest": return "අනුපිළිවෙළ · අලුත්ම";
            case "Sort · Largest": return "අනුපිළිවෙළ · විශාලම";
            case "Save a copy to device": return "උපාංගයට පිටපතක් සුරකින්න";
            case "Move to Recycle Bin": return "ප්‍රතිචක්‍රීකරණ බඳුනට යවන්න";
            case "Refresh from Telegram": return "Telegram වෙතින් නැවුම් කරන්න";
            case "Connect your existing drive": return "ඔබේ Drive එක සම්බන්ධ කරන්න";
            case "Find my storage channel  →": return "මගේ ගබඩා Channel එක සොයන්න  →";
            case "Connect Telegram": return "Telegram සම්බන්ධ කරන්න";
            case "Recently modified": return "මෑතකදී වෙනස් කළ";
            case "Largest first": return "විශාලම පළමුව";
            case "Sort files": return "ගොනු අනුපිළිවෙළට සකසන්න";
            case "Open": return "විවෘත කරන්න";
            case "Share": return "බෙදාගන්න";
            case "Remove star": return "තරුව ඉවත් කරන්න";
            case "Add to starred": return "තරු දැමූ ගොනු වලට එක් කරන්න";
            case "Restore": return "ප්‍රතිස්ථාපනය කරන්න";
            case "Change encryption password": return "සංකේතන මුරපදය වෙනස් කරන්න";
            case "Create encryption password": return "සංකේතන මුරපදයක් සාදන්න";
            case "Drive is ready": return "Drive එක සූදානම්";
            case "Telegram connected": return "Telegram සම්බන්ධයි";
            case "Telegram setup": return "Telegram සැකසුම";
            case "Phone number": return "දුරකථන අංකය";
            case "Login code": return "පිවිසුම් කේතය";
            case "Two-step password": return "දෙපියවර මුරපදය";
            case "Account email": return "ගිණුමේ ඊමේල්";
            case "Email verification": return "ඊමේල් තහවුරු කිරීම";
            case "Needs attention": return "අවධානය අවශ්‍යයි";
            case "Drive is ready · vault unlocked": return "Drive සූදානම් · Vault විවෘතයි";
            case "Drive is ready · vault locked": return "Drive සූදානම් · Vault අගුළු දමා ඇත";
            case "Drive is ready · personal cloud storage": return "Drive සූදානම් · පෞද්ගලික වලාකුළු ගබඩාව";
            default: return value;
        }
    }

    private EditText input(String hint, int inputType) {
        EditText field = new EditText(this);
        field.setSingleLine(true);
        field.setHint(translate(hint));
        field.setHintTextColor(MUTED);
        field.setTextColor(WHITE);
        field.setTextSize(16);
        field.setInputType(inputType);
        field.setPadding(dp(12), dp(10), dp(12), dp(10));
        field.setBackgroundTintList(ColorStateList.valueOf(BLUE));
        return field;
    }

    private Button button(String label) {
        Button button = new Button(this);
        button.setText(translate(label));
        button.setAllCaps(false);
        button.setTextSize(15);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setTextColor(BG);
        button.setMinHeight(dp(52));
        button.setPadding(dp(16), dp(10), dp(16), dp(10));
        button.setBackground(ripple(Color.argb(38, 0, 0, 0), MINT, 15, null));
        button.setElevation(dp(2));
        return button;
    }

    private Button quietButton(String label) {
        Button button = new Button(this);
        button.setText(translate(label));
        button.setAllCaps(false);
        button.setTextSize(14);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setTextColor(WHITE);
        button.setMinHeight(dp(48));
        button.setPadding(dp(14), dp(8), dp(14), dp(8));
        button.setBackground(ripple(Color.argb(50, 255, 255, 255), CARD_LIGHT, 14, BORDER));
        return button;
    }

    private LinearLayout card() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(17), dp(17), dp(17), dp(17));
        box.setBackground(rounded(CARD, 20, BORDER));
        box.setElevation(dp(2));
        return box;
    }

    private TextView sectionLabel(String value) {
        TextView label = text(value, 10, MUTED, true);
        label.setLetterSpacing(0.12f);
        label.setPadding(dp(2), 0, 0, 0);
        return label;
    }

    private TextView pill(String value, int background, int foreground) {
        TextView chip = text(value, 9, foreground, true);
        chip.setLetterSpacing(0.07f);
        chip.setGravity(Gravity.CENTER);
        chip.setPadding(dp(10), dp(7), dp(10), dp(7));
        chip.setBackground(rounded(background, 30, null));
        return chip;
    }

    private void addMetric(LinearLayout parent, String value, String caption) {
        LinearLayout metric = new LinearLayout(this);
        metric.setOrientation(LinearLayout.VERTICAL);
        metric.addView(text(value, 21, WHITE, true));
        addGap(metric, 4);
        TextView hint = text(caption, 9, MUTED, true);
        hint.setLetterSpacing(0.05f);
        metric.addView(hint);
        parent.addView(metric, new LinearLayout.LayoutParams(0, -2, 1));
    }

    private View actionTile(String glyph, String title, String detail, int tint, View.OnClickListener listener) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(14), dp(13), dp(14), dp(13));
        row.setBackground(ripple(Color.argb(35, 255, 255, 255), CARD, 18, BORDER));
        row.setClickable(true);
        row.setFocusable(true);
        row.setOnClickListener(listener);
        TextView icon = text(glyph, 20, tint, true);
        icon.setGravity(Gravity.CENTER);
        icon.setBackground(rounded(tint == MINT ? Color.rgb(22, 61, 69) : Color.rgb(31, 51, 80), 13, null));
        row.addView(icon, new LinearLayout.LayoutParams(dp(42), dp(42)));
        LinearLayout copy = new LinearLayout(this);
        copy.setOrientation(LinearLayout.VERTICAL);
        copy.setPadding(dp(12), 0, dp(8), 0);
        copy.addView(text(title, 15, WHITE, true));
        addGap(copy, 4);
        TextView sub = text(detail, 11, MUTED, false);
        sub.setMaxLines(2);
        copy.addView(sub);
        row.addView(copy, new LinearLayout.LayoutParams(0, -2, 1));
        row.addView(text("›", 24, MUTED, false));
        return row;
    }

    private View fileTile(DriveItem item, String detail) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(13), dp(12), dp(13), dp(12));
        row.setBackground(rounded(CARD, 16, BORDER));
        TextView icon = text(item.directory ? "D" : fileGlyph(item.name), 11, item.directory ? MINT : BLUE, true);
        icon.setGravity(Gravity.CENTER);
        icon.setBackground(rounded(CARD_LIGHT, 12, null));
        row.addView(icon, new LinearLayout.LayoutParams(dp(38), dp(38)));
        LinearLayout copy = new LinearLayout(this);
        copy.setOrientation(LinearLayout.VERTICAL);
        copy.setPadding(dp(11), 0, 0, 0);
        TextView name = text(item.name, 14, WHITE, true);
        name.setSingleLine(true);
        name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        copy.addView(name);
        addGap(copy, 3);
        copy.addView(text(detail, 11, MUTED, false));
        row.addView(copy, new LinearLayout.LayoutParams(0, -2, 1));
        return row;
    }

    private String fileGlyph(String name) {
        int dot = name.lastIndexOf('.');
        String ext = dot < 0 ? "FILE" : name.substring(dot + 1).toUpperCase(java.util.Locale.ROOT);
        return ext.length() > 4 ? ext.substring(0, 4) : ext;
    }

    private GradientDrawable heroBackground() {
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{Color.rgb(24, 49, 79), Color.rgb(21, 36, 65), Color.rgb(24, 32, 56)});
        bg.setCornerRadius(dp(26));
        bg.setStroke(dp(1), Color.rgb(52, 82, 119));
        return bg;
    }

    private GradientDrawable rounded(int color, int radiusDp, Integer stroke) {
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(color);
        bg.setCornerRadius(dp(radiusDp));
        if (stroke != null) bg.setStroke(dp(1), stroke);
        return bg;
    }

    private RippleDrawable ripple(int rippleColor, int fillColor, int radiusDp, Integer stroke) {
        return new RippleDrawable(ColorStateList.valueOf(rippleColor), rounded(fillColor, radiusDp, stroke), rounded(Color.WHITE, radiusDp, null));
    }

    private TextView text(String value, int sp, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(translate(value));
        view.setTextSize(sp);
        view.setTextColor(color);
        view.setIncludeFontPadding(false);
        if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.setLineSpacing(dp(3), 1.0f);
        return view;
    }

    private void addGap(LinearLayout parent, int heightDp) {
        View gap = new View(this);
        parent.addView(gap, new LinearLayout.LayoutParams(1, dp(heightDp)));
    }

    private LinearLayout.LayoutParams matchWrap() { return new LinearLayout.LayoutParams(-1, -2); }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
}
