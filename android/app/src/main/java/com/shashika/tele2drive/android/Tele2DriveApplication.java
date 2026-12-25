package com.shashika.tele2drive.android;

import android.app.Application;

import com.shashika.tele2drive.android.drive.DriveBackendRegistry;
import com.shashika.tele2drive.android.drive.TelegramDriveBackend;
import com.shashika.tele2drive.android.telegram.TelegramSession;

/** Keeps one TDLib client alive across Activity recreation while the app process is alive. */
public final class Tele2DriveApplication extends Application {
    private TelegramSession session;
    private TelegramDriveBackend driveBackend;
    private TelegramSession.Listener screenListener;
    private TelegramSession.Step lastStep = TelegramSession.Step.STARTING;
    private long sessionGeneration;
    private String lastMessage = "Telegram is not connected.";

    public synchronized void setScreenListener(TelegramSession.Listener listener) {
        screenListener = listener;
        if (listener != null && session != null) listener.onStep(lastStep, lastMessage);
    }

    public synchronized void connect(int apiId, String apiHash) {
        if (session != null && lastStep != TelegramSession.Step.ERROR && lastStep != TelegramSession.Step.CLOSED) return;
        if (session != null) session.close();
        driveBackend = null;
        DriveBackendRegistry.set(this, null);
        long generation = ++sessionGeneration;
        session = new TelegramSession(this, apiId, apiHash, (step, message) -> onSessionStep(generation, step, message));
        lastStep = TelegramSession.Step.STARTING;
        lastMessage = "Starting secure Telegram connection…";
        session.start();
    }

    public synchronized TelegramSession getSession() { return session; }
    public synchronized TelegramDriveBackend getDriveBackend() { return driveBackend; }

    public synchronized void setDriveBackend(TelegramDriveBackend backend) {
        driveBackend = backend;
        DriveBackendRegistry.set(this, backend);
    }

    private synchronized void onSessionStep(long generation, TelegramSession.Step step, String message) {
        if (generation != sessionGeneration) return;
        lastStep = step;
        lastMessage = message;
        if (step == TelegramSession.Step.CLOSED) {
            driveBackend = null;
            DriveBackendRegistry.set(this, null);
        }
        TelegramSession.Listener listener = screenListener;
        if (listener != null) listener.onStep(step, message);
    }
}
