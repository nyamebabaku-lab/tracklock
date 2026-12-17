// Builds the Android app: node scripts/android.mjs [--apk]
// web build (no service worker) → Android project (created once) → native protection code + manifest → cap sync → (--apk) APK.
import { execSync } from 'child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'fs';
import { homedir } from 'os';

const PKG = 'com.tracklock.app';
const apk = process.argv.includes('--apk');
const env = { ...process.env, JAVA_HOME: process.env.JAVA_HOME || `${homedir()}/jdk21`, ANDROID_HOME: process.env.ANDROID_HOME || `${homedir()}/android-sdk` };
env.PATH = `${env.JAVA_HOME}/bin:${env.PATH}`;
const run = (cmd, extra = {}, cwd) => execSync(cmd, { stdio: 'inherit', cwd, env: { ...env, ...extra } });
const patch = (file, fn) => { const a = readFileSync(file, 'utf8'); const b = fn(a); if (a !== b) writeFileSync(file, b); };

run('npx vite build', { VITE_NATIVE: '1', OUT_DIR: 'build/app' });
if (!existsSync('android')) run('npx cap add android');

const javaDir = `android/app/src/main/java/${PKG.replace(/\./g, '/')}`;
for (const f of ['Prefs', 'Db', 'Api', 'AlarmPlayer', 'LockOverlay', 'TrackerService', 'BootReceiver', 'AdminReceiver', 'TrackLockPlugin', 'SmsCommands', 'SimWatch', 'CaptureActivity', 'OwnerPolicy', 'LockActivity', 'ProvisioningActivity']) {
  writeFileSync(`${javaDir}/${f}.java`, readFileSync(`native/android/${f}.java`, 'utf8').replaceAll('__PKG__', PKG));
}
writeFileSync(`${javaDir}/MainActivity.java`, `package ${PKG};

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TrackLockPlugin.class);
        super.onCreate(savedInstanceState);
        TrackerService.start(this);
    }
}
`);
mkdirSync('android/app/src/main/res/xml', { recursive: true });
copyFileSync('native/android/device_admin.xml', 'android/app/src/main/res/xml/device_admin.xml');

const PERMS = ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'ACCESS_BACKGROUND_LOCATION', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_LOCATION',
  'FOREGROUND_SERVICE_DATA_SYNC', 'POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED', 'WAKE_LOCK', 'SYSTEM_ALERT_WINDOW', 'VIBRATE',
  'MODIFY_AUDIO_SETTINGS', 'REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', 'ACCESS_NETWORK_STATE',
  'RECEIVE_SMS', 'SEND_SMS', 'READ_PHONE_STATE', 'READ_PHONE_NUMBERS', 'CAMERA', 'REQUEST_INSTALL_PACKAGES'];
patch('android/app/src/main/AndroidManifest.xml', (s) => {
  for (const p of PERMS) if (!s.includes(`android.permission.${p}"`)) s = s.replace('<uses-permission android:name="android.permission.INTERNET" />', `<uses-permission android:name="android.permission.INTERNET" />\n    <uses-permission android:name="android.permission.${p}" />`);
  if (!s.includes('.TrackerService')) s = s.replace('    </application>', `        <service android:name=".TrackerService" android:exported="false" android:foregroundServiceType="location|dataSync" />
        <receiver android:name=".BootReceiver" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.QUICKBOOT_POWERON" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>
        <receiver android:name=".AdminReceiver" android:exported="true" android:permission="android.permission.BIND_DEVICE_ADMIN">
            <meta-data android:name="android.app.device_admin" android:resource="@xml/device_admin" />
            <intent-filter>
                <action android:name="android.app.action.DEVICE_ADMIN_ENABLED" />
            </intent-filter>
        </receiver>
    </application>`);
  // M2: SMS commands, thief photo (invisible capture screen), optional hardware.
  if (!s.includes('.SmsCommands')) s = s.replace('    </application>', `        <receiver android:name=".SmsCommands" android:exported="true" android:permission="android.permission.BROADCAST_SMS">
            <intent-filter android:priority="999">
                <action android:name="android.provider.Telephony.SMS_RECEIVED" />
            </intent-filter>
        </receiver>
        <activity android:name=".CaptureActivity" android:exported="false" android:theme="@android:style/Theme.Translucent.NoTitleBar.Fullscreen"
            android:excludeFromRecents="true" android:noHistory="true" android:taskAffinity="" android:launchMode="singleInstance" android:showWhenLocked="true" />
    </application>`);
  // M3: Device Owner (pinned lock screen + QR setup screens for Android 10+).
  if (!s.includes('.LockActivity')) s = s.replace('    </application>', `        <activity android:name=".LockActivity" android:exported="false" android:theme="@android:style/Theme.Black.NoTitleBar.Fullscreen"
            android:excludeFromRecents="true" android:launchMode="singleInstance" android:lockTaskMode="if_whitelisted" android:showWhenLocked="true" android:turnScreenOn="true" />
        <activity android:name=".ProvisioningActivity" android:exported="true" android:permission="android.permission.BIND_DEVICE_ADMIN" android:theme="@android:style/Theme.Translucent.NoTitleBar">
            <intent-filter>
                <action android:name="android.app.action.GET_PROVISIONING_MODE" />
                <category android:name="android.intent.category.DEFAULT" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.app.action.ADMIN_POLICY_COMPLIANCE" />
                <category android:name="android.intent.category.DEFAULT" />
            </intent-filter>
        </activity>
    </application>`);
  // In-app updates: installer result receiver.
  if (!s.includes('.AppUpdate')) s = s.replace('    </application>', `        <receiver android:name=".AppUpdate" android:exported="false" />
    </application>`);
  if (!s.includes('PROFILE_PROVISIONING_COMPLETE')) s = s.replace('<action android:name="android.app.action.DEVICE_ADMIN_ENABLED" />', '<action android:name="android.app.action.DEVICE_ADMIN_ENABLED" />\n                <action android:name="android.app.action.PROFILE_PROVISIONING_COMPLETE" />');
  if (!s.includes('android.hardware.camera.front')) s = s.replace('<uses-permission android:name="android.permission.INTERNET" />', '<uses-permission android:name="android.permission.INTERNET" />\n    <uses-feature android:name="android.hardware.camera.front" android:required="false" />\n    <uses-feature android:name="android.hardware.telephony" android:required="false" />');
  return s;
});

patch('android/app/build.gradle', (s) => {
  s = s.replace(/versionCode \d+\n\s*versionName "[^"]*"/, 'versionCode((System.getenv("VERSION_CODE") ?: "1").toInteger())\n        versionName "1.0." + (System.getenv("VERSION_CODE") ?: "1")');
  if (!s.includes('signingConfigs')) {
    s = s.replace('    buildTypes {\n        release {\n            minifyEnabled false', `    signingConfigs {
        release {
            def ks = System.getenv("ANDROID_KEYSTORE_PATH")
            if (ks) {
                storeFile file(ks)
                storeType "pkcs12"
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
            }
        }
    }
    buildTypes {
        release {
            if (System.getenv("ANDROID_KEYSTORE_PATH")) signingConfig signingConfigs.release
            minifyEnabled false`);
  }
  return s;
});

run('npx cap sync android');
if (apk) {
  run(`./gradlew --no-daemon ${process.env.ANDROID_KEYSTORE_PATH ? 'assembleRelease' : 'assembleDebug'}`, {}, 'android');
  console.log('APK:', process.env.ANDROID_KEYSTORE_PATH ? 'android/app/build/outputs/apk/release/app-release.apk' : 'android/app/build/outputs/apk/debug/app-debug.apk');
}
