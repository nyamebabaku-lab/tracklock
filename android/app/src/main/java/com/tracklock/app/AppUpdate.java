package com.tracklock.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * App updates. The newest release is read from GitHub (tag android-v1.0.N → version code N).
 * The minimum allowed version comes from the server (admin sets it). In the background, every 6 hours:
 *   - Device Owner phones (full protection) install the update silently;
 *   - other phones get a notification ("Update required" when below the minimum) that opens the app's update screen.
 * The app screen installs through the system installer (one confirmation tap).
 */
public class AppUpdate extends BroadcastReceiver {
    static final String LATEST = "https://api.github.com/repos/nyamebabaku-lab/tracklock/releases/latest";
    static final String CH = "updates";
    static final int NOTE_ID = 4242;
    static volatile boolean busy;

    public static int code(Context c) {
        try {
            PackageInfo p = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? (int) p.getLongVersionCode() : p.versionCode;
        } catch (Exception e) { return 0; }
    }

    public static String name(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Exception e) { return "?"; }
    }

    static String get(String url) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(15000); h.setReadTimeout(20000);
        h.setRequestProperty("Accept", "application/vnd.github+json");
        h.setRequestProperty("User-Agent", "TrackLockPro");
        try (InputStream in = h.getInputStream()) {
            ByteArrayOutputStream b = new ByteArrayOutputStream(); byte[] buf = new byte[8192]; int n;
            while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
            return b.toString("UTF-8");
        } finally { h.disconnect(); }
    }

    /** {code, name, url} of the newest Android release, or null. */
    public static JSONObject latest() {
        try {
            JSONObject r = new JSONObject(get(LATEST));
            String tag = r.optString("tag_name", "");
            if (!tag.startsWith("android-v")) return null;
            String ver = tag.substring(9);
            int code = Integer.parseInt(ver.substring(ver.lastIndexOf('.') + 1));
            String url = "";
            JSONArray a = r.optJSONArray("assets");
            for (int i = 0; a != null && i < a.length(); i++) if (a.getJSONObject(i).optString("name").endsWith(".apk")) url = a.getJSONObject(i).optString("browser_download_url");
            if (url.isEmpty()) return null;
            JSONObject o = new JSONObject(); o.put("code", code); o.put("name", ver); o.put("url", url);
            return o;
        } catch (Exception e) { return null; }
    }

    static int minCode(Context c) {
        try { return new JSONObject(Api.rpc(c, "tracklock_update_policy", new JSONObject())).optInt("min_android_code", 0); }
        catch (Exception e) { return Prefs.p(c).getInt("min_code", 0); }
    }

    /** Background check (call from the service loop; runs at most every 6 h, on its own thread). */
    public static void maybeCheck(Context c) {
        long last = Prefs.p(c).getLong("update_checked", 0);
        if (busy || System.currentTimeMillis() - last < 6 * 3600_000L) return;
        Prefs.p(c).edit().putLong("update_checked", System.currentTimeMillis()).apply();
        new Thread(() -> {
            JSONObject l = latest();
            int min = minCode(c), mine = code(c);
            Prefs.p(c).edit().putInt("min_code", min).apply();
            if (l == null || l.optInt("code") <= mine) return;
            if (OwnerPolicy.isOwner(c)) { try { install(c, l.optString("url")); } catch (Exception ignored) {} return; }
            notifyUpdate(c, l.optString("name"), mine < min);
        }).start();
    }

    static void notifyUpdate(Context c, String ver, boolean required) {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null)
            nm.createNotificationChannel(new NotificationChannel(CH, "App updates", NotificationManager.IMPORTANCE_DEFAULT));
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        PendingIntent pi = open == null ? null : PendingIntent.getActivity(c, 7, open, PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(c, CH)
            .setSmallIcon(android.R.drawable.stat_sys_download_done)
            .setContentTitle(required ? "TrackLock Pro: update required" : "TrackLock Pro update available")
            .setContentText("Version " + ver + " is ready. Tap to update.")
            .setContentIntent(pi).setAutoCancel(true).build();
        try { nm.notify(NOTE_ID, n); } catch (Exception ignored) {}
    }

    /** Downloads the APK and hands it to the system installer. Device Owner: installs silently; others: one confirm tap. */
    public static void install(Context c, String url) throws Exception {
        busy = true;
        try {
            File f = new File(c.getCacheDir(), "update.apk");
            HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
            h.setInstanceFollowRedirects(true); h.setConnectTimeout(20000); h.setReadTimeout(60000);
            h.setRequestProperty("User-Agent", "TrackLockPro");
            try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                byte[] buf = new byte[65536]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            } finally { h.disconnect(); }
            PackageInstaller pi = c.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            sp.setAppPackageName(c.getPackageName());
            if (Build.VERSION.SDK_INT >= 31) sp.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED);
            int id = pi.createSession(sp);
            try (PackageInstaller.Session s = pi.openSession(id)) {
                try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("app.apk", 0, f.length())) {
                    byte[] buf = new byte[65536]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    s.fsync(out);
                }
                Intent done = new Intent(c, AppUpdate.class).setAction("com.tracklock.app.UPDATE_STATUS");
                int fl = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                s.commit(PendingIntent.getBroadcast(c, id, done, fl).getIntentSender());
            }
        } finally { busy = false; }
    }

    /** Installer result: show the system confirmation screen when it asks for one. */
    @Override public void onReceive(Context c, Intent i) {
        int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, -999);
        if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
            if (confirm != null) { confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); try { c.startActivity(confirm); } catch (Exception ignored) {} }
        } else if (st != PackageInstaller.STATUS_SUCCESS) {
            Prefs.p(c).edit().putString("update_error", String.valueOf(i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE))).apply();
        }
    }
}
