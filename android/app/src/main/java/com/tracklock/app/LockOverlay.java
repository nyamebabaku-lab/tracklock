package com.tracklock.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * Full-screen "This device is locked" cover drawn over every app (needs "Display over other apps").
 * It stays until the owner sends Unlock from the dashboard or types the TrackLock PIN on the phone.
 */
public final class LockOverlay {
    private static View view;
    private static final Handler H = new Handler(Looper.getMainLooper());
    private LockOverlay() {}

    public static boolean canShow(Context c) { return OwnerPolicy.isOwner(c) || Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(c); }
    public static boolean showing() { return view != null; }

    /** Saves the lock so it comes back after a restart, then draws it. Returns false if the overlay permission is missing. */
    public static boolean lock(Context ctx, String message, String phone) {
        Context c = ctx.getApplicationContext();
        Prefs.p(c).edit().putBoolean("locked", true).putString("lock_msg", message).putString("lock_phone", phone).apply();
        H.post(() -> show(c));
        return canShow(c);
    }

    public static void unlock(Context ctx) {
        Context c = ctx.getApplicationContext();
        Prefs.p(c).edit().putBoolean("locked", false).putInt("wrong_pins", 0).apply();
        H.post(() -> hide(c));
    }

    /** Re-draws the cover if the phone is meant to be locked (after reboot / service restart). */
    public static void restore(Context c) { if (Prefs.locked(c)) H.post(() -> show(c.getApplicationContext())); }

    @SuppressLint("SetTextI18n")
    private static void show(Context c) {
        if (OwnerPolicy.isOwner(c)) { LockActivity.open(c); return; }   // pinned screen: no home, recents, status bar or power menu
        if (view != null || !canShow(c)) return;
        WindowManager wm = (WindowManager) c.getSystemService(Context.WINDOW_SERVICE);
        int type = Build.VERSION.SDK_INT >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT, type,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
            PixelFormat.OPAQUE);
        lp.gravity = Gravity.CENTER;
        lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;

        View root = buildView(c);
        try { wm.addView(root, lp); view = root; } catch (Exception e) { view = null; }
    }

    /** The lock screen itself: used as an overlay window, or as the pinned LockActivity on Device Owner phones. */
    @SuppressLint("SetTextI18n")
    static View buildView(Context c) {
        float dp = c.getResources().getDisplayMetrics().density;
        LinearLayout root = new LinearLayout(c) {
            @Override public boolean dispatchKeyEvent(KeyEvent e) {
                int k = e.getKeyCode();
                if (k == KeyEvent.KEYCODE_BACK || k == KeyEvent.KEYCODE_HOME || k == KeyEvent.KEYCODE_APP_SWITCH) return true;
                return super.dispatchKeyEvent(e);
            }
        };
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding((int) (28 * dp), (int) (40 * dp), (int) (28 * dp), (int) (40 * dp));
        root.setBackgroundColor(Color.parseColor("#0b1220"));

        TextView icon = text(c, "🔒", 64, Color.WHITE, false);
        TextView title = text(c, "This device is locked", 26, Color.WHITE, true);
        TextView by = text(c, "Protected by TrackLock Pro · its location is being tracked", 13, Color.parseColor("#fca5a5"), false);
        TextView msg = text(c, Prefs.lockMessage(c), 18, Color.parseColor("#e2e8f0"), false);
        String ph = Prefs.lockPhone(c);
        TextView phone = text(c, ph.isEmpty() ? "" : "Owner: " + ph, 22, Color.parseColor("#22d3ee"), true);
        phone.setTextIsSelectable(true);

        EditText pin = new EditText(c);
        pin.setHint("Owner PIN");
        pin.setHintTextColor(Color.parseColor("#64748b"));
        pin.setTextColor(Color.WHITE);
        pin.setTextSize(20);
        pin.setGravity(Gravity.CENTER);
        pin.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
        pin.setImeOptions(EditorInfo.IME_ACTION_DONE);
        GradientDrawable bg = new GradientDrawable(); bg.setColor(Color.parseColor("#1e293b")); bg.setCornerRadius(14 * dp);
        pin.setBackground(bg);
        pin.setPadding((int) (12 * dp), (int) (12 * dp), (int) (12 * dp), (int) (12 * dp));
        TextView err = text(c, "", 14, Color.parseColor("#f87171"), false);

        Button go = new Button(c);
        go.setText("Unlock");
        go.setAllCaps(false);
        go.setTextColor(Color.WHITE);
        GradientDrawable gb = new GradientDrawable(); gb.setColor(Color.parseColor("#0891b2")); gb.setCornerRadius(14 * dp);
        go.setBackground(gb);
        View.OnClickListener tryPin = v -> {
            String p = pin.getText().toString();
            if (Prefs.pinOk(c, p)) { AlarmPlayer.stop(c); unlock(c); TrackerService.kick(c); return; }
            int n = Prefs.p(c).getInt("wrong_pins", 0) + 1;
            Prefs.p(c).edit().putInt("wrong_pins", n).apply();
            pin.setText("");
            // Someone is guessing: photograph them (2nd wrong try, then every 3rd) and alert the owner.
            if (n == 2 || n % 3 == 0) {
                Db.get(c).addEvent("wrong_pin", SmsCommands.detail("via", "lock_screen", "tries", String.valueOf(n)), SmsCommands.lastKnown(c));
                CaptureActivity.take(c, "wrong_pin");
                TrackerService.kick(c);
            }
            err.setText(Prefs.hasPin(c) ? "Wrong PIN (" + n + ")" : "Only the owner can unlock this device.");
        };
        go.setOnClickListener(tryPin);
        pin.setOnEditorActionListener((v, a, e) -> { tryPin.onClick(v); return true; });

        root.addView(icon);
        root.addView(title, mt(12, dp));
        root.addView(by, mt(6, dp));
        root.addView(msg, mt(24, dp));
        if (!ph.isEmpty()) root.addView(phone, mt(16, dp));
        LinearLayout.LayoutParams wide = new LinearLayout.LayoutParams((int) (240 * dp), LinearLayout.LayoutParams.WRAP_CONTENT);
        wide.topMargin = (int) (36 * dp);
        root.addView(pin, wide);
        LinearLayout.LayoutParams wide2 = new LinearLayout.LayoutParams((int) (240 * dp), (int) (52 * dp));
        wide2.topMargin = (int) (12 * dp);
        root.addView(go, wide2);
        root.addView(err, mt(8, dp));

        return root;
    }

    private static void hide(Context c) {
        LockActivity.close();
        OwnerPolicy.statusBar(c, false);
        if (view == null) return;
        try { ((WindowManager) c.getSystemService(Context.WINDOW_SERVICE)).removeView(view); } catch (Exception ignored) {}
        view = null;
    }

    private static TextView text(Context c, String s, int sp, int color, boolean bold) {
        TextView t = new TextView(c);
        t.setText(s);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private static LinearLayout.LayoutParams mt(int top, float dp) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p.topMargin = (int) (top * dp);
        return p;
    }
}
