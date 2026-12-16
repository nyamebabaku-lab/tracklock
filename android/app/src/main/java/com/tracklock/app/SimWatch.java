package com.tracklock.app;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.location.Location;
import android.os.Build;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import android.telephony.TelephonyManager;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Notices when the SIM card is swapped or removed (checked every minute and at every start-up, so a thief who
 * switches the phone off, changes the SIM and switches it on is caught at boot).
 * Android gives every SIM it has ever seen its own subscription id, so a new card = a new id, without needing the ICCID.
 * On a swap: alert by SMS from the NEW SIM to your trusted numbers (that also shows you the thief's number),
 * a front-camera photo, lost mode on, and an alert on the dashboard.
 */
public final class SimWatch {
    private SimWatch() {}

    static boolean canRead(Context c) { return ContextCompat.checkSelfPermission(c, Manifest.permission.READ_PHONE_STATE) == PackageManager.PERMISSION_GRANTED; }

    /** e.g. "3:62001:MTN" per active SIM, sorted; "" = no SIM; null = can't tell (no permission). */
    @SuppressWarnings("MissingPermission")
    static String fingerprint(Context c, List<SubscriptionInfo> out) {
        if (!canRead(c) || Build.VERSION.SDK_INT < 22) return null;
        try {
            SubscriptionManager sm = (SubscriptionManager) c.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE);
            List<SubscriptionInfo> list = sm.getActiveSubscriptionInfoList();
            List<String> parts = new ArrayList<>();
            if (list != null) for (SubscriptionInfo i : list) {
                parts.add(i.getSubscriptionId() + ":" + i.getMcc() + String.format("%02d", i.getMnc()) + ":" + i.getCarrierName());
                if (out != null) out.add(i);
            }
            Collections.sort(parts);
            return String.join("|", parts);
        } catch (Exception e) { return null; }
    }

    /** Compares with the saved SIMs; on a change records an alert and reacts. Call on start-up and every minute. */
    static void check(Context c) {
        List<SubscriptionInfo> subs = new ArrayList<>();
        String now = fingerprint(c, subs);
        if (now == null) return;
        String before = Prefs.p(c).getString("sim_fp", null);
        if (before == null) { Prefs.p(c).edit().putString("sim_fp", now).apply(); return; } // first run: remember, no alert
        if (before.equals(now)) return;

        // SIM taken out (and nothing new) → note it, but wait for a new card before raising the full alarm.
        Location l = SmsCommands.lastKnown(c);
        if (now.isEmpty()) {
            Prefs.p(c).edit().putString("sim_fp", now).putString("sim_fp_known", before.isEmpty() ? Prefs.p(c).getString("sim_fp_known", "") : before).apply();
            Db.get(c).addEvent("sim_removed", SmsCommands.detail("before", carriers(before)), l);
            CaptureActivity.take(c, "sim_removed");
            TrackerService.kick(c);
            return;
        }
        // Back to a SIM we already knew (e.g. took it out and put it back) → no alert.
        String known = Prefs.p(c).getString("sim_fp_known", "");
        Prefs.p(c).edit().putString("sim_fp", now).apply();
        if (before.isEmpty() && now.equals(known)) return;
        if (!before.isEmpty() && isSubsetOf(now, before)) return; // one SIM of two removed

        SubscriptionInfo fresh = subs.isEmpty() ? null : subs.get(0);
        for (SubscriptionInfo s : subs) if (!(before + "|" + known).contains(s.getSubscriptionId() + ":")) fresh = s;
        String carrier = fresh == null ? "" : String.valueOf(fresh.getCarrierName());
        String number = fresh == null ? "" : number(c, fresh);
        JSONObject d = SmsCommands.detail("carrier", carrier, "number", number, "before", carriers(before.isEmpty() ? known : before));
        Db.get(c).addEvent("sim_changed", d, l);

        SmsCommands.setLost(c, true);
        CaptureActivity.take(c, "sim_changed");
        String msg = "TrackLock ALERT: the SIM in " + Prefs.deviceName(c) + " was changed. New SIM: " + (carrier.isEmpty() ? "unknown network" : carrier)
            + (number.isEmpty() ? "" : " " + number) + ". This text came from the new SIM, so the sender's number is the new card."
            + (l == null ? "" : String.format(java.util.Locale.US, " Last location: https://maps.google.com/?q=%.6f,%.6f", l.getLatitude(), l.getLongitude()))
            + " Reply TL WHERE <PIN> for live location.";
        int subId = fresh == null ? -1 : fresh.getSubscriptionId();
        for (String t : Prefs.trusted(c)) SmsCommands.reply(c, t, subId, msg);
        TrackerService.kick(c);
    }

    private static boolean isSubsetOf(String now, String before) {
        for (String p : now.split("\\|")) if (!("|" + before + "|").contains("|" + p + "|")) return false;
        return true;
    }

    private static String carriers(String fp) {
        if (fp == null || fp.isEmpty()) return "";
        StringBuilder b = new StringBuilder();
        for (String p : fp.split("\\|")) { String[] x = p.split(":", 3); if (x.length == 3) b.append(b.length() > 0 ? ", " : "").append(x[2]); }
        return b.toString();
    }

    @SuppressWarnings({"MissingPermission", "deprecation"})
    private static String number(Context c, SubscriptionInfo s) {
        try {
            if (Build.VERSION.SDK_INT >= 33) return String.valueOf(((SubscriptionManager) c.getSystemService(Context.TELEPHONY_SUBSCRIPTION_SERVICE)).getPhoneNumber(s.getSubscriptionId()));
            String n = s.getNumber();
            if (n != null && !n.isEmpty()) return n;
            TelephonyManager tm = ((TelephonyManager) c.getSystemService(Context.TELEPHONY_SERVICE));
            if (Build.VERSION.SDK_INT >= 24) tm = tm.createForSubscriptionId(s.getSubscriptionId());
            String l1 = tm.getLine1Number();
            return l1 == null ? "" : l1;
        } catch (Exception e) { return ""; }
    }
}
