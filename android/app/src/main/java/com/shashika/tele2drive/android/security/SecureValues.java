package com.shashika.tele2drive.android.security;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.SecureRandom;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Small encrypted preference store; the AES key is non-exportable in Android Keystore. */
public final class SecureValues {
    private static final String PREFS = "secure_values";
    private static final String KEY_ALIAS = "tele2drive.android.preferences.v1";
    private static final int GCM_TAG_BITS = 128;

    private SecureValues() { }

    public static String get(Context context, String name) {
        String encoded = prefs(context).getString(name, null);
        if (encoded == null) return null;
        try {
            byte[] packed = Base64.decode(encoded, Base64.NO_WRAP);
            ByteBuffer buffer = ByteBuffer.wrap(packed);
            int ivLength = Byte.toUnsignedInt(buffer.get());
            if (ivLength < 12 || ivLength > 16 || buffer.remaining() <= ivLength) throw new GeneralSecurityException("Invalid encrypted preference");
            byte[] iv = new byte[ivLength];
            buffer.get(iv);
            byte[] ciphertext = new byte[buffer.remaining()];
            buffer.get(ciphertext);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(GCM_TAG_BITS, iv));
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            return new String(cipher.doFinal(ciphertext), StandardCharsets.UTF_8);
        } catch (Exception e) {
            throw new IllegalStateException("Could not decrypt saved Tele2Drive setting: " + name, e);
        }
    }

    public static void put(Context context, String name, String value) {
        put(context, name, value, false);
    }

    /** Synchronously persists a security-critical value before dependent state is published. */
    public static void putDurable(Context context, String name, String value) {
        put(context, name, value, true);
    }

    @SuppressWarnings("ApplySharedPref")
    private static void put(Context context, String name, String value, boolean durable) {
        SharedPreferences.Editor editor = prefs(context).edit();
        if (value == null) {
            if (durable) {
                if (!editor.remove(name).commit()) throw new IllegalStateException("Could not remove Tele2Drive setting: " + name);
            } else editor.remove(name).apply();
            return;
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            byte[] ciphertext = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] iv = cipher.getIV();
            ByteBuffer packed = ByteBuffer.allocate(1 + iv.length + ciphertext.length);
            packed.put((byte) iv.length).put(iv).put(ciphertext);
            editor.putString(name, Base64.encodeToString(packed.array(), Base64.NO_WRAP));
            if (durable) {
                if (!editor.commit()) throw new IllegalStateException("Could not save Tele2Drive setting: " + name);
            } else editor.apply();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Could not encrypt Tele2Drive setting: " + name, e);
        }
    }

    public static synchronized byte[] getOrCreateDatabaseKey(Context context) {
        String stored = get(context, "tdlib.database-key");
        if (stored != null) return Base64.decode(stored, Base64.NO_WRAP);
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        // TDLib can restore its database immediately; persist the key before returning it.
        putDurable(context, "tdlib.database-key", Base64.encodeToString(bytes, Base64.NO_WRAP));
        return bytes;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey key() throws GeneralSecurityException {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        try { store.load(null); }
        catch (Exception e) { throw new GeneralSecurityException("Android Keystore unavailable", e); }
        if (store.containsAlias(KEY_ALIAS)) return (SecretKey) store.getKey(KEY_ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build());
        return generator.generateKey();
    }
}
