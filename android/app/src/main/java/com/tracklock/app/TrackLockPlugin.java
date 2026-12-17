package com.tracklock.app;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationManager;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/** Bridge between the app screens (JavaScript) and the native protection. */
@CapacitorPlugin(name = "TrackLock")
public class TrackLockPlugin extends Plugin {

    /** Which protections are switched on (also sent to the dashboard). */
    public static JSONObject perms(Context c) {
        JSONObject o = new JSONObject();
        try {
            o.put("location", granted(c, Manifest.permission.ACCESS_FINE_LOCATION));
            o.put("background", Build.VERSION.SDK_INT < 29 || granted(c, Manifest.permission.ACCESS_BACKGROUND_LOCATION));
            o.put("notifications", Build.VERSION.SDK_INT < 33 || ((NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).areNotificationsEnabled());
            o.put("overlay", LockOverlay.canShow(c));
            o.put("admin", ((DevicePolicyManager) c.getSystemService(Context.DEVICE_POLICY_SERVICE)).isAdminActive(new ComponentName(c, AdminReceiver.class)));
            o.put("battery", Build.VERSION.SDK_INT < 23 || ((PowerManager) c.getSystemService(Context.POWER_SERVICE)).isIgnoringBatteryOptimizations(c.getPackageName()));
            LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
            o.put("gps_on", lm != null && (lm.isProviderEnabled(LocationManager.GPS_PROVIDER) || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)));
            o.put("pin", Prefs.hasPin(c));
            o.put("sms", granted(c, Manifest.permission.RECEIVE_SMS) && granted(c, Manifest.permission.SEND_SMS));
            o.put("phone", granted(c, Manifest.permission.READ_PHONE_STATE));
            o.put("camera", granted(c, Manifest.permission.CAMERA));
            o.put("trusted", Prefs.trusted(c).length > 0);
            o.put("owner", OwnerPolicy.isOwner(c));
        } catch (Exception ignored) {}
        return o;
    }

    private static boolean granted(Context c, String p) { return ContextCompat.checkSelfPermission(c, p) == PackageManager.PERMISSION_GRANTED; }

    @PluginMethod public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("uid", Prefs.deviceUid(getContext()));
        r.put("model", (Build.MANUFACTURER + " " + Build.MODEL).trim());
        r.put("android", Build.VERSION.RELEASE);
        r.put("version_code", AppUpdate.code(getContext()));
        r.put("version_name", AppUpdate.name(getContext()));
        r.put("owner", OwnerPolicy.isOwner(getContext()));
        call.resolve(r);
    }

    /** Downloads the update and opens the system installer (silent on Device Owner phones). */
    @PluginMethod public void installUpdate(PluginCall call) {
        String url = call.getString("url", "");
        if (!url.startsWith("https://github.com/nyamebabaku-lab/tracklock/releases/")) { call.reject("bad url"); return; }
        new Thread(() -> {
            try { AppUpdate.install(getContext(), url); call.resolve(); }
            catch (Exception e) { call.reject(e.getMessage() == null ? "Download failed" : e.getMessage()); }
        }).start();
    }

    /** Saves the server address + this device's secret key (from tracklock_enroll). */
    @PluginMethod public void configure(PluginCall call) {
        Prefs.p(getContext()).edit()
            .putString("url", call.getString("url", ""))
            .putString("anon", call.getString("anonKey", ""))
            .putString("device_key", call.getString("deviceKey", ""))
            .putString("device_id", call.getString("deviceId", ""))
            .putString("device_name", call.getString("deviceName", Prefs.deviceName(getContext())))
            .putString("lock_msg", call.getString("lockMessage", Prefs.lockMessage(getContext())))
            .putString("lock_phone", call.getString("contactPhone", Prefs.lockPhone(getContext())))
            .apply();
        call.resolve();
    }

    @PluginMethod public void setPin(PluginCall call) {
        String pin = call.getString("pin", "");
        String old = call.getString("oldPin", "");
        if (pin.length() < 4) { call.reject("PIN must be at least 4 digits"); return; }
        if (Prefs.hasPin(getContext()) && !Prefs.pinOk(getContext(), old)) { call.reject("Current PIN is wrong"); return; }
        Prefs.p(getContext()).edit().putString("pin_hash", Prefs.pinHash(getContext(), pin)).apply();
        call.resolve();
    }

    /** Up to 3 numbers that receive SIM-change alerts by SMS. */
    @PluginMethod public void setTrusted(PluginCall call) {
        com.getcapacitor.JSArray arr = call.getArray("numbers", new com.getcapacitor.JSArray());
        StringBuilder b = new StringBuilder();
        try {
            for (int i = 0; i < arr.length() && i < 3; i++) {
                String n = arr.getString(i).replaceAll("[^0-9+]", "");
                if (n.replace("+", "").length() >= 7) b.append(b.length() > 0 ? "," : "").append(n);
            }
        } catch (Exception ignored) {}
        Prefs.p(getContext()).edit().putString("trusted", b.toString()).apply();
        call.resolve();
    }

    @PluginMethod public void start(PluginCall call) {
        if (Prefs.key(getContext()).isEmpty()) { call.reject("Set up this device first"); return; }
        Prefs.p(getContext()).edit().putBoolean("enabled", true).apply();
        TrackerService.start(getContext());
        call.resolve();
    }

    /** Turning protection off needs the owner PIN, so a thief can't just switch it off in the app. */
    @PluginMethod public void stop(PluginCall call) {
        if (Prefs.hasPin(getContext()) && !Prefs.pinOk(getContext(), call.getString("pin", ""))) { call.reject("Wrong PIN"); return; }
        Prefs.p(getContext()).edit().putBoolean("enabled", false).apply();
        getContext().stopService(new Intent(getContext(), TrackerService.class));
        call.resolve();
    }

    /** Removes this device's key (after "Remove device"). Needs the PIN like stop(). */
    @PluginMethod public void reset(PluginCall call) {
        if (Prefs.hasPin(getContext()) && !Prefs.pinOk(getContext(), call.getString("pin", ""))) { call.reject("Wrong PIN"); return; }
        getContext().stopService(new Intent(getContext(), TrackerService.class));
        OwnerPolicy.release(getContext());
        Prefs.p(getContext()).edit().clear().apply();
        call.resolve();
    }

    /** Gives up Device Owner and removes all its blocks (needs the PIN). After this the app can be uninstalled. */
    @PluginMethod public void releaseOwner(PluginCall call) {
        if (!Prefs.pinOk(getContext(), call.getString("pin", ""))) { call.reject("Wrong PIN"); return; }
        OwnerPolicy.release(getContext());
        call.resolve();
    }

    @PluginMethod public void status(PluginCall call) {
        Context c = getContext();
        JSObject r = new JSObject();
        r.put("configured", !Prefs.key(c).isEmpty());
        r.put("deviceId", Prefs.p(c).getString("device_id", ""));
        r.put("enabled", Prefs.enabled(c));
        r.put("running", TrackerService.isRunning());
        r.put("lastSync", Prefs.p(c).getLong("last_sync", 0));
        r.put("lastError", Prefs.p(c).getString("last_error", ""));
        r.put("queued", Db.get(c).pointCount());
        r.put("lost", Prefs.lost(c));
        r.put("locked", Prefs.locked(c));
        r.put("version", AppUpdate.name(getContext()));
        r.put("photosQueued", Db.get(c).photoCount());
        com.getcapacitor.JSArray t = new com.getcapacitor.JSArray();
        for (String n : Prefs.trusted(c)) t.put(n);
        r.put("trusted", t);
        try { r.put("perms", JSObject.fromJSONObject(perms(c))); } catch (Exception e) { r.put("perms", new JSObject()); }
        call.resolve(r);
    }

    /** Opens the Android screen for one protection: location, background, notifications, overlay, admin, battery, gps. */
    @PluginMethod public void openPermission(PluginCall call) {
        Activity a = getActivity();
        String which = call.getString("which", "");
        try {
            switch (which) {
                case "location":
                    ActivityCompat.requestPermissions(a, new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, 41);
                    break;
                case "background":
                    if (Build.VERSION.SDK_INT >= 29) ActivityCompat.requestPermissions(a, new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, 42);
                    break;
                case "sms":
                    ActivityCompat.requestPermissions(a, new String[]{Manifest.permission.RECEIVE_SMS, Manifest.permission.SEND_SMS}, 44);
                    break;
                case "phone":
                    ActivityCompat.requestPermissions(a, Build.VERSION.SDK_INT >= 26
                        ? new String[]{Manifest.permission.READ_PHONE_STATE, Manifest.permission.READ_PHONE_NUMBERS}
                        : new String[]{Manifest.permission.READ_PHONE_STATE}, 45);
                    break;
                case "camera":
                    ActivityCompat.requestPermissions(a, new String[]{Manifest.permission.CAMERA}, 46);
                    break;
                case "notifications":
                    if (Build.VERSION.SDK_INT >= 33) ActivityCompat.requestPermissions(a, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 43);
                    break;
                case "overlay":
                    a.startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + a.getPackageName())));
                    break;
                case "admin": {
                    Intent i = new Intent(DevicePolicyManager.ACTION_ADD_DEVICE_ADMIN);
                    i.putExtra(DevicePolicyManager.EXTRA_DEVICE_ADMIN, new ComponentName(a, AdminReceiver.class));
                    i.putExtra(DevicePolicyManager.EXTRA_ADD_EXPLANATION, "Lets TrackLock Pro lock this screen when you report the device lost, and makes the app harder to remove.");
                    a.startActivity(i);
                    break;
                }
                case "battery":
                    a.startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + a.getPackageName())));
                    break;
                case "gps":
                    a.startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
                    break;
                default:
                    a.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + a.getPackageName())));
            }
            call.resolve();
        } catch (Exception e) {
            try { a.startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + a.getPackageName()))); } catch (Exception ignored) {}
            call.resolve();
        }
    }

    /** Try the alarm (5 s) or the lock screen on this phone. */
    @PluginMethod public void test(PluginCall call) {
        String what = call.getString("what", "");
        if ("alarm".equals(what)) AlarmPlayer.start(getContext(), 5000);
        else if ("photo".equals(what)) {
            if (!granted(getContext(), Manifest.permission.CAMERA)) { call.reject("Allow the camera first"); return; }
            CaptureActivity.take(getContext(), "test");
        } else if ("sms".equals(what)) {
            String[] t = Prefs.trusted(getContext());
            if (t.length == 0) { call.reject("Add a trusted number first"); return; }
            if (!granted(getContext(), Manifest.permission.SEND_SMS)) { call.reject("Allow SMS first"); return; }
            for (String n : t) SmsCommands.reply(getContext(), n, -1, "TrackLock test from " + Prefs.deviceName(getContext()) + ": SIM-change alerts will come to this number. To find the phone, text it: TL WHERE <PIN>");
        }
        else if ("lock".equals(what)) {
            if (!LockOverlay.canShow(getContext())) { call.reject("Allow 'Display over other apps' first"); return; }
            if (!Prefs.hasPin(getContext())) { call.reject("Set your TrackLock PIN first so you can unlock the test"); return; }
            new Handler(Looper.getMainLooper()).postDelayed(() -> LockOverlay.lock(getContext(), Prefs.lockMessage(getContext()) + "\n\n(Test: type your TrackLock PIN to unlock)", Prefs.lockPhone(getContext())), 300);
        }
        call.resolve();
    }

    @PluginMethod public void syncNow(PluginCall call) {
        TrackerService.kick(getContext());
        call.resolve();
    }
}
