package com.tracklock.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationEffect;
import android.os.Vibrator;

/** Loud siren on the alarm channel at full volume, so it sounds even when the phone is on silent. */
public final class AlarmPlayer {
    private static MediaPlayer mp;
    private static int savedVolume = -1;
    private static final Handler H = new Handler(Looper.getMainLooper());
    private static final Runnable AUTO_STOP = () -> stop(null);
    private AlarmPlayer() {}

    public static synchronized boolean playing() { return mp != null; }

    public static synchronized void start(Context ctx, long maxMs) {
        Context c = ctx.getApplicationContext();
        stop(c);
        try {
            AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
            savedVolume = am.getStreamVolume(AudioManager.STREAM_ALARM);
            am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0);
            Uri u = RingtoneManager.getActualDefaultRingtoneUri(c, RingtoneManager.TYPE_ALARM);
            if (u == null) u = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            mp = new MediaPlayer();
            mp.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            mp.setDataSource(c, u);
            mp.setLooping(true);
            mp.prepare();
            mp.start();
        } catch (Exception e) {
            mp = null;
        }
        Vibrator v = (Vibrator) c.getSystemService(Context.VIBRATOR_SERVICE);
        if (v != null) {
            long[] pattern = {0, 800, 400};
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createWaveform(pattern, 0)); else v.vibrate(pattern, 0);
        }
        H.removeCallbacks(AUTO_STOP);
        H.postDelayed(AUTO_STOP, maxMs);
        appContext = c;
    }

    private static Context appContext;

    public static synchronized void stop(Context ctx) {
        Context c = ctx != null ? ctx.getApplicationContext() : appContext;
        H.removeCallbacks(AUTO_STOP);
        if (mp != null) { try { mp.stop(); mp.release(); } catch (Exception ignored) {} mp = null; }
        if (c != null) {
            Vibrator v = (Vibrator) c.getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null) v.cancel();
            if (savedVolume >= 0) {
                try { ((AudioManager) c.getSystemService(Context.AUDIO_SERVICE)).setStreamVolume(AudioManager.STREAM_ALARM, savedVolume, 0); } catch (Exception ignored) {}
                savedVolume = -1;
            }
        }
    }
}
