package com.tracklock.app;

import android.Manifest;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.os.Build;
import android.os.UserManager;

/**
 * Maximum protection, only when TrackLock is the phone's Device Owner (set up from a fresh phone by QR code, or with
 * `adb shell dpm set-device-owner com.tracklock.app/.AdminReceiver`).
 *
 * Always on:   no "Factory reset" in Settings, no safe mode, no uninstalling TrackLock, no new users, no USB debugging.
 * Lost mode:   also no airplane mode, no switching location off (and location is switched back on).
 * Recovery-mode resets can't be blocked by any app; Android's Factory Reset Protection then asks for the Google account
 * that was on the phone, so keep your Google account signed in.
 */
public final class OwnerPolicy {
    private OwnerPolicy() {}

    static DevicePolicyManager dpm(Context c) { return (DevicePolicyManager) c.getSystemService(Context.DEVICE_POLICY_SERVICE); }
    static ComponentName admin(Context c) { return new ComponentName(c, AdminReceiver.class); }

    public static boolean isOwner(Context c) {
        try { return dpm(c).isDeviceOwnerApp(c.getPackageName()); } catch (Exception e) { return false; }
    }

    private static final String[] BASE = {
        UserManager.DISALLOW_FACTORY_RESET, UserManager.DISALLOW_SAFE_BOOT, UserManager.DISALLOW_ADD_USER,
        UserManager.DISALLOW_DEBUGGING_FEATURES, UserManager.DISALLOW_REMOVE_USER,
    };

    /** Lost-mode extras (Android 9+). */
    private static String[] lostRestrictions() {
        return Build.VERSION.SDK_INT >= 28 ? new String[]{UserManager.DISALLOW_AIRPLANE_MODE, UserManager.DISALLOW_CONFIG_LOCATION} : new String[0];
    }

    /** Safe to call often (start-up, every few minutes); does nothing unless Device Owner. */
    public static void apply(Context c) {
        if (!isOwner(c)) return;
        DevicePolicyManager d = dpm(c);
        ComponentName a = admin(c);
        for (String r : BASE) try { d.addUserRestriction(a, r); } catch (Exception ignored) {}
        try { d.setUninstallBlocked(a, c.getPackageName(), true); } catch (Exception ignored) {}
        try { d.setLockTaskPackages(a, new String[]{c.getPackageName()}); } catch (Exception ignored) {}
        // The phone can't be switched off or unlocked from the power menu while our lock screen is pinned.
        if (Build.VERSION.SDK_INT >= 28) try { d.setLockTaskFeatures(a, DevicePolicyManager.LOCK_TASK_FEATURE_NONE); } catch (Exception ignored) {}
        grantOwnPermissions(c);
        lost(c, Prefs.lost(c));
        Prefs.p(c).edit().putBoolean("owner_applied", true).apply();
    }

    /** Lost mode: airplane mode and the location switch are blocked, location forced on. */
    public static void lost(Context c, boolean on) {
        if (!isOwner(c)) return;
        DevicePolicyManager d = dpm(c);
        ComponentName a = admin(c);
        for (String r : lostRestrictions()) try { if (on) d.addUserRestriction(a, r); else d.clearUserRestriction(a, r); } catch (Exception ignored) {}
        if (on && Build.VERSION.SDK_INT >= 30) try { d.setLocationEnabled(a, true); } catch (Exception ignored) {}
    }

    /** As Device Owner the app can switch on its own permissions, so a thief can't switch them off in Settings. */
    private static void grantOwnPermissions(Context c) {
        DevicePolicyManager d = dpm(c);
        ComponentName a = admin(c);
        String[] perms = {
            Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION,
            Build.VERSION.SDK_INT >= 29 ? Manifest.permission.ACCESS_BACKGROUND_LOCATION : null,
            Manifest.permission.CAMERA, Manifest.permission.RECEIVE_SMS, Manifest.permission.SEND_SMS,
            Manifest.permission.READ_PHONE_STATE, Build.VERSION.SDK_INT >= 26 ? Manifest.permission.READ_PHONE_NUMBERS : null,
            Build.VERSION.SDK_INT >= 33 ? Manifest.permission.POST_NOTIFICATIONS : null,
        };
        for (String p : perms) {
            if (p == null) continue;
            try { d.setPermissionGrantState(a, c.getPackageName(), p, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED); } catch (Exception ignored) {}
        }
    }

    /** Removes every restriction and gives up Device Owner (PIN-checked by the caller). The app can then be uninstalled. */
    @SuppressWarnings("deprecation")
    public static void release(Context c) {
        if (!isOwner(c)) return;
        DevicePolicyManager d = dpm(c);
        ComponentName a = admin(c);
        for (String r : BASE) try { d.clearUserRestriction(a, r); } catch (Exception ignored) {}
        for (String r : lostRestrictions()) try { d.clearUserRestriction(a, r); } catch (Exception ignored) {}
        try { d.setUninstallBlocked(a, c.getPackageName(), false); } catch (Exception ignored) {}
        try { d.setStatusBarDisabled(a, false); } catch (Exception ignored) {}
        try { d.setLockTaskPackages(a, new String[0]); } catch (Exception ignored) {}
        try { d.clearDeviceOwnerApp(c.getPackageName()); } catch (Exception ignored) {}
        Prefs.p(c).edit().putBoolean("owner_applied", false).apply();
    }

    /** While locked: no pulling down the status bar (quick settings → airplane mode). */
    public static void statusBar(Context c, boolean disabled) {
        if (!isOwner(c)) return;
        try { dpm(c).setStatusBarDisabled(admin(c), disabled); } catch (Exception ignored) {}
    }
}
