package __PKG__;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Starts protection after a reboot, after an app update, and on the 15-minute watchdog. */
public class BootReceiver extends BroadcastReceiver {
    public static final String WATCHDOG = "__PKG__.WATCHDOG";

    @Override public void onReceive(Context c, Intent i) {
        if (!Prefs.enabled(c)) return;
        if (WATCHDOG.equals(i.getAction()) && TrackerService.isRunning()) return;
        TrackerService.start(c);
    }
}
