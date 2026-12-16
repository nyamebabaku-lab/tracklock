// Live test of the Mac background service, run ON a Mac (GitHub Actions macos runner) in test mode:
// throw-away data folder (TRACKLOCK_DATA), a throw-away account, no launchd, no screen/camera/sound.
// Usage: node scripts/mac-e2e.mjs path/to/TrackLock.app
// Test accounts tl-ci-*@test.tracklock.app can't be deleted from CI; scripts/e2e.mjs removes leftovers.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, readdirSync } from 'fs';
import { execFileSync, spawn } from 'child_process';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { createClient } from '@supabase/supabase-js';

const URL_ = process.env.VITE_SUPABASE_URL, KEY = process.env.VITE_SUPABASE_ANON_KEY;
const exe = `${process.argv[2] || 'mac/build/TrackLock.app'}/Contents/MacOS/TrackLock`;
const sb = createClient(URL_, KEY, { auth: { persistSession: false } });
const email = `tl-ci-mac-${Date.now()}@test.tracklock.app`;
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(1500); } return null; };
const data = `${tmpdir()}/tracklock-e2e-${Date.now()}`;
mkdirSync(`${data}/inbox`, { recursive: true });
let proc, dev;

try {
  const st = JSON.parse(execFileSync(exe, ['--selftest'], { encoding: 'utf8' }));
  console.log('selftest', JSON.stringify(st));
  ok('self-test: server reachable, photo code works', st.server.startsWith('reachable') && st.levels_ok === true, JSON.stringify(st));
  ok('--version answers', execFileSync(exe, ['--version'], { encoding: 'utf8' }).trim() === st.version);

  await sb.auth.signUp({ email, password: 'TestPass123!' });
  const { data: enr, error } = await sb.rpc('tracklock_enroll', { p_device_uid: 'mac-e2e', p_name: 'Test Mac', p_platform: 'mac', p_model: 'Mac (CI)' });
  if (error) throw new Error(error.message);
  dev = enr.device_id;
  const pinHash = createHash('sha256').update(`tracklock:${st.machine_uid}:4321`).digest('hex');
  writeFileSync(`${data}/config.json`, JSON.stringify({ key: enr.device_key, device_id: dev, name: 'Test Mac', pin_hash: pinHash, lock_message: 'Test lock', phone: '0240000000', lost: false, interval_s: 300 }));
  proc = spawn(exe, ['--daemon'], { env: { ...process.env, TRACKLOCK_DATA: data }, stdio: 'ignore' });

  const dv = async () => (await sb.rpc('tracklock_devices')).data?.[0];
  const state = () => { try { return JSON.parse(readFileSync(`${data}/state.json`, 'utf8')); } catch { return {}; } };
  const cmdStatus = async (id) => (await sb.rpc('tracklock_commands', { p_device: dev })).data?.find((c) => c.id === id)?.status;

  const first = await until(async () => { const d = await dv(); return d?.last_seen && d.lat != null ? d : null; }, 90000);
  ok('service reports in with a location (internet-address fallback)', !!first, JSON.stringify(await dv()));
  if (first) console.log(`      → ${first.lat}, ${first.lng} ±${first.acc} m, app ${first.app_version}, network ${first.network}`);
  ok('state.json for the helper', state().name === 'Test Mac' && !!state().last_sync);

  writeFileSync(`${data}/inbox/helper.json`, JSON.stringify({ location: true, camera: true }));
  writeFileSync(`${data}/inbox/fix-t.json`, JSON.stringify({ at: new Date().toISOString(), lat: 5.6001, lng: -0.1801, acc: 30, source: 'wifi', req: '' }));
  await sb.rpc('tracklock_command', { p_device: dev, p_kind: 'lost_on' });
  ok('helper fix uploaded', !!(await until(async () => Math.abs(((await dv())?.lat ?? 0) - 5.6001) < 1e-6, 90000)));
  ok('lost mode → 30 s interval', !!(await until(() => state().interval_s === 30 && state().lost === true, 60000)));

  const lockId = (await sb.rpc('tracklock_command', { p_device: dev, p_kind: 'lock', p_payload: { message: 'Stolen Mac!' } })).data;
  ok('lock → state locked with message', !!(await until(() => state().locked === true && state().message === 'Stolen Mac!', 60000)));
  ok('lock acknowledged', !!(await until(async () => (await cmdStatus(lockId)) === 'done', 60000)));
  writeFileSync(`${data}/inbox/pin-a.txt`, '1111'); await sleep(2500); writeFileSync(`${data}/inbox/pin-b.txt`, '2222');
  ok('2 wrong PINs → wrong_pin alert', !!(await until(async () => (await dv())?.last_alert?.kind === 'wrong_pin', 60000)));
  ok('wrong PIN → photo requested from the helper', !!state().photo_req);
  writeFileSync(`${data}/inbox/pin-c.txt`, '4321');
  ok('right PIN unlocks', !!(await until(() => state().locked === false, 15000)));

  // helper delivers a photo
  const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=', 'base64');
  writeFileSync(`${data}/inbox/photo-x.json`, JSON.stringify({ reason: 'wrong_pin', req: state().photo_req }));
  writeFileSync(`${data}/inbox/photo-x.jpg`, jpeg);
  ok('helper photo uploaded to the dashboard', !!(await until(async () => (await sb.rpc('tracklock_photos', { p_device: dev })).data?.length > 0, 60000)));

  const locId = (await sb.rpc('tracklock_command', { p_device: dev, p_kind: 'locate' })).data;
  ok('Locate now answered', !!(await until(async () => (await cmdStatus(locId)) === 'done', 90000)), await cmdStatus(locId));
  const alarmId = (await sb.rpc('tracklock_command', { p_device: dev, p_kind: 'alarm' })).data;
  ok('alarm → alarm_until set', !!(await until(() => state().alarm_until > Date.now(), 60000)));
  await sb.rpc('tracklock_command', { p_device: dev, p_kind: 'stop_alarm' });
  ok('stop alarm', !!(await until(() => state().alarm_until === 0, 60000)));
  ok('alarm acknowledged', ['done', 'failed'].includes(await cmdStatus(alarmId)));
  ok('inbox emptied', readdirSync(`${data}/inbox`).length === 0, readdirSync(`${data}/inbox`).join(','));
} catch (e) {
  fail++; console.log('ERROR', e.message);
} finally {
  try { proc?.kill(); } catch { /* */ }
  try { console.log('log:\n' + readFileSync(`${data}/tracklock.log`, 'utf8').split('\n').slice(-12).join('\n')); } catch { /* */ }
  if (dev) await sb.rpc('tracklock_remove_device', { p_device: dev });
  rmSync(data, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
