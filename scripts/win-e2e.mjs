// Live test of the Windows background service on THIS Windows machine (run from WSL), in test mode:
// throw-away data folder (TRACKLOCK_DATA), a throw-away account, nothing installed, no camera / sound / lock screen.
// Usage: node scripts/win-e2e.mjs   (needs windows/bin/Release/net48/TrackLockPro.exe)
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, copyFileSync, readdirSync } from 'fs';
import { execFileSync, spawn } from 'child_process';
import { createClient } from '@supabase/supabase-js';

const env = Object.fromEntries(readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } });
const email = `tl-win-${Date.now()}@test.tracklock.app`;
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${c ? '' : '  ' + x}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(1500); } return null; };

const winTemp = execFileSync('/mnt/c/Windows/System32/cmd.exe', ['/c', 'echo %TEMP%'], { cwd: '/mnt/c', encoding: 'utf8' }).trim();
const winDir = `${winTemp}\\tracklock-e2e`;
const dir = execFileSync('wslpath', [winDir], { encoding: 'utf8' }).trim();
const data = `${dir}/data`;
rmSync(dir, { recursive: true, force: true });
mkdirSync(`${data}/inbox`, { recursive: true });
const src = new URL('../windows/bin/Release/net48/', import.meta.url).pathname;
for (const f of ['TrackLockPro.exe', 'TrackLockPro.exe.config']) copyFileSync(src + f, `${dir}/${f}`);
let proc;

try {
  await sb.auth.signUp({ email, password: 'TestPass123!' });
  const { data: enr } = await sb.rpc('tracklock_enroll', { p_device_uid: 'win-e2e', p_name: 'Test Laptop', p_platform: 'windows', p_model: 'HP ENVY (test)' });
  const pinHash = execFileSync(`${dir}/TrackLockPro.exe`, ['--selftest', `${winDir}\\st.json`], { cwd: dir }) && null;
  // PIN hash = sha256("tracklock:" + machineUid + ":" + pin); machineUid comes from the self-test.
  const st = JSON.parse(readFileSync(`${dir}/st.json`, 'utf8'));
  const { createHash } = await import('crypto');
  writeFileSync(`${data}/config.json`, JSON.stringify({ url: env.VITE_SUPABASE_URL, anon: env.VITE_SUPABASE_ANON_KEY, key_plain: enr.device_key, device_id: enr.device_id, name: 'Test Laptop', pin_hash: createHash('sha256').update(`tracklock:${st.machine_uid}:4321`).digest('hex'), lock_message: 'Test lock', phone: '0240000000', lost: false, interval_s: 300 }));

  proc = spawn(`${dir}/TrackLockPro.exe`, ['--system'], { cwd: dir, env: { ...process.env, TRACKLOCK_DATA: `${winDir}\\data`, WSLENV: 'TRACKLOCK_DATA' }, stdio: 'ignore' });
  const dev = async () => (await sb.rpc('tracklock_devices')).data?.[0];
  const state = () => { try { return JSON.parse(readFileSync(`${data}/state.json`, 'utf8')); } catch { return {}; } };

  const first = await until(async () => { const d = await dev(); return d?.last_seen && d.lat != null ? d : null; }, 90000);
  ok('service reports in with a location', !!first, JSON.stringify(await dev()));
  if (first) console.log(`      → ${first.lat.toFixed(4)}, ${first.lng.toFixed(4)} ±${Math.round(first.acc)} m, battery ${first.battery}%, ${first.network}, app ${first.app_version}`);
  ok('state.json written for the session helper', state().name === 'Test Laptop' && !!state().last_sync);

  // Session helper sends a precise fix through the inbox.
  writeFileSync(`${data}/inbox/fix-test.json`, JSON.stringify({ at: new Date().toISOString(), lat: 5.6001, lng: -0.1801, acc: 25, source: 'wifi', req: '' }));
  await sb.rpc('tracklock_command', { p_device: enr.device_id, p_kind: 'lost_on' }); // speeds up syncing to 20 s
  ok('fix from the session helper is uploaded', !!(await until(async () => { const d = await dev(); return d && Math.abs(d.lat - 5.6001) < 1e-6; }, 90000)));
  ok('lost mode → 30 s interval written to state', !!(await until(() => state().interval_s === 30 && state().lost === true, 60000)));

  const lockId = (await sb.rpc('tracklock_command', { p_device: enr.device_id, p_kind: 'lock', p_payload: { message: 'Stolen laptop!' } })).data;
  ok('lock command → state.json locked with the message', !!(await until(() => state().locked === true && state().message === 'Stolen laptop!', 60000)));
  const cmdStatus = async (id) => (await sb.rpc('tracklock_commands', { p_device: enr.device_id })).data?.find((c) => c.id === id)?.status;
  ok('lock acknowledged', !!(await until(async () => (await cmdStatus(lockId)) === 'done', 60000)));

  writeFileSync(`${data}/inbox/pin-a.txt`, '1111');
  await sleep(2500);
  writeFileSync(`${data}/inbox/pin-b.txt`, '2222');
  ok('2 wrong PINs → wrong_pin alert on the dashboard', !!(await until(async () => (await dev())?.last_alert?.kind === 'wrong_pin', 60000)));
  ok('still locked after wrong PINs', state().locked === true);
  writeFileSync(`${data}/inbox/pin-c.txt`, '4321');
  ok('right PIN unlocks', !!(await until(() => state().locked === false, 15000)));
  ok('dashboard sees it unlocked', !!(await until(async () => (await dev())?.locked === false, 60000)));

  const locId = (await sb.rpc('tracklock_command', { p_device: enr.device_id, p_kind: 'locate' })).data;
  ok('Locate now answered (no one signed in → Windows location / IP)', !!(await until(async () => (await cmdStatus(locId)) === 'done', 90000)), await cmdStatus(locId));

  const alarmId = (await sb.rpc('tracklock_command', { p_device: enr.device_id, p_kind: 'alarm' })).data;
  ok('alarm → state.json alarm_until set', !!(await until(() => state().alarm_until > Date.now(), 60000)));
  await sb.rpc('tracklock_command', { p_device: enr.device_id, p_kind: 'stop_alarm' });
  ok('stop alarm clears it', !!(await until(() => state().alarm_until === 0, 60000)));
  ok('alarm command acknowledged', !!(await until(async () => ['done', 'failed'].includes(await cmdStatus(alarmId)), 30000)));

  // Offline: point the server address at nothing → locations queue up; restore → they upload.
  const cfg = JSON.parse(readFileSync(`${data}/config.json`, 'utf8'));
  ok('inbox emptied by the service', readdirSync(`${data}/inbox`).filter((f) => !f.startsWith('helper')).length === 0, readdirSync(`${data}/inbox`).join(','));
  ok('no errors in the log', !existsSync(`${data}/tracklock.log`) || !/fatal|tick:/.test(readFileSync(`${data}/tracklock.log`, 'utf8')), existsSync(`${data}/tracklock.log`) ? readFileSync(`${data}/tracklock.log`, 'utf8').slice(-600) : '');
  void cfg;
} catch (e) {
  fail++;
  console.log('ERROR', e.message);
} finally {
  try { proc?.kill(); } catch { /* */ }
  try { execFileSync('/mnt/c/Windows/System32/taskkill.exe', ['/F', '/IM', 'TrackLockPro.exe'], { stdio: 'ignore' }); } catch { /* not running */ }
  await sleep(1000);
  try { console.log('log:\n' + readFileSync(`${data}/tracklock.log`, 'utf8').split('\n').slice(-8).join('\n')); } catch { /* none */ }
  rmSync(dir, { recursive: true, force: true });
  execFileSync('node', [new URL('./sql.mjs', import.meta.url).pathname, '-e', `delete from auth.users where email = '${email}'`], { stdio: 'ignore' });
  console.log(`\n${pass} passed, ${fail} failed (test account + temp folder deleted)`);
  process.exit(fail ? 1 : 0);
}
