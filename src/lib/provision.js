// Device Owner setup ("maximum protection"): the QR code Android's first-start wizard reads (tap the welcome screen 6 times).
export const WINDOWS_URL = 'https://github.com/nyamebabaku-lab/tracklock/releases/download/windows/TrackLockPro-Windows.exe';
export const MAC_INSTALL = (key) => `curl -fsSL https://nyamebabaku-lab.github.io/tracklock/mac/install.sh | sudo bash -s -- ${key}`;
export const APK_URL = 'https://github.com/nyamebabaku-lab/tracklock/releases/latest/download/TrackLockPro.apk';
// SHA-256 of the TrackLock signing certificate (tracklock-signing/tracklock-upload.p12), base64url without padding.
export const SIGNATURE_CHECKSUM = '_FHPthXcP1VxyAousIHBIuzpHp2YNE_0PtNMYTua0UM';
export const ADMIN_COMPONENT = 'com.tracklock.app/com.tracklock.app.AdminReceiver';
export const ADB_COMMAND = 'adb shell dpm set-device-owner com.tracklock.app/.AdminReceiver';

/** JSON for the setup QR. Wi-Fi is optional (the wizard asks for it otherwise). */
export function provisioningPayload({ wifiSsid, wifiPassword } = {}) {
  const p = {
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME': ADMIN_COMPONENT,
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION': APK_URL,
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM': SIGNATURE_CHECKSUM,
    'android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED': true,
  };
  if (wifiSsid) {
    p['android.app.extra.PROVISIONING_WIFI_SSID'] = wifiSsid;
    if (wifiPassword) {
      p['android.app.extra.PROVISIONING_WIFI_PASSWORD'] = wifiPassword;
      p['android.app.extra.PROVISIONING_WIFI_SECURITY_TYPE'] = 'WPA';
    }
  }
  return JSON.stringify(p);
}
