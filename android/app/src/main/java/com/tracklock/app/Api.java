package com.tracklock.app;

import android.content.Context;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;

/** Calls the public.tracklock_* functions with the anon key + this device's secret key. No sign-in needed. */
public final class Api {
    private Api() {}

    public static String iso(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(ms));
    }

    /** Returns the response body; throws on network errors or a non-2xx answer. */
    public static String rpc(Context c, String fn, JSONObject args) throws Exception {
        String base = Prefs.url(c);
        if (base.isEmpty()) throw new IllegalStateException("not configured");
        HttpURLConnection h = (HttpURLConnection) new URL(base + "/rest/v1/rpc/" + fn).openConnection();
        h.setConnectTimeout(15000);
        h.setReadTimeout(20000);
        h.setRequestMethod("POST");
        h.setDoOutput(true);
        h.setRequestProperty("Content-Type", "application/json");
        h.setRequestProperty("apikey", Prefs.anon(c));
        h.setRequestProperty("Authorization", "Bearer " + Prefs.anon(c));
        // The functions live in the "public" schema; without this the server looks in its first exposed schema and fails.
        h.setRequestProperty("Content-Profile", "public");
        try (OutputStream o = h.getOutputStream()) { o.write(args.toString().getBytes("UTF-8")); }
        int code = h.getResponseCode();
        InputStream in = code >= 400 ? h.getErrorStream() : h.getInputStream();
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        if (in != null) { byte[] buf = new byte[8192]; int n; while ((n = in.read(buf)) > 0) b.write(buf, 0, n); in.close(); }
        String body = b.toString("UTF-8");
        h.disconnect();
        if (code >= 400) throw new ApiError(code, body);
        return body;
    }

    public static final class ApiError extends Exception {
        public final int code;
        ApiError(int code, String body) { super("HTTP " + code + ": " + body); this.code = code; }
        /** The server no longer knows this key (device removed from the dashboard, or re-enrolled elsewhere). */
        public boolean unknownDevice() { return getMessage() != null && (getMessage().contains("unknown device") || getMessage().contains("bad device key")); }
    }
}
