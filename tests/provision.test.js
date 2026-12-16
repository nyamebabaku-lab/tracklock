import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { provisioningPayload, SIGNATURE_CHECKSUM } from '../src/lib/provision.js';

test('checksum is the base64url SHA-256 of the signing certificate', () => {
  const hex = 'fc51cfb615dc3f5571c80a2eb081c122ece91e9d98344ff43ed34c613b9ad143'; // keytool SHA256 of tracklock-upload.p12
  assert.equal(Buffer.from(hex, 'hex').toString('base64url'), SIGNATURE_CHECKSUM);
  assert.equal(createHash('sha256').update('x').digest('base64url').length, 43);
});

test('payload has the Device Owner fields and optional Wi-Fi', () => {
  const p = JSON.parse(provisioningPayload());
  assert.equal(p['android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME'], 'com.tracklock.app/com.tracklock.app.AdminReceiver');
  assert.match(p['android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION'], /^https:\/\/github\.com\/.+TrackLockPro\.apk$/);
  assert.equal(p['android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED'], true);
  assert.equal(p['android.app.extra.PROVISIONING_WIFI_SSID'], undefined);
  const w = JSON.parse(provisioningPayload({ wifiSsid: 'Home', wifiPassword: 'pw' }));
  assert.equal(w['android.app.extra.PROVISIONING_WIFI_SSID'], 'Home');
  assert.equal(w['android.app.extra.PROVISIONING_WIFI_SECURITY_TYPE'], 'WPA');
});
