package com.shashika.tele2drive.android.security;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public final class SafeTextTest {
    @Test public void redactsCredentialsTokensAndPhoneNumbers() {
        String hash = "0123456789abcdef0123456789abcdef";
        String token = "a".repeat(90);
        String input = "apiHash=" + hash + " credential=" + token + " contact +1 555 123 4567";
        String redacted = SafeText.redact(input);
        assertFalse(redacted.contains(hash));
        assertFalse(redacted.contains(token));
        assertFalse(redacted.contains("+1 555 123 4567"));
        assertTrue(redacted.contains("[redacted-secret]"));
        assertTrue(redacted.contains("[redacted-token]"));
        assertTrue(redacted.contains("[redacted-phone]"));
    }

    @Test public void redactsPaddedTokensAndLabeledPasswords() {
        String token = "Ab3_".repeat(24) + "==";
        String redacted = SafeText.redact("credential " + token + " password: correct horse");
        assertFalse(redacted.contains(token));
        assertFalse(redacted.contains("correct horse"));
        assertTrue(redacted.contains("[redacted-secret]"));
        String databaseKey = SafeText.redact("databaseEncryptionKey=short-database-key");
        assertFalse(databaseKey.contains("short-database-key"));
        assertTrue(databaseKey.contains("[redacted-secret]"));
        String camelPassword = SafeText.redact("currentPassword=correct horse; still secret");
        assertFalse(camelPassword.contains("correct horse"));
        assertFalse(camelPassword.contains("still secret"));
        assertTrue(camelPassword.contains("[redacted-secret]"));
    }

    @Test public void preservesOrdinaryMessagesAndNull() {
        assertEquals("Telegram request timed out after 42", SafeText.redact("Telegram request timed out after 42"));
        assertEquals("File /Reports/report.txt is unavailable", SafeText.redact("File /Reports/report.txt is unavailable"));
        assertEquals("2026-12-20 report-12345.txt", SafeText.redact("2026-12-20 report-12345.txt"));
        String labeledPhone = SafeText.redact("phone=+1 555 123 4567; try again");
        assertFalse(labeledPhone.contains("+1 555 123 4567"));
        assertTrue(labeledPhone.contains("; try again"));
        assertNull(SafeText.redact(null));
    }
}
