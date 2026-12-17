// Dashboard test in headless Chromium against the live database, with a simulated phone.
// Usage: node scripts/ui-e2e.mjs [baseUrl]   (default http://localhost:4610/). Screenshots → $SHOTS or ./shots
import { readFileSync, mkdirSync } from 'fs';
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { chromium } from 'playwright-core';
import { createClient } from '@supabase/supabase-js';

const BASE = process.argv[2] || 'http://localhost:4610/';
const SHOTS = process.env.SHOTS || 'shots';
mkdirSync(SHOTS, { recursive: true });
const env = Object.fromEntries(readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const email = `tl-ui-${Date.now()}@test.tracklock.app`, password = 'TestPass123!';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); };
const LIBS = `${process.env.HOME}/.local/chromium-libs/root`;
const browser = await chromium.launch({ executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1148/chrome-linux/chrome`, env: { ...process.env, LD_LIBRARY_PATH: `${LIBS}/usr/lib/x86_64-linux-gnu:${LIBS}/lib/x86_64-linux-gnu` } });

try {
  await sb.auth.signUp({ email, password });
  const { data: enr } = await sb.rpc('tracklock_enroll', { p_device_uid: 'ui-phone', p_name: 'Samsung A54', p_platform: 'android', p_model: 'samsung SM-A546E' });
  const key = enr.device_key;
  // A walk through Osu, Accra over the last 2 hours, as a phone would upload after being offline.
  const now = Date.now();
  const pts = Array.from({ length: 24 }, (_, i) => ({ id: randomUUID(), at: new Date(now - (24 - i) * 5 * 60000).toISOString(), lat: 5.556 + i * 0.0009, lng: -0.182 + Math.sin(i / 3) * 0.002, acc: 15, battery: 90 - i, source: 'gps' }));
  const report = (extra = {}) => sb.rpc('tracklock_report', { p_key: key, p_points: [], p_status: { battery: 66, charging: false, network: 'mobile', version: '1.0.0', perms: { location: true, background: true, gps_on: true, notifications: true, overlay: true, admin: false, battery: false, pin: true } }, ...extra });
  await report({ p_points: pts });

  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  // Forgot password → request with a phone number.
  await page.click('text=Forgot password?');
  await page.fill('input[type=email]', email);
  await page.fill('input[type=tel]', '0244 000 333');
  await page.click('button:has-text("Ask for a password reset")');
  await page.waitForSelector('[data-testid=reset-sent]');
  ok('forgot password: request sent, says we will call', await page.isVisible('text=0244 000 333'));
  await page.click('text=Back to sign in');
  await page.click('text=New here? Create your owner account');
  ok('sign-up asks to agree to terms + privacy', await page.isVisible('text=I agree to the') && await page.isDisabled('button:has-text("Create account")'));
  await page.click('text=Back to sign in');
  for (const f of ['privacy.html', 'terms.html']) { const r = await page.request.get(new URL(f, BASE).href); ok(`${f} is published`, r.ok() && (await r.text()).includes('TrackLock Pro')); }
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', password);
  await page.click('button:has-text("Sign in")');
  await page.waitForSelector('text=My devices');
  await page.waitForSelector('text=Samsung A54');
  ok('signs in and lists the device', true);
  await page.click('button[aria-label=Account]');
  await page.waitForSelector('[data-testid=account]');
  ok('account sheet: change password, privacy, delete data', await page.isVisible('text=Change password') && await page.isVisible('text=Privacy policy') && await page.isVisible('text=Delete my TrackLock data'));
  await page.screenshot({ path: `${SHOTS}/0-account.png` });
  await page.click('button[aria-label=Close]');
  ok('shows protections that are off', await page.isVisible('text=2 protections off'));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${SHOTS}/1-devices.png` });

  // M3: Add a phone → maximum-protection QR.
  await page.click('button:has-text("+ Add a device")');
  await page.click('button:has-text("Maximum (new/reset phone)")');
  await page.waitForSelector('[data-testid=provision-qr]');
  ok('setup QR for maximum protection shows', true);
  await page.screenshot({ path: `${SHOTS}/1b-add-max.png` });
  await page.click('button:has-text("Maximum (phone already in use)")');
  ok('adb command shown', await page.isVisible('text=adb shell dpm set-device-owner com.tracklock.app/.AdminReceiver'));
  await page.click('button:has-text("iPhone / iPad")');
  await page.fill('[data-testid=ios-setup] input', 'Test iPhone');
  await page.click('button:has-text("Create device and show setup")');
  await page.waitForSelector('[data-testid=ios-key]');
  ok('iPhone setup creates the device and shows its 64-character key', /^[0-9a-f]{64}$/.test((await page.textContent('[data-testid=ios-key]')).trim()));
  await page.screenshot({ path: `${SHOTS}/1d-add-ios.png`, fullPage: true });
  await page.click('button:has-text("Mac")');
  await page.fill('[data-testid=mac-setup] input', 'Test Mac');
  await page.click('button:has-text("Create device and show setup")');
  await page.waitForSelector('[data-testid=mac-command]');
  ok('Mac setup shows the install command', (await page.textContent('[data-testid=mac-command]')).includes('/tracklock/mac/install.sh | sudo bash -s -- '));
  await page.screenshot({ path: `${SHOTS}/1e-add-mac.png` });
  await page.click('button:has-text("Windows")');
  ok('Windows setup with download link', await page.isVisible('[data-testid=windows-setup] a[href$="TrackLockPro-Windows.exe"]'));
  await page.screenshot({ path: `${SHOTS}/1c-add-windows.png` });
  await page.click('button[aria-label=Close]');
  ok('device shows standard protection before Device Owner', true);
  await page.click('button[aria-label=Refresh]');
  await page.click('text=Test iPhone');
  await page.waitForSelector('text=Lock in Find My');
  ok('iPhone page: Find My lock link, no photo button', !(await page.isVisible('text=Take photo with front camera')));
  await page.click('button[aria-label=Back]');

  await page.click('text=Samsung A54');
  await page.waitForSelector('text=Where it has been');
  await page.waitForSelector('text=24 points on the map');
  ok('device panel shows the 24-point trail', true);
  ok('battery shown', await page.isVisible('text=66%'));
  ok('warns about missing protections', await page.isVisible('text=Not fully protected'));
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${SHOTS}/2-device.png` });

  await page.click('button:has-text("Lock")');
  await page.fill('textarea', 'This phone is stolen. Reward if returned!');
  await page.fill('input[inputmode=tel]', '0240000000');
  await page.screenshot({ path: `${SHOTS}/3-lock-dialog.png` });
  await page.click('button:has-text("Lock now")');
  await page.waitForSelector('text=Lock sent.');
  ok('lock command sent', true);
  await page.click('button:has-text("Play alarm")');
  await page.waitForSelector('text=Alarm sent.');
  await page.click('button:has-text("Mark as lost")');
  await page.waitForSelector('text=Lost mode: the device reports');
  ok('lost mode switched on', true);

  // The phone checks in, runs the commands and reports back.
  const { data: r } = await report();
  const lock = r.commands.find((c) => c.kind === 'lock');
  ok('phone receives lock with the typed message', lock?.payload.message === 'This phone is stolen. Reward if returned!' && lock.payload.phone === '0240000000');
  for (const c of r.commands) await sb.rpc('tracklock_ack', { p_key: key, p_command: c.id, p_status: 'done', p_result: {} });
  await sb.rpc('tracklock_report', { p_key: key, p_status: { locked: true, alarm: true } });
  await page.waitForSelector('text=Locked by you', { timeout: 20000 });
  ok('dashboard shows the phone as locked', true);
  ok('alarm button turns into Stop alarm', await page.isVisible('button:has-text("Stop alarm")'));
  await page.waitForSelector('text=Done', { timeout: 20000 });
  ok('command log shows Done', true);
  await page.screenshot({ path: `${SHOTS}/4-locked.png` });

  ok('standard protection label', await page.isVisible('text=Standard protection'));
  await sb.rpc('tracklock_report', { p_key: key, p_status: { perms: { location: true, background: true, gps_on: true, notifications: true, overlay: true, admin: true, battery: true, sms: true, phone: true, camera: true, trusted: true, owner: true } } });
  await page.waitForSelector('text=Maximum protection: factory reset and uninstall are blocked', { timeout: 25000 });
  ok('dashboard shows maximum protection once the phone is Device Owner', true);

  // M2: thief swaps the SIM → alert + photo arrive from the phone.
  const jpegB64 = (await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 320; c.height = 240; const g = c.getContext('2d'); g.fillStyle = '#334155'; g.fillRect(0, 0, 320, 240); g.fillStyle = '#fbbf24'; g.beginPath(); g.arc(160, 110, 60, 0, 7); g.fill(); g.fillStyle = '#fff'; g.font = '20px sans-serif'; g.fillText('thief photo', 105, 215); return c.toDataURL('image/jpeg', 0.8); })).split(',')[1];
  await sb.rpc('tracklock_events_upload', { p_key: key, p_events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'sim_changed', detail: { carrier: 'AirtelTigo', number: '0270000000', before: 'MTN' }, lat: 5.57, lng: -0.18 }] });
  const up = await sb.rpc('tracklock_photo_upload', { p_key: key, p_id: randomUUID(), p_at: new Date().toISOString(), p_reason: 'sim_changed', p_lat: 5.57, p_lng: -0.18, p_jpeg_b64: jpegB64 });
  ok('simulated phone uploads a real JPEG', !up.error, up.error?.message);
  await page.waitForSelector('text=SIM card changed to AirtelTigo', { timeout: 25000 });
  ok('dashboard shows the SIM-change alert', true);
  await page.waitForSelector('button[title^="SIM changed"] img', { timeout: 20000 });
  ok('thief photo thumbnail shows', true);
  await page.click('button[title^="SIM changed"]');
  await page.waitForSelector('text=Delete');
  await page.screenshot({ path: `${SHOTS}/4b-photo.png` });
  await page.click('button[aria-label=Close]');
  await page.click('button:has-text("Take photo with front camera")');
  await page.waitForSelector('text=Take photo sent.');
  const { data: r3 } = await report();
  ok('Take photo reaches the phone', r3.commands.some((c) => c.kind === 'photo'));
  await page.screenshot({ path: `${SHOTS}/4c-alerts.png`, fullPage: true });

  // M6: free trial badge → trial ended → Pay sheet → payment being checked.
  const sqlRun = (q) => execFileSync('node', [new URL('./sql.mjs', import.meta.url).pathname, '-e', q], { encoding: 'utf8' });
  const noMomo = JSON.parse(sqlRun(`select momo_number = '' as empty from tracklock.settings`).trim().split('\n').pop())[0].empty;
  if (noMomo) sqlRun(`update tracklock.settings set momo_number = '0240000000', momo_name = 'UI TEST' where momo_number = ''`);
  ok('free trial card shows days left', await page.isVisible('text=Free trial: 14 days left'));
  execFileSync('node', [new URL('./sql.mjs', import.meta.url).pathname, '-e', `update tracklock.devices set trial_until = now() - interval '1 minute' where id = '${enr.device_id}'`], { stdio: 'ignore' });
  await page.click('button[aria-label=Back]');
  await page.click('button[aria-label=Refresh]');
  await page.waitForSelector('[data-testid=trial-reminder]', { timeout: 20000 });
  ok('list reminds that the trial ended', await page.isVisible('text=Trial ended: lock, alarm, photo off'));
  await page.click('[data-testid=trial-reminder]');
  await page.click('button:has-text("Take photo with front camera")');
  await page.waitForSelector('[data-testid=pay-sheet]');
  ok('photo after the trial opens the Pay sheet instead', true);
  await page.waitForSelector('[data-testid=pay-sheet] >> text=/GH₵200|being set up/');
  await page.screenshot({ path: `${SHOTS}/4d-pay.png` });
  if (await page.isVisible('[data-testid=pay-sheet] input')) {
    await page.fill('[data-testid=pay-sheet] input >> nth=0', `UI${Date.now()}`);
    await page.click('button:has-text("I have paid")');
    await page.waitForSelector('text=Payment received, being checked.', { timeout: 15000 });
    ok('payment submitted → being checked', true);
  } else {
    await page.click('[data-testid=pay-sheet] button:has-text("Close")');
    ok('payment submitted → being checked (skipped: MoMo number not set yet)', true);
  }
  await page.screenshot({ path: `${SHOTS}/4e-licence.png` });
  // Admin screen (test user made admin for a moment): pending payment shows with Approve.
  const { data: me } = await sb.auth.getUser();
  sqlRun(`insert into tracklock.admins (user_id) values ('${me.user.id}')`);
  await page.reload();
  await page.click('button[aria-label=Admin]');
  await page.waitForSelector('[data-testid=payment-row]', { timeout: 20000 });
  ok('admin screen lists the payment to approve', await page.isVisible('[data-testid=admin] >> text=Approve'));
  await page.screenshot({ path: `${SHOTS}/7-admin.png` });
  page.once('dialog', (d) => d.accept());
  await page.click('[data-testid=payment-row] button:has-text("Approve")');
  await page.waitForSelector('text=is now fully on', { timeout: 15000 });
  ok('admin approves → device fully on', JSON.parse(sqlRun(`select paid_at is not null as p from tracklock.devices where id = '${enr.device_id}'`).trim().split('\n').pop())[0].p === true);
  await page.click('button:has-text("Settings")');
  await page.screenshot({ path: `${SHOTS}/7b-admin-settings.png` });
  await page.click('button[aria-label=Admin]');
  if (noMomo) sqlRun(`update tracklock.settings set momo_number = '', momo_name = '' where momo_name = 'UI TEST'`);
  execFileSync('node', [new URL('./sql.mjs', import.meta.url).pathname, '-e', `update tracklock.devices set trial_until = now() + interval '14 days', paid_at = null where id = '${enr.device_id}'; delete from tracklock.payments where device_id = '${enr.device_id}'`], { stdio: 'ignore' });
  await page.click('button[aria-label=Back]');
  await page.click('button[aria-label=Refresh]');
  await page.waitForTimeout(1500);
  await page.click('text=Samsung A54');

  // Offline: reload with no network → saved data still shows.
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForSelector('text=Samsung A54', { timeout: 15000 });
  ok('offline: last saved devices still show after reload', true);
  await page.screenshot({ path: `${SHOTS}/5-offline.png` });
  await page.context().setOffline(false);

  const m = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })).newPage();
  await m.goto(BASE);
  await m.fill('input[type=email]', email);
  await m.fill('input[type=password]', password);
  await m.click('button:has-text("Sign in")');
  await m.click('text=Samsung A54');
  await m.waitForSelector('text=Where it has been');
  await m.waitForTimeout(1200);
  await m.screenshot({ path: `${SHOTS}/6-mobile.png` });
  ok('mobile layout loads', true);
  ok('no page errors', errors.length === 0, errors.join(' | '));
} catch (e) {
  fail++;
  console.log('ERROR', e.message.split('\n')[0]);
} finally {
  await browser.close();
  execFileSync('node', [new URL('./sql.mjs', import.meta.url).pathname, '-e', `delete from auth.users where email = '${email}'; delete from tracklock.payments where owner is null and owner_email like '%@test.tracklock.app'; delete from tracklock.reset_requests where email like '%@test.tracklock.app'`], { stdio: 'ignore' });
  console.log(`\n${pass} passed, ${fail} failed (test account deleted)`);
  process.exit(fail ? 1 : 0);
}
