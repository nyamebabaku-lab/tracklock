package com.tracklock.app;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageFormat;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;
import android.view.Surface;
import android.view.WindowManager;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.UUID;

/**
 * Takes one front-camera photo of whoever is holding the phone, then closes (about 1–2 seconds).
 * It is an invisible screen because Android only allows the camera for apps that are on screen;
 * it also works over the lock screen. The photo waits in the upload queue until there's internet.
 */
public class CaptureActivity extends Activity {
    private static long lastShot;

    /** Triggers: wrong screen password / TrackLock PIN, SIM change, dashboard "Take photo", SMS "TL PHOTO". */
    public static void take(Context c, String reason) {
        if (ContextCompat.checkSelfPermission(c, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return;
        long now = System.currentTimeMillis();
        if (now - lastShot < 8000) return;   // several triggers at once → one photo
        lastShot = now;
        try {
            c.startActivity(new Intent(c, CaptureActivity.class).putExtra("reason", reason)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION | Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS | Intent.FLAG_ACTIVITY_NO_HISTORY));
        } catch (Exception ignored) {}
    }

    private HandlerThread thread;
    private Handler bg;
    private CameraDevice cam;
    private CameraCaptureSession session;
    private ImageReader reader;
    private SurfaceTexture dummy;
    private boolean finished;
    private int sensorRotation;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        overridePendingTransition(0, 0);
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); }
        else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED);
        thread = new HandlerThread("tl-capture");
        thread.start();
        bg = new Handler(thread.getLooper());
        bg.postDelayed(this::done, 12000); // never hang around
        open();
    }

    @SuppressWarnings("MissingPermission")
    private void open() {
        try {
            CameraManager cm = (CameraManager) getSystemService(CAMERA_SERVICE);
            String id = null;
            for (String c : cm.getCameraIdList()) {
                Integer f = cm.getCameraCharacteristics(c).get(CameraCharacteristics.LENS_FACING);
                if (f != null && f == CameraCharacteristics.LENS_FACING_FRONT) { id = c; break; }
            }
            if (id == null) { done(); return; }
            CameraCharacteristics ch = cm.getCameraCharacteristics(id);
            Integer so = ch.get(CameraCharacteristics.SENSOR_ORIENTATION);
            sensorRotation = so == null ? 270 : so;
            StreamConfigurationMap map = ch.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
            Size size = pick(map == null ? null : map.getOutputSizes(ImageFormat.JPEG));
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.JPEG, 2);
            reader.setOnImageAvailableListener(this::onImage, bg);
            dummy = new SurfaceTexture(1);
            dummy.setDefaultBufferSize(640, 480);
            cm.openCamera(id, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice d) { cam = d; startSession(); }
                @Override public void onDisconnected(CameraDevice d) { d.close(); done(); }
                @Override public void onError(CameraDevice d, int e) { d.close(); done(); }
            }, bg);
        } catch (Exception e) { done(); }
    }

    /** Smallest size that is still at least 640 px wide (keeps uploads small). */
    private static Size pick(Size[] sizes) {
        if (sizes == null || sizes.length == 0) return new Size(640, 480);
        Size best = null;
        for (Size s : sizes) if (s.getWidth() >= 640 && (best == null || s.getWidth() * s.getHeight() < best.getWidth() * best.getHeight())) best = s;
        return best != null ? best : sizes[0];
    }

    @SuppressWarnings("deprecation")
    private void startSession() {
        try {
            Surface preview = new Surface(dummy);
            cam.createCaptureSession(Arrays.asList(preview, reader.getSurface()), new CameraCaptureSession.StateCallback() {
                @Override public void onConfigured(CameraCaptureSession s) {
                    session = s;
                    try {
                        // Run the preview for a moment so exposure adjusts (otherwise the photo is often black).
                        CaptureRequest.Builder pb = cam.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                        pb.addTarget(preview);
                        pb.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
                        s.setRepeatingRequest(pb.build(), null, bg);
                        bg.postDelayed(() -> shoot(), 900);
                    } catch (Exception e) { done(); }
                }
                @Override public void onConfigureFailed(CameraCaptureSession s) { done(); }
            }, bg);
        } catch (Exception e) { done(); }
    }

    private void shoot() {
        try {
            CaptureRequest.Builder cb = cam.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
            cb.addTarget(reader.getSurface());
            cb.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
            cb.set(CaptureRequest.JPEG_QUALITY, (byte) 75);
            session.capture(cb.build(), null, bg);
        } catch (CameraAccessException | RuntimeException e) { done(); }
    }

    private void onImage(ImageReader r) {
        try (Image img = r.acquireLatestImage()) {
            if (img == null) return;
            ByteBuffer buf = img.getPlanes()[0].getBuffer();
            byte[] jpeg = new byte[buf.remaining()];
            buf.get(jpeg);
            save(jpeg);
        } catch (Exception ignored) {}
        done();
    }

    /** Upright, max 720 px, ~70% quality → usually 30–80 KB. */
    private void save(byte[] jpeg) throws Exception {
        Bitmap bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length);
        if (bmp == null) return;
        float scale = Math.min(1f, 720f / Math.max(bmp.getWidth(), bmp.getHeight()));
        Matrix m = new Matrix();
        m.postScale(scale, scale);
        m.postRotate(sensorRotation);
        m.postScale(-1, 1); // front camera: mirror like a selfie
        Bitmap out = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
        File dir = new File(getFilesDir(), "photos");
        if (!dir.exists() && !dir.mkdirs()) return;
        String id = UUID.randomUUID().toString();
        File f = new File(dir, id + ".jpg");
        try (FileOutputStream o = new FileOutputStream(f)) { out.compress(Bitmap.CompressFormat.JPEG, 70, o); }
        String reason = getIntent().getStringExtra("reason");
        Db.get(this).addPhoto(id, f.getAbsolutePath(), reason == null ? "" : reason, SmsCommands.lastKnown(this));
        TrackerService.kick(this);
    }

    private synchronized void done() {
        if (finished) return;
        finished = true;
        try { if (session != null) session.close(); } catch (Exception ignored) {}
        try { if (cam != null) cam.close(); } catch (Exception ignored) {}
        try { if (reader != null) reader.close(); } catch (Exception ignored) {}
        try { if (dummy != null) dummy.release(); } catch (Exception ignored) {}
        runOnUiThread(() -> { finish(); overridePendingTransition(0, 0); });
        if (thread != null) thread.quitSafely();
    }
}
