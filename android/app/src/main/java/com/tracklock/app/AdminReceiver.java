package com.tracklock.app;

import android.app.admin.DeviceAdminReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.UserHandle;

/** Device admin: lets TrackLock lock the screen instantly, and makes it harder to uninstall. */
public class AdminReceiver extends DeviceAdminReceiver {
    @Override public CharSequence onDisableRequested(Context c, Intent i) {
        return "Turning this off removes theft protection: TrackLock Pro will no longer be able to lock this device.";
    }

    @Override public void onPasswordFailed(Context c, Intent i, UserHandle user) {
        int n = Prefs.p(c).getInt("screen_fails", 0) + 1;
        Prefs.p(c).edit().putInt("screen_fails", n).apply();
        // 2nd wrong screen password, then every 3rd: photo of whoever is trying + alert.
        if (Prefs.enabled(c) && (n == 2 || n % 3 == 0)) {
            Db.get(c).addEvent("wrong_screen_password", SmsCommands.detail("tries", String.valueOf(n)), SmsCommands.lastKnown(c));
            CaptureActivity.take(c, "wrong_password");
            TrackerService.kick(c);
        }
    }

    @Override public void onPasswordSucceeded(Context c, Intent i, UserHandle user) {
        Prefs.p(c).edit().putInt("screen_fails", 0).apply();
    }
}
