package com.tracklock.app;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * The always-on protection: records GPS into the offline queue, uploads when there's internet,
 * picks up commands (lock / alarm / locate / lost mode) and restarts itself after reboots or being killed.
 */
public class TrackerService extends Service {
    
    private static final String CH = "tracklock_protect";
    private static final int NOTE_ID = 7101;
    private static volatile boolean running;
    private final long startedAt = SystemClock.elapsedRealtime();

    private final Handler h = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private LocationManager lm;
    private long lastStoredAt;
    private long lastPointTime;
    private int listeningInterval = -1;
    private ConnectivityManager.NetworkCallback netCb;

    public static boolean isRunning() { return running; }

    /** Instant screen lock (needs Device admin). Used by the dashboard Lock and SMS "TL LOCK". */
    public static boolean lockScreenNow(Context c) {
        try {
            DevicePolicyManager dpm = (DevicePolicyManager) c.getSystemService(DEVICE_POLICY_SERVICE);
            if (dpm.isAdminActive(new ComponentName(c, AdminReceiver.class))) { dpm.lockNow(); return true; }
        } catch (Exception ignored) {}
        return false;
    }

    public static void start(Context c) {
        if (!Prefs.enabled(c)) return;
        try { ContextCompat.startForegroundService(c, new Intent(c, TrackerService.class)); } catch (Exception ignored) {}
        scheduleWatchdog(c);
    }

    /** Ask the running service to sync now (after unlock, a test, or a new setting). */
    public static void kick(Context c) {
        if (!Prefs.enabled(c)) return;
        try { ContextCompat.startForegroundService(c, new Intent(c, TrackerService.class).setAction("kick")); } catch (Exception ignored) {}
    }

    /** Every ~15 minutes Android wakes BootReceiver, which restarts the service if something killed it. */
    public static void scheduleWatchdog(Context c) {
        try {
            AlarmManager am = (AlarmManager) c.getSystemService(ALARM_SERVICE);
            PendingIntent pi = PendingIntent.getBroadcast(c, 1, new Intent(c, BootReceiver.class).setAction(BootReceiver.WATCHDOG), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            am.setInexactRepeating(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 15 * 60000L, AlarmManager.INTERVAL_FIFTEEN_MINUTES, pi);
        } catch (Exception ignored) {}
    }

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        super.onCreate();
        running = true;
        lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        goForeground();
        OwnerPolicy.apply(this);
        LockOverlay.restore(this);
        watchNetwork();
        h.post(tick);
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        goForeground();
        if (!Prefs.enabled(this)) { stopSelf(); return START_NOT_STICKY; }
        listen();
        if (intent != null && "kick".equals(intent.getAction())) sync();
        return START_STICKY;
    }

    @Override public void onDestroy() {
        running = false;
        h.removeCallbacksAndMessages(null);
        try { lm.removeUpdates(listener); } catch (Exception ignored) {}
        if (netCb != null) try { ((ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE)).unregisterNetworkCallback(netCb); } catch (Exception ignored) {}
        super.onDestroy();
        // Killed but still meant to protect → come back.
        if (Prefs.enabled(this)) start(this);
    }

    @Override public void onTaskRemoved(Intent rootIntent) {
        if (Prefs.enabled(this)) start(this);
        super.onTaskRemoved(rootIntent);
    }

    // ---------- foreground notification ----------
    private void goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CH) == null) {
            NotificationChannel ch = new NotificationChannel(CH, "Protection", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shows that TrackLock Pro is protecting this device");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent pi = open == null ? null : PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Notification n = new NotificationCompat.Builder(this, CH)
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentTitle("Protected by TrackLock Pro")
            .setContentText(Prefs.lost(this) ? "Lost mode: reporting location every 30 seconds" : "This device can be located and locked by its owner")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(pi)
            .build();
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE_ID, n, hasLocation() ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(NOTE_ID, n);
        } catch (Exception e) {
            try { startForeground(NOTE_ID, n); } catch (Exception ignored) {}
        }
    }

    // ---------- location ----------
    private boolean hasLocation() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    private final LocationListener listener = new LocationListener() {
        @Override public void onLocationChanged(Location l) { onFix(l, "gps".equals(l.getProvider()) ? "gps" : "network", false); }
        @Override public void onStatusChanged(String p, int s, Bundle e) {}
        @Override public void onProviderEnabled(String p) {}
        @Override public void onProviderDisabled(String p) {}
    };

    @SuppressWarnings("MissingPermission")
    private void listen() {
        int iv = Prefs.intervalS(this);
        if (iv == listeningInterval || !hasLocation()) return;
        try { lm.removeUpdates(listener); } catch (Exception ignored) {}
        long ms = Math.max(10, iv) * 1000L;
        try { if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, ms, 0, listener, Looper.getMainLooper()); } catch (Exception ignored) {}
        try { if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, ms, 0, listener, Looper.getMainLooper()); } catch (Exception ignored) {}
        listeningInterval = iv;
    }

    // One point per interval: the first reading opens a short window (20 s); the most precise reading in it is stored.
    // The mobile-network guess usually arrives first (often 50 m–1 km off); GPS (± 5–20 m) a few seconds later.
    private Location candidate; private String candidateSource; private boolean windowOpen;
    private final Runnable flushRun = this::flushCandidate;

    private static boolean better(Location a, Location b) {
        if (b == null) return true;
        float aa = a.hasAccuracy() ? a.getAccuracy() : 9999, bb = b.hasAccuracy() ? b.getAccuracy() : 9999;
        return aa < bb;
    }

    private void onFix(Location l, String source, boolean force) {
        if (l == null || l.getTime() == lastPointTime) return;
        long now = System.currentTimeMillis();
        if (force) { store(l, source); return; }
        long gap = Prefs.intervalS(this) * 1000L - 5000;
        if (now - lastStoredAt < gap) return;
        if (l.hasAccuracy() && l.getAccuracy() > 2000) return;
        if (better(l, candidate)) { candidate = l; candidateSource = source; }
        if (l.hasAccuracy() && l.getAccuracy() <= 15) { flushCandidate(); return; } // precise enough already
        if (!windowOpen) { windowOpen = true; h.postDelayed(flushRun, 20000); }
    }

    private void flushCandidate() {
        windowOpen = false;
        h.removeCallbacks(flushRun);
        Location c = candidate; String src = candidateSource;
        candidate = null;
        if (c != null && System.currentTimeMillis() - lastStoredAt >= Prefs.intervalS(this) * 1000L - 5000) store(c, src);
    }

    private void store(Location l, String source) {
        lastStoredAt = System.currentTimeMillis();
        lastPointTime = l.getTime();
        Db.get(this).addPoint(l, battery()[0], source);
    }

    @SuppressWarnings("MissingPermission")
    private Location bestLastKnown() {
        if (!hasLocation()) return null;
        Location best = null;
        for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER}) {
            try {
                Location l = lm.getLastKnownLocation(p);
                if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
            } catch (Exception ignored) {}
        }
        return best;
    }

    /** Locate now: get one fresh fix (up to 45 s), store it, upload, and report it back. */
    @SuppressWarnings("MissingPermission")
    private void locateNow(String cmdId) {
        if (!hasLocation()) { ack(cmdId, "failed", obj("error", "Location permission is off")); return; }
        // Listen to GPS + network and keep the most precise reading: answer as soon as it's within 20 m,
        // else after 30 s with the best one seen (often the network guess indoors).
        final boolean[] done = {false};
        final Location[] best = {null};
        final Runnable finish = () -> {
            if (done[0] || best[0] == null) return;
            done[0] = true;
            Location l = best[0];
            onFix(l, "locate", true);
            JSONObject r = new JSONObject();
            try { r.put("lat", l.getLatitude()); r.put("lng", l.getLongitude()); r.put("acc", l.getAccuracy()); r.put("source", l.getProvider()); } catch (Exception ignored) {}
            ack(cmdId, "done", r);
            sync();
        };
        LocationListener once = new LocationListener() {
            @Override public void onLocationChanged(Location l) {
                if (done[0]) return;
                if (better(l, best[0])) best[0] = l;
                if (l.hasAccuracy() && l.getAccuracy() <= 20) { try { lm.removeUpdates(this); } catch (Exception ignored) {} finish.run(); }
            }
            @Override public void onStatusChanged(String p, int s, Bundle e) {}
            @Override public void onProviderEnabled(String p) {}
            @Override public void onProviderDisabled(String p) {}
        };
        h.postDelayed(() -> { if (!done[0] && best[0] != null) { try { lm.removeUpdates(once); } catch (Exception ignored) {} finish.run(); } }, 30000);
        try { lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 0, 0, once, Looper.getMainLooper()); } catch (Exception ignored) {}
        try { lm.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 0, 0, once, Looper.getMainLooper()); } catch (Exception ignored) {}
        h.postDelayed(() -> {
            if (done[0]) return;
            done[0] = true;
            try { lm.removeUpdates(once); } catch (Exception ignored) {}
            Location l = bestLastKnown();
            if (l != null) { onFix(l, "last_known", true); ack(cmdId, "done", obj("note", "No fresh fix; sent last known position")); }
            else ack(cmdId, "failed", obj("error", "No location available (GPS off or indoors)"));
            sync();
        }, 45000);
    }

    // ---------- loop + sync ----------
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            listen();
            // Indoors GPS may never fire: fall back to the newest known position so the trail has no holes.
            if (System.currentTimeMillis() - lastStoredAt > Prefs.intervalS(TrackerService.this) * 1000L + 30000) onFix(bestLastKnown(), "last_known", false);
            // Give the SIM ~90 s after start-up to register before comparing (avoids a false "SIM removed" at boot).
            if (SystemClock.elapsedRealtime() - startedAt > 90000) SimWatch.check(TrackerService.this);
            // Re-check the Device Owner protections every ~10 minutes (cheap; nothing happens if not Device Owner).
            if (++ticks % 10 == 0) OwnerPolicy.apply(TrackerService.this);
            AppUpdate.maybeCheck(TrackerService.this); // at most every 6 h
            sync();
            h.postDelayed(this, Prefs.lost(TrackerService.this) ? 20000 : 60000);
        }
    };

    private void watchNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            netCb = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network n) { h.postDelayed(TrackerService.this::sync, 3000); }
            };
            cm.registerDefaultNetworkCallback(netCb);
        } catch (Exception ignored) {}
    }

    private volatile boolean syncing;
    private int ticks;

    private void sync() {
        if (syncing) return;
        syncing = true;
        io.execute(() -> {
            PowerManager.WakeLock wl = null;
            try {
                wl = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tracklock:sync");
                wl.acquire(60000);
                flushAcks();
                uploadEvents();
                uploadPhotos();
                for (int round = 0; round < 10; round++) {
                    List<String> ids = new ArrayList<>();
                    JSONArray pts = Db.get(this).batch(300, ids);
                    JSONObject args = new JSONObject();
                    args.put("p_key", Prefs.key(this));
                    args.put("p_points", pts);
                    args.put("p_status", status());
                    int pendingLost = Prefs.p(this).getInt("pending_set_lost", -1);
                    JSONObject res = new JSONObject(Api.rpc(this, "tracklock_report", args));
                    if (pendingLost != -1 && Prefs.p(this).getInt("pending_set_lost", -1) == pendingLost) Prefs.p(this).edit().putInt("pending_set_lost", -1).apply();
                    Db.get(this).deletePoints(ids);
                    Prefs.p(this).edit().putLong("last_sync", System.currentTimeMillis()).putString("last_error", "").apply();
                    applySettings(res);
                    JSONArray cmds = res.optJSONArray("commands");
                    if (cmds != null) for (int i = 0; i < cmds.length(); i++) { JSONObject c = cmds.getJSONObject(i); h.post(() -> run(c)); }
                    if (ids.size() < 300) break;
                }
            } catch (Api.ApiError e) {
                Prefs.p(this).edit().putString("last_error", e.unknownDevice() ? "This device was removed from your dashboard. Set it up again." : e.getMessage()).apply();
            } catch (Exception e) {
                Prefs.p(this).edit().putString("last_error", "Offline — saved on the phone, will send later").apply();
            } finally {
                syncing = false;
                if (wl != null && wl.isHeld()) wl.release();
            }
        });
    }

    private void applySettings(JSONObject r) {
        boolean lost = r.optBoolean("lost_mode", false);
        int iv = r.optInt("interval_s", 300);
        boolean changed = lost != Prefs.lost(this) || iv != Prefs.intervalS(this);
        Prefs.p(this).edit().putBoolean("lost", lost).putInt("interval_s", iv).putBoolean("licensed", r.optBoolean("licensed", true))
            .putString("lock_msg", r.optString("lock_message", Prefs.lockMessage(this)))
            .putString("lock_phone", r.optString("contact_phone", Prefs.lockPhone(this))).apply();
        if (changed) h.post(() -> { listen(); goForeground(); OwnerPolicy.lost(this, lost); });
    }

    /** Runs one command from the dashboard (on the main thread). */
    private void run(JSONObject c) {
        String id = c.optString("id"), kind = c.optString("kind");
        JSONObject p = c.optJSONObject("payload");
        if (p == null) p = new JSONObject();
        switch (kind) {
            case "locate": locateNow(id); break;
            case "lock": {
                boolean overlay = LockOverlay.lock(this, p.optString("message", Prefs.lockMessage(this)), p.optString("phone", Prefs.lockPhone(this)));
                boolean screen = lockScreen();
                JSONObject r = new JSONObject();
                try { r.put("overlay", overlay); r.put("screen_locked", screen); } catch (Exception ignored) {}
                ack(id, overlay || screen ? "done" : "failed", r);
                break;
            }
            case "unlock": LockOverlay.unlock(this); AlarmPlayer.stop(this); ack(id, "done", null); break;
            case "alarm": AlarmPlayer.start(this, Math.max(10, Math.min(p.optInt("seconds", 120), 600)) * 1000L); ack(id, AlarmPlayer.playing() ? "done" : "failed", null); break;
            case "stop_alarm": AlarmPlayer.stop(this); ack(id, "done", null); break;
            case "lost_on": case "lost_off": ack(id, "done", null); break;
            case "photo": {
                boolean cam = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
                if (cam) CaptureActivity.take(this, "dashboard");
                ack(id, cam ? "done" : "failed", cam ? null : obj("error", "Camera permission is off"));
                break;
            }
            default: ack(id, "failed", obj("error", "Unknown command"));
        }
        sync();
    }

    private boolean lockScreen() { return lockScreenNow(this); }

    private void uploadEvents() throws Exception {
        List<String> ids = new ArrayList<>();
        JSONArray ev = Db.get(this).events(ids);
        if (ev.length() == 0) return;
        JSONObject args = new JSONObject();
        args.put("p_key", Prefs.key(this));
        args.put("p_events", ev);
        Api.rpc(this, "tracklock_events_upload", args);
        Db.get(this).deleteEvents(ids);
    }

    /** One photo per call (each ~50 KB), oldest first; the rest go on the next syncs. */
    private void uploadPhotos() throws Exception {
        for (int i = 0; i < 3; i++) {
            String[] p = Db.get(this).nextPhoto();
            if (p == null) return;
            java.io.File f = new java.io.File(p[3]);
            if (!f.exists() || f.length() > 400_000) { Db.get(this).deletePhoto(p[0]); f.delete(); continue; }
            byte[] b = new byte[(int) f.length()];
            try (java.io.FileInputStream in = new java.io.FileInputStream(f)) { int off = 0, n; while (off < b.length && (n = in.read(b, off, b.length - off)) > 0) off += n; }
            JSONObject args = new JSONObject();
            args.put("p_key", Prefs.key(this));
            args.put("p_id", p[0]);
            args.put("p_at", Api.iso(Long.parseLong(p[1])));
            args.put("p_reason", p[2]);
            args.put("p_lat", p[4] == null ? JSONObject.NULL : Double.parseDouble(p[4]));
            args.put("p_lng", p[5] == null ? JSONObject.NULL : Double.parseDouble(p[5]));
            args.put("p_jpeg_b64", android.util.Base64.encodeToString(b, android.util.Base64.NO_WRAP));
            try { Api.rpc(this, "tracklock_photo_upload", args); }
            catch (Api.ApiError e) { if (e.unknownDevice()) throw e; } // a bad photo is dropped, not retried forever
            Db.get(this).deletePhoto(p[0]);
            f.delete();
        }
    }

    private void ack(String id, String status, JSONObject result) {
        Db.get(this).addAck(id, status, result);
        io.execute(this::flushAcks);
    }

    private void flushAcks() {
        for (String[] a : Db.get(this).acks()) {
            try {
                JSONObject args = new JSONObject();
                args.put("p_key", Prefs.key(this));
                args.put("p_command", a[0]);
                args.put("p_status", a[1]);
                args.put("p_result", new JSONObject(a[2]));
                Api.rpc(this, "tracklock_ack", args);
                Db.get(this).deleteAck(a[0]);
            } catch (Api.ApiError e) {
                Db.get(this).deleteAck(a[0]);   // server refused (e.g. command deleted) — don't retry forever
            } catch (Exception e) {
                return;                         // offline — try again next sync
            }
        }
    }

    // ---------- status ----------
    private int[] battery() {
        Intent b = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (b == null) return new int[]{-1, 0};
        int level = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), scale = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        int plugged = b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
        return new int[]{level < 0 ? -1 : Math.round(level * 100f / scale), plugged != 0 ? 1 : 0};
    }

    private String network() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
            if (nc == null) return "none";
            if (nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return "wifi";
            if (nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return "mobile";
            return "other";
        } catch (Exception e) { return "unknown"; }
    }

    private JSONObject status() throws Exception {
        int[] b = battery();
        JSONObject s = new JSONObject();
        if (b[0] >= 0) s.put("battery", b[0]);
        s.put("charging", b[1] == 1);
        s.put("network", network());
        s.put("locked", Prefs.locked(this));
        s.put("alarm", AlarmPlayer.playing());
        s.put("version", AppUpdate.name(this));
        s.put("perms", TrackLockPlugin.perms(this));
        int pl = Prefs.p(this).getInt("pending_set_lost", -1);
        if (pl != -1) s.put("set_lost", pl == 1);
        return s;
    }

    private static JSONObject obj(String k, String v) {
        JSONObject o = new JSONObject();
        try { o.put(k, v); } catch (Exception ignored) {}
        return o;
    }
}
