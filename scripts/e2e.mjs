// Live end-to-end test of the TrackLock database functions. Creates two throwaway owners, checks every rule, then deletes them.
// Usage: node scripts/e2e.mjs   (reads .env.local; cleanup uses the CLI token via scripts/sql.mjs)
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { randomUUID } from 'crypto';
import { createClient } from '@supabase/supabase-js';

const env = Object.fromEntries(readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const URL_ = env.VITE_SUPABASE_URL, KEY = env.VITE_SUPABASE_ANON_KEY;
const mk = () => createClient(URL_, KEY, { auth: { persistSession: false } });
const stamp = Date.now();
const emails = [`tl-e2e-a-${stamp}@test.tracklock.app`, `tl-e2e-b-${stamp}@test.tracklock.app`];
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  ' + extra}`); };
const rpc = async (c, fn, args) => { const { data, error } = await c.rpc(fn, args); return { data, error: error?.message }; };

try {
  const A = mk(), B = mk(), anon = mk();
  for (const [c, e] of [[A, emails[0]], [B, emails[1]]]) {
    const { error } = await c.auth.signUp({ email: e, password: 'TestPass123!' });
    if (error) throw error;
  }

  const enr = await rpc(A, 'tracklock_enroll', { p_device_uid: 'e2e-uid-1', p_name: 'Test Phone', p_platform: 'android', p_model: 'Pixel E2E' });
  ok('owner enrolls a device', enr.data?.device_key?.length === 64, enr.error);
  const key = enr.data.device_key, dev = enr.data.device_id;

  const again = await rpc(A, 'tracklock_enroll', { p_device_uid: 'e2e-uid-1', p_name: 'Test Phone', p_platform: 'android', p_model: 'Pixel E2E' });
  ok('re-enrolling the same device keeps one record, new key', again.data?.device_id === dev && again.data.device_key !== key);
  const key2 = again.data.device_key;
  ok('old key stops working after re-enroll', !!(await rpc(anon, 'tracklock_report', { p_key: key, p_points: [] })).error);

  // Exactly what the Android / Windows apps send (plain HTTP, not supabase-js): must reach public.tracklock_report.
  const raw = await fetch(`${URL_}/rest/v1/rpc/tracklock_report`, { method: 'POST', headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'Content-Profile': 'public' }, body: JSON.stringify({ p_key: key2, p_points: [], p_status: {} }) });
  ok('native apps\' plain HTTP request works (Content-Profile: public)', raw.ok, await raw.text());
  const javaSrc = (await import('fs')).readFileSync(new URL('../native/android/Api.java', import.meta.url), 'utf8');
  const csSrc = (await import('fs')).readFileSync(new URL('../windows/Api.cs', import.meta.url), 'utf8');
  ok('Android and Windows code send Content-Profile: public', javaSrc.includes('"Content-Profile", "public"') && csSrc.includes('"Content-Profile", "public"'));

  const t0 = Date.now();
  const pts = [0, 1, 2].map((i) => ({ id: randomUUID(), at: new Date(t0 - (3 - i) * 60000).toISOString(), lat: 5.6037 + i * 0.001, lng: -0.187 + i * 0.001, acc: 12, battery: 80 - i, source: 'gps' }));
  const rep = await rpc(anon, 'tracklock_report', { p_key: key2, p_points: pts, p_status: { battery: 78, charging: false, network: 'wifi', version: '1.0.1', perms: { location: true } } });
  ok('device reports points without signing in', !rep.error && rep.data?.interval_s === 300, rep.error);
  const dup = await rpc(anon, 'tracklock_report', { p_key: key2, p_points: pts.slice(1) });
  ok('re-sent points are not duplicated', !dup.error);

  const list = await rpc(A, 'tracklock_devices', {});
  const d = list.data?.[0];
  ok('dashboard sees latest position + battery', d && Math.abs(d.lat - 5.6057) < 1e-6 && d.battery === 78 && d.status?.location === true, JSON.stringify(d));

  const old = [{ id: randomUUID(), at: new Date(t0 - 3600000).toISOString(), lat: 1, lng: 1 }];
  await rpc(anon, 'tracklock_report', { p_key: key2, p_points: old });
  const d2 = (await rpc(A, 'tracklock_devices', {})).data[0];
  ok('late-arriving old point (from offline queue) does not move the "last position"', Math.abs(d2.lat - 5.6057) < 1e-6);

  const hist = await rpc(A, 'tracklock_history', { p_device: dev, p_from: new Date(t0 - 7200000).toISOString(), p_to: new Date().toISOString() });
  ok('history returns 4 points in time order', hist.data?.length === 4 && hist.data[0].lat === 1, JSON.stringify(hist.data?.length));

  const lockId = (await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'lock', p_payload: { message: 'Stolen! Call me' } })).data;
  await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'alarm' });
  await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'alarm' });
  await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'lost_on' });
  const r2 = await rpc(anon, 'tracklock_report', { p_key: key2 });
  const kinds = r2.data?.commands?.map((c) => c.kind);
  ok('device receives waiting commands (double alarm collapsed to one)', JSON.stringify(kinds) === '["lock","alarm","lost_on"]', JSON.stringify(kinds));
  ok('lock carries the message', r2.data.commands[0].payload.message === 'Stolen! Call me');
  ok('lost mode switches the device to fast reporting', r2.data.lost_mode === true && r2.data.interval_s === 30);
  ok('commands are delivered once', (await rpc(anon, 'tracklock_report', { p_key: key2 })).data.commands.length === 0);

  const bKey = (await rpc(B, 'tracklock_enroll', { p_device_uid: 'e2e-uid-b', p_name: 'B phone', p_platform: 'android' })).data.device_key;
  await rpc(anon, 'tracklock_ack', { p_key: bKey, p_command: lockId, p_status: 'failed' });
  ok('another device cannot ack this device\'s command', (await rpc(A, 'tracklock_commands', { p_device: dev })).data.find((c) => c.id === lockId)?.status === 'delivered');
  await rpc(anon, 'tracklock_ack', { p_key: key2, p_command: lockId, p_status: 'done', p_result: { locked: true } });
  const cmds = (await rpc(A, 'tracklock_commands', { p_device: dev })).data;
  ok('owner sees the lock command as done', cmds.find((c) => c.id === lockId)?.status === 'done');

  // Security
  ok('another owner cannot see the device', !(await rpc(B, 'tracklock_devices', {})).data?.some((x) => x.id === dev));
  ok('another owner cannot command it', !!(await rpc(B, 'tracklock_command', { p_device: dev, p_kind: 'unlock' })).error);
  ok('another owner cannot read history', !!(await rpc(B, 'tracklock_history', { p_device: dev, p_from: '2000-01-01' })).error);
  ok('not signed in: cannot list devices', !!(await rpc(anon, 'tracklock_devices', {})).error || (await rpc(anon, 'tracklock_devices', {})).data?.length === 0);
  ok('wrong device key rejected', !!(await rpc(anon, 'tracklock_report', { p_key: 'x'.repeat(64) })).error);
  const direct = await anon.schema('tracklock').from('devices').select('*');
  ok('tables are not reachable over the REST API', !!direct.error);

  // ---- M2: alerts, photos, lost mode from the phone ----
  await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'lost_off' });
  await rpc(anon, 'tracklock_report', { p_key: key2 });
  const ev = await rpc(anon, 'tracklock_events_upload', { p_key: key2, p_events: [{ id: randomUUID(), at: new Date().toISOString(), kind: 'sim_changed', detail: { carrier: 'MTN GH' }, lat: 5.6, lng: -0.18 }] });
  ok('phone uploads a SIM-change alert', !ev.error, ev.error);
  const dl = (await rpc(A, 'tracklock_devices', {})).data[0];
  ok('SIM change switches lost mode on + shows as last alert', dl.lost_mode === true && dl.last_alert?.kind === 'sim_changed', JSON.stringify(dl.last_alert));
  await rpc(anon, 'tracklock_report', { p_key: key2, p_status: { set_lost: false } });
  ok('phone can switch lost mode off (SMS "TL FOUND")', (await rpc(A, 'tracklock_devices', {})).data[0].lost_mode === false);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]).toString('base64');
  const pid = randomUUID();
  const up = await rpc(anon, 'tracklock_photo_upload', { p_key: key2, p_id: pid, p_at: new Date().toISOString(), p_reason: 'wrong_pin', p_lat: 5.6, p_lng: -0.18, p_jpeg_b64: jpeg });
  ok('phone uploads a photo', !up.error, up.error);
  ok('non-JPEG upload refused', !!(await rpc(anon, 'tracklock_photo_upload', { p_key: key2, p_id: randomUUID(), p_at: new Date().toISOString(), p_reason: 'x', p_lat: null, p_lng: null, p_jpeg_b64: Buffer.from('hello').toString('base64') })).error);
  const pl = (await rpc(A, 'tracklock_photos', { p_device: dev })).data;
  ok('owner lists photos', pl?.length === 1 && pl[0].reason === 'wrong_pin');
  ok('owner downloads the photo', (await rpc(A, 'tracklock_photo', { p_photo: pid })).data === jpeg);
  ok('another owner cannot download it', !!(await rpc(B, 'tracklock_photo', { p_photo: pid })).error);
  ok('another owner cannot list alerts', !!(await rpc(B, 'tracklock_events', { p_device: dev })).error);
  ok('owner sees alerts', (await rpc(A, 'tracklock_events', { p_device: dev })).data?.[0]?.kind === 'sim_changed');
  await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'photo' });
  ok('"Take photo" command reaches the phone', (await rpc(anon, 'tracklock_report', { p_key: key2 })).data.commands.some((c) => c.kind === 'photo'));
  await rpc(B, 'tracklock_photo_delete', { p_photo: pid });
  ok('another owner cannot delete it', (await rpc(A, 'tracklock_photos', { p_device: dev })).data.length === 1);
  await rpc(A, 'tracklock_photo_delete', { p_photo: pid });
  ok('owner deletes the photo', (await rpc(A, 'tracklock_photos', { p_device: dev })).data.length === 0);

  // ---- M5: iPhone / iPad via Apple Shortcuts (flat text check-in, only apikey + Content-Profile headers) ----
  const ios = (await rpc(A, 'tracklock_enroll', { p_device_uid: 'ios-e2e', p_name: 'My iPhone', p_platform: 'ios', p_model: 'iPhone' })).data;
  await rpc(A, 'tracklock_update_device', { p_device: ios.device_id, p_name: 'My iPhone', p_lock_message: 'Lost iPhone', p_contact_phone: '0241234567' });
  const ping = async (body) => { const r = await fetch(`${URL_}/rest/v1/rpc/tracklock_ping`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json', 'Content-Profile': 'public' }, body: JSON.stringify({ p_key: ios.device_key, ...body }) }); return { ok: r.ok, j: await r.json() }; };
  let p1 = await ping({ p_lat: '5,6037', p_lng: '-0.1870', p_battery: '0.54', p_charging: 'No', p_trigger: 'app opened' });
  ok('Shortcut check-in works with text values + decimal comma', p1.ok && p1.j.alarm === 'no' && p1.j.show === '', JSON.stringify(p1.j));
  let iosDev = (await rpc(A, 'tracklock_devices', {})).data.find((d) => d.id === ios.device_id);
  ok('iPhone location + battery (0–1 scaled to %) on the dashboard', Math.abs(iosDev.lat - 5.6037) < 1e-6 && iosDev.battery === 54, JSON.stringify(iosDev));
  const alarmCmd = (await rpc(A, 'tracklock_command', { p_device: ios.device_id, p_kind: 'alarm' })).data;
  const photoCmd = (await rpc(A, 'tracklock_command', { p_device: ios.device_id, p_kind: 'photo' })).data;
  p1 = await ping({ p_lat: 5.6, p_lng: -0.18 });
  ok('alarm → Shortcut told alarm=yes with the owner number to speak', p1.j.alarm === 'yes' && p1.j.say.includes('0 2 4 1'), JSON.stringify(p1.j));
  const cmdsIos = (await rpc(A, 'tracklock_commands', { p_device: ios.device_id })).data;
  ok('alarm marked done, photo marked failed with a reason', cmdsIos.find((c) => c.id === alarmCmd)?.status === 'done' && cmdsIos.find((c) => c.id === photoCmd)?.status === 'failed');
  ok('alarm is not repeated on the next check-in', (await ping({})).j.alarm === 'no');
  await rpc(A, 'tracklock_command', { p_device: ios.device_id, p_kind: 'lost_on' });
  p1 = await ping({});
  ok('lost mode → Shortcut shows the lost message + number', p1.j.lost === 'yes' && p1.j.show.includes('Lost iPhone') && p1.j.show.includes('0241234567'), JSON.stringify(p1.j));
  const locId = (await rpc(A, 'tracklock_command', { p_device: ios.device_id, p_kind: 'locate' })).data;
  await ping({});
  ok('Locate without a location → failed with a hint', (await rpc(A, 'tracklock_commands', { p_device: ios.device_id })).data.find((c) => c.id === locId)?.status === 'failed');
  const badKey = await fetch(`${URL_}/rest/v1/rpc/tracklock_ping`, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json', 'Content-Profile': 'public' }, body: JSON.stringify({ p_key: 'x'.repeat(64) }) });
  ok('wrong key refused', !badKey.ok);
  await rpc(A, 'tracklock_remove_device', { p_device: ios.device_id });

  // ---------- M6: trial, payments, admin ----------
  const sqlq = (q) => JSON.parse(execFileSync('node', [new URL('./sql.mjs', import.meta.url).pathname, '-e', q], { encoding: 'utf8' }).trim().split('\n').pop() || '[]');
  let mine = (await rpc(A, 'tracklock_devices', {})).data.find((d) => d.id === dev);
  ok('new device starts a 14-day free trial', mine.licensed === true && mine.paid === false && Math.round((Date.parse(mine.trial_until) - Date.parse(mine.created_at)) / 86400e3) === 14, JSON.stringify(mine));
  sqlq(`update tracklock.devices set trial_until = now() - interval '1 minute' where id = '${dev}'`);
  const blocked = await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'lock' });
  ok('after the trial: lock refused with a friendly reason', /TRIAL_ENDED/.test(blocked.error || ''), blocked.error);
  ok('after the trial: alarm + photo refused, locate + lost mode still work',
    !!(await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'alarm' })).error && !!(await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'photo' })).error
    && !(await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'locate' })).error && !(await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'unlock' })).error);
  const repT = await rpc(anon, 'tracklock_report', { p_key: key2, p_points: [{ id: crypto.randomUUID(), at: new Date().toISOString(), lat: 5.61, lng: -0.19, acc: 12 }] });
  ok('after the trial: tracking still accepted, phone told licensed=false', repT.data?.licensed === false && !repT.error, JSON.stringify(repT));
  const bill = (await rpc(A, 'tracklock_billing', {})).data;
  ok('billing shows price GH₵200, not admin', Number(bill.price_ghs) === 200 && bill.is_admin === false, JSON.stringify(bill));
  ok('short MoMo ID refused', !!(await rpc(A, 'tracklock_pay_momo', { p_device: dev, p_reference: '123', p_phone: '' })).error);
  const momoRef = `E2E${stamp}`;
  const pay = await rpc(A, 'tracklock_pay_momo', { p_device: dev, p_reference: momoRef, p_phone: '0240000001' });
  ok('owner submits MoMo transaction ID', !!pay.data && !pay.error, pay.error);
  ok('second submission while waiting is refused', !!(await rpc(A, 'tracklock_pay_momo', { p_device: dev, p_reference: momoRef + 'X', p_phone: '' })).error);
  mine = (await rpc(A, 'tracklock_devices', {})).data.find((d) => d.id === dev);
  ok('device shows payment being checked, still not licensed', mine.payment_pending === true && mine.licensed === false);
  ok('non-admin cannot see or approve payments', !!(await rpc(A, 'tracklock_admin_payments', { p_status: 'pending' })).error && !!(await rpc(B, 'tracklock_admin_decide', { p_payment: pay.data, p_approve: true, p_note: '' })).error);
  const { data: bUser } = await B.auth.getUser();
  sqlq(`insert into tracklock.admins (user_id) values ('${bUser.user.id}')`);
  const pend = (await rpc(B, 'tracklock_admin_payments', { p_status: 'pending' })).data || [];
  ok('admin sees the pending payment with email + MoMo ID', pend.some((p) => p.id === pay.data && p.reference === momoRef && p.email === emails[0]));
  ok('admin approves', !(await rpc(B, 'tracklock_admin_decide', { p_payment: pay.data, p_approve: true, p_note: '' })).error);
  mine = (await rpc(A, 'tracklock_devices', {})).data.find((d) => d.id === dev);
  ok('approved → device paid + licensed, lock works again', mine.paid && mine.licensed && !(await rpc(A, 'tracklock_command', { p_device: dev, p_kind: 'lock' })).error);
  ok('phone told licensed=true again', (await rpc(anon, 'tracklock_report', { p_key: key2 })).data.licensed === true);
  ok('same MoMo ID cannot be used twice', !!(await rpc(A, 'tracklock_pay_momo', { p_device: dev, p_reference: momoRef, p_phone: '' })).error);
  const ovA = (await rpc(B, 'tracklock_admin_overview', {})).data;
  ok('admin overview counts the revenue', Number(ovA?.revenue_ghs) >= 200 && ovA.settings?.price_ghs != null, JSON.stringify(ovA));
  ok('admin revokes, extends trial and grants', !(await rpc(B, 'tracklock_admin_licence', { p_device: dev, p_action: 'revoke', p_days: 0, p_note: 'e2e' })).error
    && (await rpc(A, 'tracklock_devices', {})).data.find((d) => d.id === dev).licensed === false
    && !(await rpc(B, 'tracklock_admin_licence', { p_device: dev, p_action: 'extend', p_days: 3, p_note: '' })).error
    && (await rpc(A, 'tracklock_devices', {})).data.find((d) => d.id === dev).licensed === true
    && !(await rpc(B, 'tracklock_admin_licence', { p_device: dev, p_action: 'grant', p_days: 0, p_note: 'cash' })).error
    && (await rpc(A, 'tracklock_devices', {})).data.find((d) => d.id === dev).paid === true);
  ok('customers list finds the customer by email', ((await rpc(B, 'tracklock_admin_customers', { p_search: `a-${stamp}` })).data || []).some((c) => c.email === emails[0] && c.devices.length >= 1));

  // ---------- forgot password (admin-assisted), update policy, delete my data ----------
  ok('reset request needs a phone number', !!(await rpc(anon, 'tracklock_request_reset', { p_email: emails[0], p_phone: '12', p_note: '' })).error);
  ok('anyone can ask for a reset (not signed in)', !(await rpc(anon, 'tracklock_request_reset', { p_email: emails[0], p_phone: '0244000111', p_note: '' })).error);
  ok('non-admin cannot list or set passwords', !!(await rpc(A, 'tracklock_admin_resets', {})).error);
  const rq = ((await rpc(B, 'tracklock_admin_resets', {})).data || []).find((r) => r.email === emails[0]);
  ok('admin sees the request with phone + device names', rq?.known === true && rq.phone === '0244000111' && rq.devices.length >= 1, JSON.stringify(rq));
  ok('short temporary password refused', !!(await rpc(B, 'tracklock_admin_set_password', { p_request: rq.id, p_password: '123' })).error);
  ok('admin sets a temporary password', !(await rpc(B, 'tracklock_admin_set_password', { p_request: rq.id, p_password: 'TempPass77' })).error);
  const A2 = mk();
  ok('customer signs in with the temporary password', !(await A2.auth.signInWithPassword({ email: emails[0], password: 'TempPass77' })).error);
  await rpc(anon, 'tracklock_request_reset', { p_email: `nobody-${stamp}@test.tracklock.app`, p_phone: '0244000222', p_note: '' });
  const rq2 = ((await rpc(B, 'tracklock_admin_resets', {})).data || []).find((r) => r.email === `nobody-${stamp}@test.tracklock.app`);
  ok('unknown email: request kept but no password can be set', rq2?.known === false && !!(await rpc(B, 'tracklock_admin_set_password', { p_request: rq2.id, p_password: 'Whatever1' })).error);
  await rpc(B, 'tracklock_admin_decline_reset', { p_request: rq2.id });
  ok('update policy readable without sign-in', typeof (await rpc(anon, 'tracklock_update_policy', {})).data?.min_android_code === 'number');
  ok('only admin can require an update', !!(await rpc(A, 'tracklock_admin_update_policy', { p_min_code: 99, p_note: '' })).error);

  await rpc(A, 'tracklock_update_device', { p_device: dev, p_name: 'Renamed', p_lock_message: 'Call 0240000000', p_contact_phone: '0240000000' });
  ok('owner renames device + sets lock message', (await rpc(A, 'tracklock_devices', {})).data[0].lock_message === 'Call 0240000000');
  const paidBefore = (await rpc(B, 'tracklock_admin_payments', { p_status: 'all' })).data.filter((p) => p.email === emails[0]).length;
  const gone = await rpc(A, 'tracklock_delete_my_data', {});
  ok('delete my data removes every device', gone.data >= 1 && (await rpc(A, 'tracklock_devices', {})).data.length === 0, JSON.stringify(gone));
  ok('payment records kept for the books', (await rpc(B, 'tracklock_admin_payments', { p_status: 'all' })).data.filter((p) => p.email === emails[0]).length === paidBefore && paidBefore > 0);
} catch (e) {
  fail++;
  console.log('ERROR', e.message);
} finally {
  const list = emails.map((e) => `'${e}'`).join(',');
  execFileSync('node', [new URL('./sql.mjs', import.meta.url).pathname, '-e', `delete from auth.users where email in (${list}) or email like 'tl-ci-%@test.tracklock.app'; delete from tracklock.payments where owner is null and owner_email like '%@test.tracklock.app'; delete from tracklock.reset_requests where email like '%@test.tracklock.app'`], { stdio: 'ignore' }); // + leftovers of CI Mac tests
  console.log(`\n${pass} passed, ${fail} failed (test accounts deleted)`);
  process.exit(fail ? 1 : 0);
}
