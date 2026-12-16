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

  await rpc(A, 'tracklock_update_device', { p_device: dev, p_name: 'Renamed', p_lock_message: 'Call 0240000000', p_contact_phone: '0240000000' });
  ok('owner renames device + sets lock message', (await rpc(A, 'tracklock_devices', {})).data[0].lock_message === 'Call 0240000000');
  await rpc(A, 'tracklock_remove_device', { p_device: dev });
  ok('owner removes device', (await rpc(A, 'tracklock_devices', {})).data.length === 0);
} catch (e) {
  fail++;
  console.log('ERROR', e.message);
} finally {
  const list = emails.map((e) => `'${e}'`).join(',');
  execFileSync('node', [new URL('./sql.mjs', import.meta.url).pathname, '-e', `delete from auth.users where email in (${list})`], { stdio: 'ignore' });
  console.log(`\n${pass} passed, ${fail} failed (test accounts deleted)`);
  process.exit(fail ? 1 : 0);
}
