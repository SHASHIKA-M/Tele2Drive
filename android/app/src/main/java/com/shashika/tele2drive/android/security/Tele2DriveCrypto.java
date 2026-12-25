package com.shashika.tele2drive.android.security;

import org.bouncycastle.crypto.generators.SCrypt;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.Normalizer;
import java.util.Arrays;
import java.util.Base64;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Cross-platform implementation of src/cifra.js (scrypt + AES-GCM key envelope, AES-CTR files). */
public final class Tele2DriveCrypto {
    private static final int KEY_BYTES = 32;
    private static final int SALT_BYTES = 16;
    private static final int GCM_IV_BYTES = 12;
    private static final int GCM_TAG_BYTES = 16;
    private static final int SCRYPT_N = 1 << 15;
    private static final int SCRYPT_R = 8;
    private static final int SCRYPT_P = 1;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final BigInteger CTR_MODULUS = BigInteger.ONE.shiftLeft(128);

    private Tele2DriveCrypto() { }

    public static FileKeyVault createVault(String password) throws Exception {
        CreatedVault created = createVaultWithKey(password);
        Arrays.fill(created.fileKey, (byte) 0);
        return created.vault;
    }

    public static CreatedVault createVaultWithKey(String password) throws Exception {
        requirePassword(password);
        byte[] key = new byte[KEY_BYTES];
        try {
            RANDOM.nextBytes(key);
            return new CreatedVault(key, wrapKey(key, password));
        } catch (Exception error) {
            Arrays.fill(key, (byte) 0);
            throw error;
        }
    }

    public static final class CreatedVault {
        public final byte[] fileKey;
        public final FileKeyVault vault;
        private CreatedVault(byte[] fileKey, FileKeyVault vault) {
            this.fileKey = fileKey;
            this.vault = vault;
        }
    }

    /** Wraps an existing 32-byte file key using the desktop client's exact v1 envelope format. */
    public static FileKeyVault wrapKey(byte[] fileKey, String password) throws Exception {
        if (fileKey == null || fileKey.length != KEY_BYTES) throw new IllegalArgumentException("File key must be 32 bytes.");
        requirePassword(password);
        byte[] salt = new byte[SALT_BYTES];
        byte[] iv = new byte[GCM_IV_BYTES];
        RANDOM.nextBytes(salt);
        RANDOM.nextBytes(iv);
        byte[] wrappingKey = derive(password, salt);
        byte[] encrypted;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(wrappingKey, "AES"), new GCMParameterSpec(128, iv));
            encrypted = cipher.doFinal(fileKey);
        } finally {
            Arrays.fill(wrappingKey, (byte) 0);
        }
        byte[] ciphertext = Arrays.copyOf(encrypted, encrypted.length - GCM_TAG_BYTES);
        byte[] tag = Arrays.copyOfRange(encrypted, encrypted.length - GCM_TAG_BYTES, encrypted.length);
        return new FileKeyVault(1, keyId(fileKey), b64(salt), b64(iv), b64(ciphertext), b64(tag), System.currentTimeMillis());
    }

    /** Opens the desktop client's v1 key envelope. A wrong password or altered envelope is rejected. */
    public static byte[] unlock(FileKeyVault vault, String password) throws Exception {
        if (vault == null || vault.version != 1) throw new IllegalArgumentException("Unsupported Tele2Drive key-vault version.");
        requirePassword(password);
        if (vault.id == null || !vault.id.matches("(?i)[a-f0-9]{16}")
                || vault.saltBase64 == null || vault.ivBase64 == null
                || vault.encryptedKeyBase64 == null || vault.tagBase64 == null) {
            throw new IllegalArgumentException("Invalid Tele2Drive key-vault fields.");
        }
        byte[] salt = unb64(vault.saltBase64);
        byte[] iv = unb64(vault.ivBase64);
        byte[] ciphertext = unb64(vault.encryptedKeyBase64);
        byte[] tag = unb64(vault.tagBase64);
        if (salt.length != SALT_BYTES || iv.length != GCM_IV_BYTES || ciphertext.length != KEY_BYTES || tag.length != GCM_TAG_BYTES) {
            throw new IllegalArgumentException("Invalid Tele2Drive key-vault fields.");
        }
        byte[] wrapped = new byte[ciphertext.length + tag.length];
        System.arraycopy(ciphertext, 0, wrapped, 0, ciphertext.length);
        System.arraycopy(tag, 0, wrapped, ciphertext.length, tag.length);
        byte[] wrappingKey = derive(password, salt);
        byte[] fileKey;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(wrappingKey, "AES"), new GCMParameterSpec(128, iv));
            fileKey = cipher.doFinal(wrapped);
        } finally {
            Arrays.fill(wrappingKey, (byte) 0);
        }
        if (fileKey.length != KEY_BYTES || !keyId(fileKey).equalsIgnoreCase(vault.id)) {
            Arrays.fill(fileKey, (byte) 0);
            throw new SecurityException("Wrong password or invalid Tele2Drive key-vault fingerprint.");
        }
        return fileKey;
    }

    /** Decrypts a range of a CTR-encrypted part; the format matches Node's BigInt counter logic. */
    public static byte[] decryptCtr(byte[] fileKey, String ivBase64, long offset, byte[] ciphertext) throws Exception {
        if (offset < 0) throw new IllegalArgumentException("Offset must not be negative.");
        Cipher cipher = ctrCipher(fileKey, ivBase64, offset, Cipher.DECRYPT_MODE);
        byte[] clear = cipher.update(ciphertext);
        byte[] tail = cipher.doFinal();
        if (tail.length == 0) return clear;
        byte[] result = Arrays.copyOf(clear, clear.length + tail.length);
        System.arraycopy(tail, 0, result, clear.length, tail.length);
        return result;
    }

    public static String newCtrIv() {
        byte[] iv = new byte[16];
        RANDOM.nextBytes(iv);
        try { return b64(iv); }
        finally { Arrays.fill(iv, (byte) 0); }
    }

    public static Cipher ctrCipher(byte[] fileKey, String ivBase64, long offset) throws Exception {
        return ctrCipher(fileKey, ivBase64, offset, Cipher.DECRYPT_MODE);
    }

    public static Cipher ctrEncryptCipher(byte[] fileKey, String ivBase64) throws Exception {
        return ctrCipher(fileKey, ivBase64, 0, Cipher.ENCRYPT_MODE);
    }

    private static Cipher ctrCipher(byte[] fileKey, String ivBase64, long offset, int mode) throws Exception {
        if (fileKey == null || fileKey.length != KEY_BYTES) throw new IllegalArgumentException("File key must be 32 bytes.");
        if (offset < 0) throw new IllegalArgumentException("Offset must not be negative.");
        byte[] initialIv = unb64(ivBase64);
        if (initialIv.length != 16) throw new IllegalArgumentException("AES-CTR IV must be 16 bytes.");
        long wholeBlocks = offset / 16;
        BigInteger counter = new BigInteger(1, initialIv).add(BigInteger.valueOf(wholeBlocks)).mod(CTR_MODULUS);
        byte[] counterBytes = toFixed16(counter);
        Cipher cipher = Cipher.getInstance("AES/CTR/NoPadding");
        cipher.init(mode, new SecretKeySpec(fileKey, "AES"), new IvParameterSpec(counterBytes));
        int intraBlock = (int) (offset % 16);
        if (intraBlock != 0) cipher.update(new byte[intraBlock]);
        Arrays.fill(initialIv, (byte) 0);
        Arrays.fill(counterBytes, (byte) 0);
        return cipher;
    }

    public static String keyId(byte[] fileKey) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        digest.update("teledisco-id".getBytes(StandardCharsets.UTF_8));
        byte[] hash = digest.digest(fileKey);
        StringBuilder hex = new StringBuilder(16);
        for (int i = 0; i < 8; i++) hex.append(String.format(java.util.Locale.ROOT, "%02x", hash[i] & 0xff));
        Arrays.fill(hash, (byte) 0);
        return hex.toString();
    }

    private static byte[] derive(String password, byte[] salt) throws Exception {
        byte[] passBytes = Normalizer.normalize(password, Normalizer.Form.NFC).getBytes(StandardCharsets.UTF_8);
        try { return SCrypt.generate(passBytes, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, KEY_BYTES); }
        finally { Arrays.fill(passBytes, (byte) 0); }
    }

    private static byte[] toFixed16(BigInteger value) {
        byte[] raw = value.toByteArray();
        byte[] out = new byte[16];
        int source = raw.length > 16 ? raw.length - 16 : 0;
        int length = Math.min(raw.length, 16);
        System.arraycopy(raw, source, out, 16 - length, length);
        Arrays.fill(raw, (byte) 0);
        return out;
    }

    private static void requirePassword(String password) {
        if (password == null || password.length() < 6) throw new IllegalArgumentException("Password must be at least 6 characters.");
    }

    private static String b64(byte[] bytes) {
        return Base64.getEncoder().encodeToString(bytes);
    }

    private static byte[] unb64(String value) {
        return Base64.getDecoder().decode(value);
    }
}
