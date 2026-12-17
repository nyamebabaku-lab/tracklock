# TrackLock Pro: build plan

Anti-theft app that tracks and locks all of the owner's devices, online and offline.
Built first for the owner's own devices, and structured so it can be sold later.
Planned 2026-12-16.

## The honest limits ("100%")
| Situation | What still works |
|---|---|
| Device has internet | Everything: live map, lock, alarm, photo, wipe |
| Phone has signal but no data | SMS commands (PIN-protected); location comes back by SMS |
| No signal at all | Phone keeps recording GPS locally and sends it the moment it reconnects |
| Device switched off | Nothing can transmit. The last known location is already saved, and the device reports in when it is switched back on |
| Factory reset (Android) | Blocked in Settings; a recovery-mode reset leaves the phone locked to YOUR Google account (see below) |
| iPhone | Apple doesn't allow it: we use Apple's Find My, plus a "where was it last seen" report from our app |

## Surviving a factory reset (Android, the hardest part)
The app is installed as **Device Owner**, a one-time setup per phone, done on a freshly reset phone
(scan a QR code at the welcome screen, or run one adb command). Device Owner lets the app:
- block **Factory reset** in Settings (DISALLOW_FACTORY_RESET)
- set **Factory Reset Protection** to the owner's Google account, so a recovery-mode reset
  leaves the phone useless until it is signed in with that account
- block uninstalling the app, safe mode, adding users and USB debugging
- block turning off location and switching airplane mode on (Android 9 and later)
- keep the app alive after reboot, start on boot, and use the full-screen lock
What it can't do: stop a hardware power-off on some phones, or stop someone reflashing the
firmware. The FRP lock still makes a stolen phone worthless to the thief.
Phones that aren't set up as Device Owner still get everything else (Device Admin mode).

## Apps
1. **Android agent (APK)**, Kotlin native, needed for Device Owner, SMS and the background service
   - background GPS every N minutes (faster when "lost mode" is on), stored in a local SQLite queue
   - remote lock with an owner message and phone number, loud alarm even on silent, wipe
   - thief photo: front camera after 2 wrong unlock attempts, and on SIM removal
   - SIM-change alert: sends an SMS from the new SIM to 2 trusted numbers, plus a push alert
   - SMS commands: `WHERE <PIN>`, `LOCK <PIN>`, `ALARM <PIN>`, `PHOTO <PIN>`, `WIPE <PIN>`
     (accepted only from trusted numbers, with the PIN)
2. **Windows agent**, a background service plus a tray app
   - location from Wi-Fi (Windows Location API) with an IP fallback
   - lock (LockWorkStation plus a full-screen owner message), alarm, webcam photo on wrong password
   - runs as a service so standard users can't stop it; offline queue that syncs later
3. **Mac agent**, later phase (same features as Windows)
4. **iPhone**, a minimal app: last-seen location while opened, plus a link to Find My
5. **Owner dashboard** (web PWA on GitHub Pages): map of all devices, history trail,
   command buttons, photo gallery, alerts. Last data cached for offline viewing
6. **Admin app**, only when selling: licences, customers, support

## Backend: Supabase (new schema `tracklock`)
Tables: devices, locations, commands (queue + status), photos (private storage bucket),
alerts, trusted_contacts, sim_events. Realtime for instant command delivery, with FCM push to
wake sleeping Android phones. Row level security: an owner sees only their own devices.

## Milestones
- ✅ **M1** (2026-12-16) Android agent core: register device, GPS + offline queue, dashboard map, lock/alarm
- ✅ **M2** (2026-12-16) SMS commands, SIM-change alert, thief photo
- ✅ **M3** (2026-12-16) Device Owner mode: QR provisioning, factory-reset block, FRP, uninstall block
- ✅ **M4** (2026-12-16) Windows agent: SYSTEM scheduled task + per-user helper, location (Wi-Fi/IP), lock screen, alarm, webcam photo on wrong password/PIN, offline queue, PIN-protected removal
- ✅ **M5** (2026-12-16) iPhone/iPad via Apple Shortcuts (location, battery, spoken alarm, lost message; lock/reset protection = Find My) + Mac agent (root daemon + user helper: location, lock screen, alarm, webcam photo, offline queue, self-update, PIN removal)
- **M6** Productise: accounts, licences/trial, admin app, flyers

## Rules
- Only for devices the user owns, or that are clearly enrolled with consent. The agent shows a
  persistent "Protected by TrackLock Pro" notice, and it is never marketed as spyware.
- Distributed as APKs (Google Play restricts Device Owner/SMS apps), like the other Pro apps.

## M6 — Selling ✅ (2026-12-17)
- Each new device: 14-day free trial (set in admin). Then a one-time payment per device (GH₵200, set in admin).
- After the trial, unpaid devices keep reporting location (the owner can still find them); lock, alarm, photo and SMS LOCK/ALARM/PHOTO stop. Unlock, stop alarm, locate, lost mode and SMS WHERE always work.
- Reminders: device-list banner + badge 3 days before the trial ends and after it ends.
- Payment: MoMo to the number in admin settings + transaction ID; admin approves (Crown button in the header). Admin can also extend a trial, switch a device on without MoMo (cash/gift) or take a licence away.
- The owner's own devices (admins) are always licensed. Paystack: later, when keys exist.
- Map: satellite (Esri) with street toggle, accuracy circle, rough points kept off the trail; device page shows the Ghana Post GPS code of the nearest address (GhanaAPI, third party) and area name.

## Accounts, legal, updates ✅ (2026-12-17)
- Forgot password is admin-assisted (the shared project's email can't reach customers): request with phone → Admin → Passwords → call, set temporary password. Change password under Account.
- privacy.html + terms.html (public/), agree box on sign-up, Account → Delete my TrackLock data (login kept: shared with other apps; payments kept with owner_email).
- In-app updates (Android, from 1.0.17): checks GitHub latest release at start / every 6 h / on resume; banner + Update (system installer); below Admin's required version → full-screen "Update required" (protection keeps running). Background service checks every 6 h: Device Owner phones install silently, others get a notification. Admin → Settings → App updates → "Require 1.0.N".
- Retention job (tracklock.cleanup via pg_cron) written in 0006_retention.sql: waiting for approval to schedule.
