package com.shashika.tele2drive.android.security;

import org.junit.Test;

import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Properties;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

public final class Tele2DriveCryptoTest {
    private Properties vector() throws Exception {
        Properties values = new Properties();
        try (InputStream input = getClass().getClassLoader().getResourceAsStream("desktop-crypto-vector.properties")) {
            if (input == null) throw new AssertionError("Missing Windows-client crypto fixture.");
            values.load(new InputStreamReader(input, StandardCharsets.UTF_8));
        }
        return values;
    }

    private FileKeyVault fixtureVault(Properties values) {
        return new FileKeyVault(1, values.getProperty("keyId"), values.getProperty("salt"),
                values.getProperty("gcmIv"), values.getProperty("wrappedKey"), values.getProperty("tag"), 1);
    }

    @Test public void opensWindowsScryptAesGcmKeyEnvelope() throws Exception {
        Properties values = vector();
        byte[] actual = Tele2DriveCrypto.unlock(fixtureVault(values), values.getProperty("password"));
        assertArrayEquals(Base64.getDecoder().decode(values.getProperty("key")), actual);
        assertEquals(values.getProperty("keyId"), Tele2DriveCrypto.keyId(actual));
    }

    @Test public void rejectsWrongPasswordAndModifiedFingerprint() throws Exception {
        Properties values = vector();
        try {
            Tele2DriveCrypto.unlock(fixtureVault(values), "wrong password");
            fail("Wrong password must not unlock the key.");
        } catch (javax.crypto.AEADBadTagException expected) { }
        FileKeyVault badId = new FileKeyVault(1, "0000000000000000", values.getProperty("salt"),
                values.getProperty("gcmIv"), values.getProperty("wrappedKey"), values.getProperty("tag"), 1);
        try {
            Tele2DriveCrypto.unlock(badId, values.getProperty("password"));
            fail("Key fingerprint mismatch must be rejected.");
        } catch (SecurityException expected) { }
    }

    @Test public void decryptsWindowsAesCtrFileAndRandomAccessRanges() throws Exception {
        Properties values = vector();
        byte[] key = Base64.getDecoder().decode(values.getProperty("key"));
        byte[] ciphertext = Base64.getDecoder().decode(values.getProperty("encrypted"));
        byte[] clear = Base64.getDecoder().decode(values.getProperty("clear"));
        assertArrayEquals(clear, Tele2DriveCrypto.decryptCtr(key, values.getProperty("ctrIv"), 0, ciphertext));
        int[] offsets = {0, 1, 5, 15, 16, 17, 31, 32, 47, 48, 63};
        for (int offset : offsets) {
            int length = Math.min(17, ciphertext.length - offset);
            byte[] actual = Tele2DriveCrypto.decryptCtr(key, values.getProperty("ctrIv"), offset,
                    java.util.Arrays.copyOfRange(ciphertext, offset, offset + length));
            assertArrayEquals("CTR random-access offset " + offset,
                    java.util.Arrays.copyOfRange(clear, offset, offset + length), actual);
        }
    }

    @Test public void encryptsBytesIdenticallyToWindowsAesCtr() throws Exception {
        Properties values = vector();
        byte[] key = Base64.getDecoder().decode(values.getProperty("key"));
        byte[] clear = Base64.getDecoder().decode(values.getProperty("clear"));
        byte[] actual = Tele2DriveCrypto.ctrEncryptCipher(key, values.getProperty("ctrIv")).doFinal(clear);
        assertArrayEquals(Base64.getDecoder().decode(values.getProperty("encrypted")), actual);
    }

    @Test public void createsAndReopensAesGcmKeyEnvelope() throws Exception {
        byte[] key = Base64.getDecoder().decode(vector().getProperty("key"));
        FileKeyVault wrapped = Tele2DriveCrypto.wrapKey(key, "long enough test password");
        assertEquals(1, wrapped.version);
        assertEquals(Tele2DriveCrypto.keyId(key), wrapped.id);
        assertArrayEquals(key, Tele2DriveCrypto.unlock(wrapped, "long enough test password"));
    }

    @Test public void rejectsTamperedCiphertextAndAuthenticationTag() throws Exception {
        Properties values = vector();
        byte[] ciphertext = Base64.getDecoder().decode(values.getProperty("wrappedKey"));
        ciphertext[0] ^= 1;
        FileKeyVault tamperedCiphertext = new FileKeyVault(1, values.getProperty("keyId"),
                values.getProperty("salt"), values.getProperty("gcmIv"),
                Base64.getEncoder().encodeToString(ciphertext), values.getProperty("tag"), 1);
        try {
            Tele2DriveCrypto.unlock(tamperedCiphertext, values.getProperty("password"));
            fail("Tampered ciphertext must not unlock the key.");
        } catch (javax.crypto.AEADBadTagException expected) { }

        byte[] tag = Base64.getDecoder().decode(values.getProperty("tag"));
        tag[0] ^= 1;
        FileKeyVault tamperedTag = new FileKeyVault(1, values.getProperty("keyId"),
                values.getProperty("salt"), values.getProperty("gcmIv"),
                values.getProperty("wrappedKey"), Base64.getEncoder().encodeToString(tag), 1);
        try {
            Tele2DriveCrypto.unlock(tamperedTag, values.getProperty("password"));
            fail("Tampered authentication tag must not unlock the key.");
        } catch (javax.crypto.AEADBadTagException expected) { }
    }

    @Test public void rejectsMalformedVaultFields() throws Exception {
        Properties values = vector();
        FileKeyVault invalid = new FileKeyVault(1, values.getProperty("keyId"), "AA==",
                values.getProperty("gcmIv"), values.getProperty("wrappedKey"), values.getProperty("tag"), 1);
        try {
            Tele2DriveCrypto.unlock(invalid, values.getProperty("password"));
            fail("Invalid salt length must be rejected.");
        } catch (IllegalArgumentException expected) { }
    }

    @Test public void normalizesUnicodePasswordsAndRotatesVault() throws Exception {
        byte[] key = Base64.getDecoder().decode(vector().getProperty("key"));
        String composed = "p\u00e4ssword-\u2603";
        String decomposed = "pa\u0308ssword-\u2603";
        FileKeyVault original = Tele2DriveCrypto.wrapKey(key, composed);
        assertArrayEquals(key, Tele2DriveCrypto.unlock(original, decomposed));

        FileKeyVault rotated = Tele2DriveCrypto.wrapKey(key, "replacement-password");
        assertEquals(Tele2DriveCrypto.keyId(key), rotated.id);
        assertArrayEquals(key, Tele2DriveCrypto.unlock(rotated, "replacement-password"));
        try {
            Tele2DriveCrypto.unlock(rotated, composed);
            fail("The old password must not unlock a rotated vault.");
        } catch (javax.crypto.AEADBadTagException expected) { }
    }

    @Test public void rejectsMissingMalformedAndUnsupportedVaultFields() throws Exception {
        Properties values = vector();
        FileKeyVault[] invalid = {
                new FileKeyVault(1, values.getProperty("keyId"), null, values.getProperty("gcmIv"),
                        values.getProperty("wrappedKey"), values.getProperty("tag"), 1),
                new FileKeyVault(2, values.getProperty("keyId"), values.getProperty("salt"),
                        values.getProperty("gcmIv"), values.getProperty("wrappedKey"), values.getProperty("tag"), 1),
                new FileKeyVault(1, values.getProperty("keyId"), values.getProperty("salt"),
                        values.getProperty("gcmIv"), Base64.getEncoder().encodeToString(new byte[4]),
                        values.getProperty("tag"), 1),
                new FileKeyVault(1, null, values.getProperty("salt"), values.getProperty("gcmIv"),
                        values.getProperty("wrappedKey"), values.getProperty("tag"), 1),
                new FileKeyVault(1, "not-a-key-id", values.getProperty("salt"), values.getProperty("gcmIv"),
                        values.getProperty("wrappedKey"), values.getProperty("tag"), 1),
                new FileKeyVault(1, values.getProperty("keyId"), "not base64!", values.getProperty("gcmIv"),
                        values.getProperty("wrappedKey"), values.getProperty("tag"), 1)
        };
        for (FileKeyVault vault : invalid) {
            try {
                Tele2DriveCrypto.unlock(vault, values.getProperty("password"));
                fail("Malformed vault fields must be rejected.");
            } catch (IllegalArgumentException | SecurityException expected) { }
        }
    }

    @Test public void decryptsCtrRangesAcrossCounterWrap() throws Exception {
        Properties values = vector();
        byte[] key = Base64.getDecoder().decode(values.getProperty("key"));
        byte[] iv = new byte[16];
        java.util.Arrays.fill(iv, (byte) 0xff);
        String wrapIv = Base64.getEncoder().encodeToString(iv);
        byte[] clear = new byte[64];
        for (int i = 0; i < clear.length; i++) clear[i] = (byte) (i * 7 + 3);
        byte[] encrypted = Tele2DriveCrypto.ctrEncryptCipher(key, wrapIv).doFinal(clear);
        int[] offsets = {0, 1, 15, 16, 17, 31, 32, 47, 48, 63};
        for (int offset : offsets) {
            int length = Math.min(17, encrypted.length - offset);
            byte[] actual = Tele2DriveCrypto.decryptCtr(key, wrapIv, offset,
                    java.util.Arrays.copyOfRange(encrypted, offset, offset + length));
            assertArrayEquals("CTR counter-wrap offset " + offset,
                    java.util.Arrays.copyOfRange(clear, offset, offset + length), actual);
        }
    }
}
