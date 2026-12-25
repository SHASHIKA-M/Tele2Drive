package com.shashika.tele2drive.android.telegram;

import android.content.Context;
import android.os.Build;

import com.shashika.tele2drive.android.BuildConfig;
import com.shashika.tele2drive.android.security.SafeText;
import com.shashika.tele2drive.android.security.SecureValues;

import org.drinkless.tdlib.Client;
import org.drinkless.tdlib.TdApi;

import java.io.File;
import java.io.IOException;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/** TDLib authorization state machine. It never reads SMS or notifications automatically. */
public final class TelegramSession {
    public enum Step { STARTING, PHONE, CODE, PASSWORD, EMAIL, EMAIL_CODE, READY, CLOSED, OTHER, ERROR }

    public interface Listener {
        void onStep(Step step, String message);
    }

    private final Context context;
    private final int apiId;
    private final String apiHash;
    private final Listener listener;
    private final byte[] databaseKey;
    private volatile Client client;
    private volatile boolean parametersSent;

    public TelegramSession(Context context, int apiId, String apiHash, Listener listener) {
        this.context = context.getApplicationContext();
        this.apiId = apiId;
        this.apiHash = apiHash;
        this.listener = listener;
        this.databaseKey = SecureValues.getOrCreateDatabaseKey(this.context);
    }

    public void start() {
        try {
            System.loadLibrary("tdjni");
            client = Client.create(this::onUpdate,
                    error -> report(Step.ERROR, error.getMessage()),
                    error -> report(Step.ERROR, error.getMessage()));
            Client current = client;
            current.send(new TdApi.SetLogVerbosityLevel(0), result -> handleResult(result));
        } catch (Throwable error) {
            report(Step.ERROR, "Could not start Telegram client: " + safeMessage(error));
        }
    }

    public void submitPhone(String phone) {
        send(new TdApi.SetAuthenticationPhoneNumber(phone.trim(), null));
    }

    public void submitCode(String code) {
        send(new TdApi.CheckAuthenticationCode(code.trim()));
    }

    public void submitPassword(String password) {
        send(new TdApi.CheckAuthenticationPassword(password));
    }

    public void submitEmail(String email) {
        send(new TdApi.SetAuthenticationEmailAddress(email.trim()));
    }

    public void submitEmailCode(String code) {
        send(new TdApi.CheckAuthenticationEmailCode(new TdApi.EmailAddressAuthenticationCode(code.trim())));
    }

    public void logout() { send(new TdApi.LogOut()); }

    /** Blocking request adapter for worker threads only; never call this from the UI thread. */
    @SuppressWarnings({"rawtypes", "unchecked"})
    public TdApi.Object request(TdApi.Function<?> function) throws Exception {
        Client current = client;
        if (current == null) throw new IOException("Telegram client is not running.");
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<TdApi.Object> response = new AtomicReference<>();
        current.send((TdApi.Function) function, (Client.ResultHandler) result -> {
            response.set(result);
            done.countDown();
        });
        if (!done.await(3, TimeUnit.MINUTES)) throw new IOException("Telegram request timed out.");
        TdApi.Object result = response.get();
        if (result instanceof TdApi.Error) {
            TdApi.Error error = (TdApi.Error) result;
            throw new IOException(SafeText.redact(error.code + ": " + error.message));
        }
        return result;
    }

    public void close() {
        Client current = client;
        client = null;
        if (current != null) current.send(new TdApi.Close(), result -> handleResult(result));
    }

    private void onUpdate(TdApi.Object update) {
        if (!(update instanceof TdApi.UpdateAuthorizationState)) return;
        TdApi.AuthorizationState state = ((TdApi.UpdateAuthorizationState) update).authorizationState;
        if (state instanceof TdApi.AuthorizationStateWaitTdlibParameters) {
            configureTdlib();
        } else if ("AuthorizationStateWaitEncryptionKey".equals(state.getClass().getSimpleName())) {
            checkDatabaseEncryptionKey();
        } else if (state instanceof TdApi.AuthorizationStateWaitPhoneNumber) {
            report(Step.PHONE, "Enter the phone number for your Telegram account, including country code.");
        } else if (state instanceof TdApi.AuthorizationStateWaitCode) {
            report(Step.CODE, "Enter the login code Telegram sent you. It may arrive in an existing Telegram app.");
        } else if (state instanceof TdApi.AuthorizationStateWaitPassword) {
            report(Step.PASSWORD, "Enter your Telegram two-step verification password.");
        } else if (state instanceof TdApi.AuthorizationStateWaitEmailAddress) {
            report(Step.EMAIL, "Telegram requires the email address linked to this account.");
        } else if (state instanceof TdApi.AuthorizationStateWaitEmailCode) {
            report(Step.EMAIL_CODE, "Enter the login code sent to your email.");
        } else if (state instanceof TdApi.AuthorizationStateReady) {
            report(Step.READY, "Telegram account connected.");
        } else if (state instanceof TdApi.AuthorizationStateClosed) {
            report(Step.CLOSED, "Telegram session closed.");
        } else {
            report(Step.OTHER, "Telegram needs an authorization step not supported by this early build: " + state.getClass().getSimpleName());
        }
    }

    private void checkDatabaseEncryptionKey() {
        try {
            Class<?> type = Class.forName(TdApi.class.getName() + "$CheckDatabaseEncryptionKey");
            Object function;
            try {
                Constructor<?> constructor = type.getConstructor(byte[].class);
                function = constructor.newInstance((Object) databaseKey);
            } catch (NoSuchMethodException noByteArrayConstructor) {
                function = type.getConstructor().newInstance();
                Field key = type.getField("encryptionKey");
                key.set(function, databaseKey);
            }
            send((TdApi.Function<?>) function);
        } catch (Exception error) {
            report(Step.ERROR, "Could not provide the Telegram database encryption key: " + safeMessage(error));
        }
    }

    private void configureTdlib() {
        if (parametersSent) return;
        parametersSent = true;
        File root = new File(context.getFilesDir(), "telegram");
        File database = new File(root, "database");
        File files = new File(root, "files");
        if ((!database.isDirectory() && !database.mkdirs()) || (!files.isDirectory() && !files.mkdirs())) {
            report(Step.ERROR, "Could not prepare private Telegram storage.");
            return;
        }
        TdApi.SetTdlibParameters parameters = new TdApi.SetTdlibParameters();
        parameters.useTestDc = false;
        parameters.databaseDirectory = database.getAbsolutePath();
        parameters.filesDirectory = files.getAbsolutePath();
        parameters.databaseEncryptionKey = databaseKey;
        parameters.useFileDatabase = true;
        parameters.useChatInfoDatabase = true;
        parameters.useMessageDatabase = true;
        parameters.useSecretChats = false;
        parameters.apiId = apiId;
        parameters.apiHash = apiHash;
        String language = Locale.getDefault().toLanguageTag();
        parameters.systemLanguageCode = language == null || language.isEmpty() ? "en" : language;
        parameters.deviceModel = Build.MODEL == null || Build.MODEL.isEmpty() ? "Android" : Build.MODEL;
        parameters.systemVersion = Build.VERSION.RELEASE == null ? "" : Build.VERSION.RELEASE;
        parameters.applicationVersion = BuildConfig.VERSION_NAME;
        send(parameters);
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private void send(TdApi.Function<?> request) {
        Client current = client;
        if (current == null) { report(Step.ERROR, "Telegram client is not running."); return; }
        current.send((TdApi.Function) request, (Client.ResultHandler) this::handleResult);
    }

    private void handleResult(TdApi.Object result) {
        if (result instanceof TdApi.Error) {
            TdApi.Error error = (TdApi.Error) result;
            report(Step.ERROR, error.code + ": " + error.message);
        }
    }

    private void report(Step step, String message) {
        String safeMessage = SafeText.redact(message == null ? "Telegram error." : message);
        if (listener != null) listener.onStep(step, safeMessage);
    }

    private static String safeMessage(Throwable error) {
        String message = error.getMessage();
        return message == null || message.isEmpty() ? error.getClass().getSimpleName() : message;
    }
}
