package com.tracklock.app;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.telephony.SmsManager;
import android.telephony.SmsMessage;
import android.telephony.SubscriptionManager;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Locale;

/**
 * Offline control by text message (works with no internet, only phone signal).
 *   TL WHERE 1234   → replies with a Google Maps link, accuracy and battery
 *   TL LOCK 1234 [message] / TL UNLOCK 1234 / TL ALARM 1234 / TL STOP 1234
 *   TL LOST 1234 / TL FOUND 1234 / TL PHOTO 1234 / TL HELP 1234
 * Any number may send them with the right TrackLock PIN. Five wrong PINs in an hour → ignored for an hour.
 */
public class SmsCommands extends BroadcastReceiver {
    private static final Handler H = new Handler(Looper.getMainLooper());

    @Override public void onReceive(Context ctx, Intent intent) {
        Context c = ctx.getApplicationContext();
        if (!Prefs.enabled(c)) return;
        Bundle ex = intent.getExtras();
        if (ex == null) return;
        Object[] pdus = (Object[]) ex.get("pdus");
        if (pdus == null) return;
        String format = ex.getString("format");
        StringBuilder body = new StringBuilder();
        String from = null;
        for (Object p : pdus) {
            SmsMessage m = Build.VERSION.SDK_INT >= 23 ? SmsMessage.createFromPdu((byte[]) p, format) : SmsMessage.createFromPdu((byte[]) p);
            if (m == null) continue;
            if (from == null) from = m.getOriginatingAddress();
            body.append(m.getMessageBody());
        }
        int subId = ex.getInt("subscription", ex.getInt("android.telephony.extra.SUBSCRIPTION_INDEX", -1));
        String text = body.toString().trim();
        if (from == null || !text.toUpperCase(Locale.ROOT).matches("^(TL|TRACKLOCK)\\s+.*")) return;
        PendingResult pr = goAsync();
        try { handle(c, from, text, subId, pr); } catch (Exception e) { pr.finish(); }
    }

    static void handle(Context c, String from, String text, int subId, PendingResult pr) {
        String[] w = text.trim().split("\\s+", 4);
        String cmd = w.length > 1 ? w[1].toUpperCase(Locale.ROOT) : "";
        String pin = w.length > 2 ? w[2] : "";
        String extra = w.length > 3 ? w[3] : "";

        long now = System.currentTimeMillis();
        long windowStart = Prefs.p(c).getLong("sms_fail_start", 0);
        int fails = now - windowStart < 3600_000 ? Prefs.p(c).getInt("sms_fails", 0) : 0;
        if (fails >= 5) { pr.finish(); return; }
        if (!Prefs.pinOk(c, pin)) {
            if (fails == 0) Prefs.p(c).edit().putLong("sms_fail_start", now).apply();
            Prefs.p(c).edit().putInt("sms_fails", fails + 1).apply();
            Db.get(c).addEvent("wrong_pin", detail("via", "sms", "from", from), null);
            TrackerService.kick(c);
            // Strangers get no reply (they learn nothing); your own trusted numbers are told the PIN was wrong.
            for (String t : Prefs.trusted(c)) if (Prefs.sameNumber(t, from)) { reply(c, from, subId, "TrackLock: wrong PIN."); break; }
            pr.finish();
            return;
        }
        Prefs.p(c).edit().putInt("sms_fails", 0).apply();
        Db.get(c).addEvent("sms_command", detail("command", cmd, "from", from), null);
        String name = Prefs.deviceName(c);

        // After the free trial (unpaid device), lock / alarm / photo stop; finding the phone always works.
        if (!Prefs.licensed(c) && (cmd.equals("LOCK") || cmd.equals("ALARM") || cmd.equals("RING") || cmd.equals("PHOTO"))) {
            reply(c, from, subId, "TrackLock: the free trial for " + name + " has ended. Lock, alarm and photo need a one-time payment in the TrackLock dashboard. TL WHERE still works.");
            return;
        }
        switch (cmd) {
            case "WHERE": case "LOCATE": case "FIND":
                locate(c, 25000, (l, fresh) -> {
                    reply(c, from, subId, l == null
                        ? "TrackLock: " + name + " has no location yet (GPS off or indoors). Battery " + battery(c) + "%."
                        : "TrackLock: " + name + (fresh ? " is here" : " was last here") + " (" + time(l.getTime()) + ", ±" + Math.round(l.getAccuracy()) + " m): https://maps.google.com/?q="
                            + String.format(Locale.US, "%.6f,%.6f", l.getLatitude(), l.getLongitude()) + " Battery " + battery(c) + "%.");
                    TrackerService.kick(c);
                    pr.finish();
                });
                return;
            case "LOCK": {
                String msg = extra.isEmpty() ? Prefs.lockMessage(c) : extra;
                boolean ok = LockOverlay.lock(c, msg, Prefs.lockPhone(c));
                TrackerService.lockScreenNow(c);
                reply(c, from, subId, ok ? "TrackLock: " + name + " is locked. Unlock: TL UNLOCK <PIN>" : "TrackLock: screen locked, but the full-screen message needs 'Display over other apps' switched on.");
                break;
            }
            case "UNLOCK": LockOverlay.unlock(c); AlarmPlayer.stop(c); reply(c, from, subId, "TrackLock: " + name + " unlocked."); break;
            case "ALARM": case "RING": AlarmPlayer.start(c, 120_000); reply(c, from, subId, "TrackLock: alarm ringing on " + name + " for 2 minutes. Stop: TL STOP <PIN>"); break;
            case "STOP": AlarmPlayer.stop(c); reply(c, from, subId, "TrackLock: alarm stopped."); break;
            case "LOST": setLost(c, true); reply(c, from, subId, "TrackLock: lost mode ON for " + name + ". It reports its location every 30 s whenever it has internet."); break;
            case "FOUND": setLost(c, false); reply(c, from, subId, "TrackLock: lost mode OFF for " + name + "."); break;
            case "PHOTO": CaptureActivity.take(c, "sms"); reply(c, from, subId, "TrackLock: taking a front-camera photo. It appears in your dashboard when " + name + " is online."); break;
            default:
                reply(c, from, subId, "TrackLock commands (add your PIN): TL WHERE, TL LOCK, TL UNLOCK, TL ALARM, TL STOP, TL LOST, TL FOUND, TL PHOTO. Example: TL WHERE 1234");
        }
        TrackerService.kick(c);
        pr.finish();
    }

    /** Lost mode decided on the phone: applied now, and told to the server on the next sync. */
    static void setLost(Context c, boolean on) {
        Prefs.p(c).edit().putBoolean("lost", on).putInt("interval_s", on ? 30 : 300).putInt("pending_set_lost", on ? 1 : 0).apply();
        OwnerPolicy.lost(c, on);
        TrackerService.kick(c);
    }

    interface Got { void got(Location l, boolean fresh); }

    /** One fresh fix within timeoutMs, else the newest known position (fresh=false), else null. */
    @SuppressWarnings("MissingPermission")
    static void locate(Context c, long timeoutMs, Got cb) {
        LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
        boolean perm = ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (lm == null || !perm) { cb.got(null, false); return; }
        final boolean[] done = {false};
        final LocationListener[] holder = new LocationListener[1];
        holder[0] = new LocationListener() {
            @Override public void onLocationChanged(Location l) {
                if (done[0]) return;
                if (l.hasAccuracy() && l.getAccuracy() > 500 && "network".equals(l.getProvider())) return; // wait for something better
                done[0] = true;
                try { lm.removeUpdates(this); } catch (Exception ignored) {}
                cb.got(l, true);
            }
            @Override public void onStatusChanged(String p, int s, Bundle e) {}
            @Override public void onProviderEnabled(String p) {}
            @Override public void onProviderDisabled(String p) {}
        };
        for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try { if (lm.isProviderEnabled(p)) lm.requestLocationUpdates(p, 0, 0, holder[0], Looper.getMainLooper()); } catch (Exception ignored) {}
        }
        H.postDelayed(() -> {
            if (done[0]) return;
            done[0] = true;
            try { lm.removeUpdates(holder[0]); } catch (Exception ignored) {}
            cb.got(lastKnown(c), false);
        }, timeoutMs);
    }

    @SuppressWarnings("MissingPermission")
    static Location lastKnown(Context c) {
        LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
        if (lm == null || ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return null;
        Location best = null;
        for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER}) {
            try { Location l = lm.getLastKnownLocation(p); if (l != null && (best == null || l.getTime() > best.getTime())) best = l; } catch (Exception ignored) {}
        }
        return best;
    }

    /** Sends a (multi-part if needed) SMS, from the SIM the command came in on when known. Returns false without permission. */
    @SuppressWarnings("deprecation")
    static boolean reply(Context c, String to, int subId, String text) {
        if (ContextCompat.checkSelfPermission(c, Manifest.permission.SEND_SMS) != PackageManager.PERMISSION_GRANTED) return false;
        try {
            SmsManager sm;
            if (subId >= 0 && Build.VERSION.SDK_INT >= 22) sm = SmsManager.getSmsManagerForSubscriptionId(subId);
            else if (Build.VERSION.SDK_INT >= 31) sm = c.getSystemService(SmsManager.class);
            else sm = SmsManager.getDefault();
            if (sm == null) sm = SmsManager.getDefault();
            ArrayList<String> parts = sm.divideMessage(text);
            if (parts.size() > 1) sm.sendMultipartTextMessage(to, null, parts, null, null);
            else sm.sendTextMessage(to, null, text, null, null);
            return true;
        } catch (Exception e) { return false; }
    }

    static int battery(Context c) {
        Intent b = c.registerReceiver(null, new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (b == null) return -1;
        int level = b.getIntExtra(android.os.BatteryManager.EXTRA_LEVEL, -1), scale = b.getIntExtra(android.os.BatteryManager.EXTRA_SCALE, 100);
        return level < 0 ? -1 : Math.round(level * 100f / scale);
    }

    static String time(long ms) { return new SimpleDateFormat("d MMM HH:mm", Locale.US).format(new Date(ms)); }

    static JSONObject detail(String... kv) {
        JSONObject o = new JSONObject();
        try { for (int i = 0; i + 1 < kv.length; i += 2) o.put(kv[i], kv[i + 1]); } catch (Exception ignored) {}
        return o;
    }

    @SuppressWarnings("unused")
    static int defaultSub() { return Build.VERSION.SDK_INT >= 24 ? SubscriptionManager.getDefaultSmsSubscriptionId() : -1; }
}
