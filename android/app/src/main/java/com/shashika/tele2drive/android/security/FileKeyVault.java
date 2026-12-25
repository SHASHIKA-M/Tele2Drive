package com.shashika.tele2drive.android.security;

import org.json.JSONException;
import org.json.JSONObject;

/** The version-1 key envelope used by the Windows Tele2Drive client. */
public final class FileKeyVault {
    public final int version;
    public final String id;
    public final String saltBase64;
    public final String ivBase64;
    public final String encryptedKeyBase64;
    public final String tagBase64;
    public final long updatedAt;

    public FileKeyVault(int version, String id, String saltBase64, String ivBase64,
                        String encryptedKeyBase64, String tagBase64, long updatedAt) {
        this.version = version;
        this.id = id;
        this.saltBase64 = saltBase64;
        this.ivBase64 = ivBase64;
        this.encryptedKeyBase64 = encryptedKeyBase64;
        this.tagBase64 = tagBase64;
        this.updatedAt = updatedAt;
    }

    public static FileKeyVault fromJson(JSONObject value) throws JSONException {
        if (value == null) return null;
        return new FileKeyVault(value.optInt("v", 0), value.optString("id", ""),
                value.optString("sal", ""), value.optString("iv", ""),
                value.optString("chave", ""), value.optString("tag", ""), value.optLong("at", 0));
    }

    public JSONObject toJson() throws JSONException {
        JSONObject value = new JSONObject();
        value.put("v", version);
        value.put("id", id);
        value.put("sal", saltBase64);
        value.put("iv", ivBase64);
        value.put("chave", encryptedKeyBase64);
        value.put("tag", tagBase64);
        value.put("at", updatedAt);
        return value;
    }
}
