package com.shashika.tele2drive.android;

import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.net.Uri;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.text.InputType;
import android.text.Editable;
import android.text.TextWatcher;
import android.provider.DocumentsContract;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import com.shashika.tele2drive.android.drive.DriveIndex;
import com.shashika.tele2drive.android.drive.DriveItem;
import com.shashika.tele2drive.android.drive.TelegramDriveBackend;
import com.shashika.tele2drive.android.security.SecureValues;
import com.shashika.tele2drive.android.telegram.TelegramSession;

import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Native Android companion UI backed by TDLib and Android DocumentsUI. */
public final class MainActivity extends Activity {
    private static final int BG = Color.rgb(16, 24, 39);
    private static final int CARD = Color.rgb(27, 39, 58);
    private static final int WHITE = Color.rgb(242, 246, 252);
    private static final int MUTED = Color.rgb(166, 181, 203);
    private static final int BLUE = Color.rgb(105, 183, 255);
    private static final int REQUEST_OPEN_CLOUD = 201;
    private static final int REQUEST_UPLOAD = 202;
    private static final ExecutorService TASKS = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "tele2drive-android-work");
        thread.setDaemon(true);
        return thread;
    });

    private LinearLayout actions;
    private TextView stateView;
    private TextView messageView;
    private TelegramSession.Step activeStep = TelegramSession.Step.STARTING;
    private Tele2DriveApplication app;
    private String currentDirectory = "/";
    private DriveIndex.SortOrder sortOrder = DriveIndex.SortOrder.NAME_ASC;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setFitsSystemWindows(true);
        scroll.setBackgroundColor(BG);
        LinearLayout page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(24), dp(28), dp(24), dp(32));
        scroll.addView(page);

        TextView eyebrow = text("TELEGRAM CLOUD DRIVE", 12, BLUE, true);
        eyebrow.setLetterSpacing(0.08f);
        page.addView(eyebrow);
        addGap(page, 10);
        page.addView(text("Tele2Drive", 34, WHITE, true));
        addGap(page, 8);
        page.addView(text("Android companion · early build", 16, MUTED, false));
        addGap(page, 26);

        LinearLayout status = card();
        stateView = text("Starting", 20, WHITE, true);
        messageView = text("Telegram connection status will appear here.", 15, MUTED, false);
        status.addView(stateView);
        addGap(status, 8);
        status.addView(messageView);
        addGap(status, 18);
        actions = new LinearLayout(this);
        actions.setOrientation(LinearLayout.VERTICAL);
        status.addView(actions, matchWrap());
        page.addView(status, matchWrap());
        addGap(page, 16);

        LinearLayout feature = card();
        feature.addView(text("What this build is doing", 18, WHITE, true));
        addGap(feature, 12);
        feature.addView(text("Sign in, find the existing main storage channel, then browse its index or upload a file from this phone. The Android file picker exposes loaded cloud files to compatible apps.", 14, MUTED, false));
        addGap(feature, 10);
        feature.addView(text("Android uses its system file picker instead of a Windows drive letter.", 14, MUTED, false));
        page.addView(feature, matchWrap());

        setContentView(scroll);
        app = (Tele2DriveApplication) getApplication();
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
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_UPLOAD || resultCode != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        TelegramDriveBackend backend = app.getDriveBackend();
        if (backend == null) { messageView.setText("Load the Tele2Drive channel before uploading."); return; }
        stateView.setText("Uploading file");
        messageView.setText("Sending the selected file to the main storage channel. Keep the app open until it finishes.");
        TASKS.execute(() -> {
            try {
                DriveItem item = backend.upload(getApplicationContext(), uri);
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    stateView.setText("Telegram connected");
                    renderDriveControls();
                    messageView.setText("Uploaded " + item.name + " to the main storage channel.");
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    stateView.setText("Upload failed");
                    renderDriveControls();
                    messageView.setText(e.getMessage() == null ? "Could not upload this file." : e.getMessage());
                });
            }
        });
    }

    private void renderDriveControls() {
        actions.removeAllViews();
        TelegramDriveBackend backend = app.getDriveBackend();
        if (backend == null) {
            actions.addView(text("Telegram is connected. Find your existing Tele2Drive storage channel to load the drive index.", 14, MUTED, false));
            addGap(actions, 12);
            Button find = button("Find storage channel and sync");
            find.setOnClickListener(v -> discoverDrive(find));
            actions.addView(find, matchWrap());
            return;
        }

        DriveIndex index = backend.index();
        if (index.get(currentDirectory) == null || !index.get(currentDirectory).directory) currentDirectory = "/";
        messageView.setText("Drive loaded · " + index.size() + " indexed item(s)");

        LinearLayout navigation = new LinearLayout(this);
        navigation.setOrientation(LinearLayout.HORIZONTAL);
        TextView location = text(currentDirectory.equals("/") ? "My Drive" : currentDirectory, 14, WHITE, true);
        location.setGravity(Gravity.CENTER_VERTICAL);
        navigation.addView(location, new LinearLayout.LayoutParams(0, dp(48), 1));
        if (!currentDirectory.equals("/")) {
            Button up = button("Up");
            up.setOnClickListener(v -> {
                int slash = currentDirectory.lastIndexOf('/');
                currentDirectory = slash <= 0 ? "/" : currentDirectory.substring(0, slash);
                renderDriveControls();
            });
            navigation.addView(up, new LinearLayout.LayoutParams(dp(76), dp(48)));
        }
        actions.addView(navigation, matchWrap());

        EditText search = input("Search files and folders…", InputType.TYPE_CLASS_TEXT);
        LinearLayout itemContainer = new LinearLayout(this);
        itemContainer.setOrientation(LinearLayout.VERTICAL);
        search.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) { }
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                populateDriveItems(itemContainer, index, s == null ? "" : s.toString());
            }
            @Override public void afterTextChanged(Editable s) { }
        });
        actions.addView(search, matchWrap());
        addGap(actions, 8);

        Button sort = button("Sort: " + sortLabel(sortOrder));
        sort.setOnClickListener(v -> {
            sortOrder = nextSortOrder(sortOrder);
            sort.setText("Sort: " + sortLabel(sortOrder));
            populateDriveItems(itemContainer, index, search.getText().toString());
        });
        actions.addView(sort, matchWrap());
        addGap(actions, 8);
        actions.addView(itemContainer, matchWrap());
        populateDriveItems(itemContainer, index, "");

        addGap(actions, 10);
        Button browse = button("Browse in Android file picker");
        browse.setOnClickListener(v -> openCloudPicker());
        actions.addView(browse, matchWrap());
        addGap(actions, 8);
        Button upload = button("Upload a file from this phone");
        upload.setOnClickListener(v -> openUploadPicker());
        actions.addView(upload, matchWrap());
        addGap(actions, 8);
        Button refresh = button("Refresh from Telegram");
        refresh.setOnClickListener(v -> refreshDrive(refresh));
        actions.addView(refresh, matchWrap());
    }

    private void populateDriveItems(LinearLayout container, DriveIndex index, String query) {
        container.removeAllViews();
        List<DriveItem> items = query == null || query.trim().isEmpty()
                ? index.children(currentDirectory, sortOrder) : index.search(query);
        if (items.isEmpty()) {
            container.addView(text(query == null || query.trim().isEmpty()
                    ? "This folder is empty." : "No matching files or folders.", 14, MUTED, false), matchWrap());
            return;
        }
        int shown = 0;
        for (DriveItem item : items) {
            if (shown++ >= 100) {
                container.addView(text("Showing first 100 results. Refine your search to see more.", 12, MUTED, false), matchWrap());
                break;
            }
            String suffix = item.directory ? "Folder" : android.text.format.Formatter.formatFileSize(this, item.size);
            Button entry = button((item.directory ? "📁  " : "📄  ") + item.name + "   ·   " + suffix);
            entry.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
            entry.setOnClickListener(v -> {
                if (item.directory) {
                    currentDirectory = item.path;
                    renderDriveControls();
                } else {
                    openDriveFile(item);
                }
            });
            container.addView(entry, matchWrap());
            addGap(container, 5);
        }
    }

    private void openDriveFile(DriveItem item) {
        try {
            Uri uri = DocumentsContract.buildDocumentUri(
                    "com.shashika.tele2drive.android.documents", item.path);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "*/*");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(intent);
        } catch (Exception e) {
            messageView.setText("No compatible app can open this file. Use the Android file picker to choose another app.");
        }
    }

    private static DriveIndex.SortOrder nextSortOrder(DriveIndex.SortOrder current) {
        DriveIndex.SortOrder[] values = DriveIndex.SortOrder.values();
        return values[(current.ordinal() + 1) % values.length];
    }

    private static String sortLabel(DriveIndex.SortOrder order) {
        switch (order) {
            case NAME_DESC: return "Name (Z–A)";
            case SIZE_ASC: return "Size (smallest)";
            case SIZE_DESC: return "Size (largest)";
            case MODIFIED_NEWEST: return "Recently modified";
            case MODIFIED_OLDEST: return "Oldest modified";
            case NAME_ASC:
            default: return "Name (A–Z)";
        }
    }

    private void discoverDrive(Button button) {
        button.setEnabled(false);
        stateView.setText("Finding storage channel");
        messageView.setText("Checking your main and archived Telegram chats for the Tele2Drive channel.");
        TASKS.execute(() -> {
            try {
                TelegramDriveBackend backend = TelegramDriveBackend.discover(app.getSession());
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
                    messageView.setText(e.getMessage() == null ? "Could not load the Tele2Drive channel." : e.getMessage());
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
                TelegramDriveBackend backend = TelegramDriveBackend.discover(app.getSession());
                app.setDriveBackend(backend);
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    stateView.setText("Telegram connected");
                    messageView.setText("Drive refreshed from Telegram.");
                    renderDriveControls();
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    stateView.setText("Refresh failed");
                    messageView.setText(e.getMessage() == null ? "Could not refresh the drive." : e.getMessage());
                    renderDriveControls();
                });
            }
        });
    }

    private void openCloudPicker() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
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
        stateView.setText(step == TelegramSession.Step.ERROR ? "Needs attention" : label(step));
        messageView.setText(message);
        if (step == TelegramSession.Step.ERROR) renderControls(activeStep, message);
        else renderControls(step, null);
    }

    private void renderApiForm(String message) {
        activeStep = TelegramSession.Step.STARTING;
        stateView.setText("Telegram setup");
        messageView.setText(message);
        actions.removeAllViews();
        EditText apiId = input("API ID (numbers only)", InputType.TYPE_CLASS_NUMBER);
        EditText apiHash = input("API hash from my.telegram.org", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD);
        String savedId = SecureValues.get(this, "telegram.api-id");
        String savedHash = SecureValues.get(this, "telegram.api-hash");
        if (savedId != null) apiId.setText(savedId);
        if (savedHash != null) apiHash.setText(savedHash);
        actions.addView(apiId, matchWrap());
        addGap(actions, 10);
        actions.addView(apiHash, matchWrap());
        addGap(actions, 14);
        Button connect = button("Save securely and connect");
        connect.setOnClickListener(v -> {
            String id = apiId.getText().toString().trim();
            String hash = apiHash.getText().toString().trim();
            if (!id.matches("\\d{5,12}") || !hash.matches("(?i)[0-9a-f]{32}")) {
                messageView.setText("API ID must be 5–12 digits and API hash must be 32 hex characters.");
                return;
            }
            SecureValues.put(this, "telegram.api-id", id);
            SecureValues.put(this, "telegram.api-hash", hash);
            app.connect(Integer.parseInt(id), hash);
        });
        actions.addView(connect, matchWrap());
    }

    private void renderControls(TelegramSession.Step step, String error) {
        if (step == TelegramSession.Step.STARTING) {
            if (error != null) renderApiForm(error);
            else actions.removeAllViews();
            return;
        }
        if (step == TelegramSession.Step.PHONE || step == TelegramSession.Step.CODE || step == TelegramSession.Step.PASSWORD || step == TelegramSession.Step.EMAIL || step == TelegramSession.Step.EMAIL_CODE) {
            actions.removeAllViews();
            if (error != null) {
                TextView warning = text(error, 14, Color.rgb(255, 170, 150), false);
                actions.addView(warning, matchWrap());
                addGap(actions, 10);
            }
            final int type;
            final String hint;
            final String action;
            if (step == TelegramSession.Step.PHONE) {
                type = InputType.TYPE_CLASS_PHONE; hint = "+65… phone number"; action = "Request Telegram code";
            } else if (step == TelegramSession.Step.CODE) {
                type = InputType.TYPE_CLASS_NUMBER; hint = "Telegram login code"; action = "Verify code";
            } else if (step == TelegramSession.Step.PASSWORD) {
                type = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD; hint = "Two-step verification password"; action = "Verify password";
            } else if (step == TelegramSession.Step.EMAIL) {
                type = InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS; hint = "Account email address"; action = "Continue with email";
            } else {
                type = InputType.TYPE_CLASS_NUMBER; hint = "Email login code"; action = "Verify email code";
            }
            EditText value = input(hint, type);
            actions.addView(value, matchWrap());
            addGap(actions, 12);
            Button submit = button(action);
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
            actions.addView(submit, matchWrap());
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
            actions.addView(text(error, 14, Color.rgb(255, 170, 150), false));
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

    private EditText input(String hint, int inputType) {
        EditText field = new EditText(this);
        field.setSingleLine(true);
        field.setHint(hint);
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
        button.setText(label);
        button.setAllCaps(false);
        button.setTextColor(BG);
        button.setBackgroundTintList(ColorStateList.valueOf(BLUE));
        return button;
    }

    private LinearLayout card() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(dp(18), dp(18), dp(18), dp(18));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(CARD);
        bg.setCornerRadius(dp(18));
        box.setBackground(bg);
        return box;
    }

    private TextView text(String value, int sp, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(sp);
        view.setTextColor(color);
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
