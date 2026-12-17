package com.tracklock.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.provider.Settings;
import java.security.MessageDigest;

/** Everything the background protection needs, stored natively so it works without the app screen open. */
public final class Prefs {
    private static final String FILE = "tracklock";
    private Prefs() {}

    public static SharedPreferences p(Context c) { return c.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE); }

    public static String url(Context c) { return p(c).getString("url", ""); }
    public static String anon(Context c) { return p(c).getString("anon", ""); }
    public static String key(Context c) { return p(c).getString("device_key", ""); }
    public static boolean enabled(Context c) { return p(c).getBoolean("enabled", false) && !key(c).isEmpty(); }
    public static boolean lost(Context c) { return p(c).getBoolean("lost", false); }
    /** False only when the server said the free trial ended and the device isn't paid for (unknown = allowed). */
    public static boolean licensed(Context c) { return p(c).getBoolean("licensed", true); }
    public static int intervalS(Context c) { return p(c).getInt("interval_s", 300); }
    public static boolean locked(Context c) { return p(c).getBoolean("locked", false); }
    public static String lockMessage(Context c) { return p(c).getString("lock_msg", "This device is lost. Please call the owner."); }
    public static String lockPhone(Context c) { return p(c).getString("lock_phone", ""); }

    public static String deviceName(Context c) { return p(c).getString("device_name", "This phone"); }

    /** Up to 3 numbers that get SIM-change alerts by SMS (stored only on the phone, so it works offline). */
    public static String[] trusted(Context c) {
        String s = p(c).getString("trusted", "");
        return s.isEmpty() ? new String[0] : s.split(",");
    }

    /** Last digits match, so 0244123456, +233244123456 and 233244123456 are the same number. */
    public static boolean sameNumber(String a, String b) {
        String x = a == null ? "" : a.replaceAll("[^0-9]", ""), y = b == null ? "" : b.replaceAll("[^0-9]", "");
        if (x.length() < 7 || y.length() < 7) return false;
        int n = Math.min(9, Math.min(x.length(), y.length()));
        return x.substring(x.length() - n).equals(y.substring(y.length() - n));
    }

    public static String deviceUid(Context c) {
        String id = Settings.Secure.getString(c.getContentResolver(), Settings.Secure.ANDROID_ID);
        return id == null || id.isEmpty() ? p(c).getString("fallback_uid", java.util.UUID.randomUUID().toString()) : id;
    }

    public static String sha256(String s) {
        try {
            byte[] h = MessageDigest.getInstance("SHA-256").digest(s.getBytes("UTF-8"));
            StringBuilder b = new StringBuilder();
            for (byte x : h) b.append(String.format("%02x", x));
            return b.toString();
        } catch (Exception e) { return ""; }
    }

    public static String pinHash(Context c, String pin) { return sha256("tracklock:" + deviceUid(c) + ":" + pin); }
    public static boolean hasPin(Context c) { return !p(c).getString("pin_hash", "").isEmpty(); }
    public static boolean pinOk(Context c, String pin) { return pin != null && hasPin(c) && p(c).getString("pin_hash", "").equals(pinHash(c, pin)); }
}
