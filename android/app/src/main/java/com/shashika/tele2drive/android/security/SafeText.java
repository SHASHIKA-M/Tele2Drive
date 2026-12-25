package com.shashika.tele2drive.android.security;

import java.util.regex.Pattern;

/** Redacts credentials and account identifiers before errors reach logs or UI surfaces. */
public final class SafeText {
    private static final Pattern LABELED_PASSWORD = Pattern.compile(
            "(?i)\\b([a-z][a-z0-9_]*[_ -]*password|password)(\\s*[:=]\\s*)[^\\r\\n]+");
    private static final Pattern CAMEL_CASE_SECRET = Pattern.compile(
            "(?i)\\b((?:api|database|encryption|file|vault|current|new|auth|access|refresh|session|telegram|tdlib)[a-z0-9]*(?:key|hash|token|secret))(\\s*[:=]\\s*)[^\\s;]+");
    private static final Pattern LABELED_SECRET = Pattern.compile(
            "(?i)\\b(api[_ -]?hash|session|token|secret|key)(\\s*[:=]\\s*)[^\\s;]+");
    private static final Pattern API_HASH = Pattern.compile("\\b[0-9a-fA-F]{32}\\b");
    private static final Pattern LONG_TOKEN = Pattern.compile(
            "(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{80,}={0,2}(?![A-Za-z0-9_-])");
    private static final Pattern LABELED_PHONE = Pattern.compile(
            "(?i)\\b(phone(?:\\s+number)?|telephone)(\\s*[:=]\\s*)[^\\r\\n;]+");
    private static final Pattern PHONE = Pattern.compile(
            "(?<![\\w+])\\+\\d[\\d ()-]{5,24}\\d(?![\\w])");

    private SafeText() { }

    public static String redact(String value) {
        if (value == null) return null;
        String result = LABELED_PASSWORD.matcher(value).replaceAll("$1$2[redacted-secret]");
        result = CAMEL_CASE_SECRET.matcher(result).replaceAll("$1$2[redacted-secret]");
        result = LABELED_PHONE.matcher(result).replaceAll("$1$2[redacted-phone]");
        result = LABELED_SECRET.matcher(result).replaceAll("$1$2[redacted-secret]");
        result = API_HASH.matcher(result).replaceAll("[redacted-secret]");
        result = LONG_TOKEN.matcher(result).replaceAll("[redacted-token]");
        return PHONE.matcher(result).replaceAll("[redacted-phone]");
    }
}
