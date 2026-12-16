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
        // Counted now; Milestone 2 takes a front-camera photo here.
        Prefs.p(c).edit().putInt("screen_fails", Prefs.p(c).getInt("screen_fails", 0) + 1).apply();
    }

    @Override public void onPasswordSucceeded(Context c, Intent i, UserHandle user) {
        Prefs.p(c).edit().putInt("screen_fails", 0).apply();
    }
}
