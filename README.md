# TrackLock Pro

Find, track and lock your own devices — online and offline. Milestones 1–4 (Android, Windows + web dashboard).

## Links
- Dashboard: https://nyamebabaku-lab.github.io/tracklock/
- Android: https://github.com/nyamebabaku-lab/tracklock/releases/latest (built automatically once the signing secrets are set: `../tracklock-signing/set-github-secrets.sh`)
- Windows: https://github.com/nyamebabaku-lab/tracklock/releases/download/windows/TrackLockPro-Windows.exe (fixed `windows` release, rebuilt on every change in `windows/`)

- **Android app** (`com.tracklock.app`): owner dashboard + **This phone** tab that protects the phone.
  A native foreground service records GPS every 5 min (30 s in lost mode) into an on-phone queue, uploads when
  there's internet, and runs commands: **Locate now, Lock (full-screen message + owner number, unlock by
  dashboard or TrackLock PIN), Alarm (full volume even on silent), Lost mode**. Restarts after reboot, app update,
  and every 15 min if killed. Switching protection off needs the PIN.
- **M2, offline control by SMS** (phone signal only, no data): `TL WHERE|LOCK|UNLOCK|ALARM|STOP|LOST|FOUND|PHOTO <PIN>`
  from any number. Wrong PIN → no reply (except to trusted numbers); 5 wrong PINs/hour → ignored for an hour.
- **M2, SIM-change alert:** SIM checked every minute and at start-up (90 s grace). A new SIM → SMS from the new SIM to up
  to 3 trusted numbers (reveals the thief's number), lost mode on, front-camera photo, dashboard alert.
- **M2, thief photo:** invisible capture screen (works over the lock screen) on the 2nd wrong screen password / TrackLock
  PIN (then every 3rd), on SIM change, dashboard "Take photo" or SMS `TL PHOTO`. Queued offline, uploaded later.
- **M3, maximum protection (Device Owner):** set up by QR code on a new/reset phone (dashboard → Add a phone) or
  `adb shell dpm set-device-owner com.tracklock.app/.AdminReceiver` on a phone in use. Blocks Settings factory reset,
  uninstall, safe mode, new users, USB debugging; grants its own permissions; lock screen is pinned (lock-task: no Home,
  recents, status bar or power menu). Lost mode adds: no airplane mode, location can't be switched off. Recovery-mode resets
  can't be blocked by any app; Google FRP then needs the phone's Google account. Undo: This phone → Remove maximum protection (PIN).
- **M4, Windows** (`windows/`, .NET Framework 4.8, one 90 KB exe, Windows 10/11): run it once as admin → sign in, name,
  PIN → copies itself to `C:\Program Files\TrackLock Pro` and registers a hidden SYSTEM scheduled task (start-up + 5-min
  watchdog + restart on failure) that runs before anyone signs in. The service (`--system`) reports, queues offline in
  `C:\ProgramData\TrackLock` (users can't write config), checks the PIN, watches the Security log for wrong Windows passwords and
  keeps a per-user helper (`--session`) alive in the signed-in session: tray icon, full-screen lock on every monitor (+ Windows
  lock, Task Manager disabled), siren at full volume, webcam photo, precise Windows location. Removal needs the PIN. Not code-signed
  yet → SmartScreen "More info → Run anyway".
- **Web dashboard** (PWA): map of all devices, 24 h / 7 d trail, battery/online/protection status, command log.
  Shows the last saved data with no internet; map tiles you've viewed are cached.

## Data
Schema `tracklock` (not exposed to REST) in the shared Supabase project; apps only call `public.tracklock_*`
functions — see `supabase/migrations/0001_tracklock.sql`. Devices authenticate with a secret per-device key
(only its SHA-256 is stored), so the phone never needs a sign-in token to report.

## Dev
```
npm install
npm run dev                  # dashboard (needs .env.local with VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY)
npm test                     # unit tests
node scripts/e2e.mjs         # live database test (37 checks, cleans up)
node scripts/ui-e2e.mjs      # dashboard test in headless Chromium with a simulated phone (needs `npx vite preview --port 4610`)
node scripts/windows.mjs     # Windows exe (needs .NET 8 SDK; builds on Linux too)
node scripts/win-e2e.mjs     # from WSL: runs the Windows service in test mode on this PC against the live server (16 checks)
node scripts/icons.mjs       # icons + splash
node scripts/android.mjs --apk   # Android project + APK (signed if ANDROID_KEYSTORE_PATH/PASSWORD/KEY_ALIAS set)
```
Native code lives in `native/android/*.java` and is copied into `android/` by the build script.
Signing key: `../tracklock-signing` (alias `tracklock`). Plan and milestones: `PLAN.md`.
