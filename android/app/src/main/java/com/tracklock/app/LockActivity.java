package com.tracklock.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;

/**
 * Device Owner lock screen: the TrackLock lock view, pinned with Android's lock-task mode. While it is up there is
 * no Home, no Recents, no status bar / quick settings and no power menu. It shows over the system lock screen and
 * comes back after a restart. Only Unlock from the dashboard, SMS "TL UNLOCK <PIN>" or the PIN typed here removes it.
 */
public class LockActivity extends Activity {
    private static LockActivity current;

    static void open(Context c) {
        try {
            c.startActivity(new Intent(c, LockActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT | Intent.FLAG_ACTIVITY_NO_ANIMATION));
        } catch (Exception ignored) {}
    }

    static void close() {
        LockActivity a = current;
        if (a != null) a.runOnUiThread(() -> {
            try { a.stopLockTask(); } catch (Exception ignored) {}
            a.finish();
        });
    }

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        current = this;
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true); }
        else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setContentView(LockOverlay.buildView(this));
    }

    @Override protected void onResume() {
        super.onResume();
        if (!Prefs.locked(this)) { finish(); return; }
        OwnerPolicy.statusBar(this, true);
        try { startLockTask(); } catch (Exception ignored) {}
    }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() { /* stays */ }

    @Override protected void onDestroy() {
        if (current == this) current = null;
        super.onDestroy();
        // Destroyed while still meant to be locked (e.g. system killed it) → put it back.
        if (Prefs.locked(this) && !isChangingConfigurations()) open(getApplicationContext());
    }
}
