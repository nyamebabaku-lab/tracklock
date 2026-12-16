import { useState } from 'react';
import { Copy, Check } from 'lucide-react';
import { api, friendly, SUPABASE_URL, SUPABASE_ANON } from '../lib/supabase';
import { MAC_INSTALL } from '../lib/provision';

const uid = (p) => `${p}-${(crypto.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36))}`;

function CopyRow({ label, value, testid }) {
  const [done, setDone] = useState(false);
  return (
    <div>
      <p className="text-[11px] text-slate-400 mb-0.5">{label}</p>
      <button data-testid={testid} className="w-full flex items-center gap-2 rounded-xl bg-black/40 px-3 py-2.5 font-mono text-[11px] text-left" onClick={() => { navigator.clipboard?.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500); }}>
        <span className="flex-1 break-all line-clamp-3">{value}</span>{done ? <Check size={14} className="text-emerald-400 shrink-0" /> : <Copy size={14} className="shrink-0" />}
      </button>
    </div>
  );
}

/** Step 1 of both Apple setups: name the device → it is created on your account and gets its secret key. */
function useEnroll(platform, model) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [made, setMade] = useState(null);
  const create = async () => {
    if (!name.trim()) { setErr('Give the device a name.'); return; }
    setBusy(true); setErr('');
    try { setMade(await api.enroll(uid(platform), name.trim(), platform, model)); } catch (e) { setErr(friendly(e)); }
    setBusy(false);
  };
  const form = (
    <div className="space-y-2">
      <label className="label">Name for this device</label>
      <input className="input" placeholder={platform === 'ios' ? 'e.g. My iPhone 13' : 'e.g. MacBook Air'} value={name} onChange={(e) => setName(e.target.value)} />
      {err && <p className="text-xs text-red-300">{err}</p>}
      <button className="btn-primary w-full" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create device and show setup'}</button>
    </div>
  );
  return { made, form };
}

export function IosSetup() {
  const { made, form } = useEnroll('ios', 'iPhone / iPad');
  const rpcUrl = `${SUPABASE_URL}/rest/v1/rpc/tracklock_ping`;
  return (
    <div className="space-y-3 text-sm" data-testid="ios-setup">
      <p className="text-slate-300">An <b>Apple Shortcut</b> sends the location and battery each time you open any app, and plays a loud spoken alarm or shows your "lost" message when you ask. Free, no App Store.</p>
      <div className="rounded-xl bg-amber-500/10 text-amber-200 text-xs p-3">Apple doesn't let any app lock an iPhone, take hidden photos or block a reset. For that, keep <b>Find My iPhone</b> on (Settings → your name → Find My): it locks the phone and blocks a thief from using it after a reset (Activation Lock).</div>
      {!made ? form : (
        <>
          <p className="text-emerald-300 text-xs">Device created. Open this page <b>on the iPhone/iPad</b> so you can copy and paste the values below.</p>
          <CopyRow label="1 · Device key (secret: only for this device)" value={made.device_key} testid="ios-key" />
          <CopyRow label="2 · Address" value={rpcUrl} />
          <CopyRow label="3 · apikey (public)" value={SUPABASE_ANON} />
          <p className="font-semibold pt-1">Build the Shortcut (once, ~5 minutes)</p>
          <ol className="list-decimal pl-5 space-y-1.5 text-slate-300 text-xs">
            <li>Open <b>Shortcuts</b> → <b>+</b>. Name it <b>TrackLock</b>.</li>
            <li>Add <b>Text</b>: paste the <b>device key</b>.</li>
            <li>Add <b>Get Current Location</b>, then <b>Get Battery Level</b>.</li>
            <li>Add <b>Get Contents of URL</b>: paste the <b>address</b>. Tap ▸: Method <b>POST</b>.<br />Headers: <code>apikey</code> = paste the <b>apikey</b>; <code>Content-Profile</code> = <code>public</code>.<br />Request Body <b>JSON</b>, add Text fields:
              <code> p_key</code> = <i>Text</i> (the variable),
              <code> p_lat</code> = <i>Current Location</i> → tap it → <b>Latitude</b>,
              <code> p_lng</code> = <i>Current Location</i> → <b>Longitude</b>,
              <code> p_battery</code> = <i>Battery Level</i>,
              <code> p_trigger</code> = <code>shortcut</code>.</li>
            <li>Add <b>Get Dictionary Value</b>: Value for <code>alarm</code> in <i>Contents of URL</i>.</li>
            <li>Add <b>If</b> <i>Dictionary Value</i> <b>is</b> <code>yes</code>: inside it <b>Set Volume</b> 100%, then <b>Repeat</b> 6 times containing <b>Speak Text</b> (text: <i>Contents of URL</i> → Value for key <code>say</code>) and <b>Vibrate Device</b>.</li>
            <li>After <b>End If</b>: <b>Get Dictionary Value</b> for <code>show</code> in <i>Contents of URL</i>, then <b>If</b> it <b>has any value</b> → <b>Show Notification</b> with it.</li>
            <li>Tap ▶ once. Allow location ("Always Allow" if asked) and the connection. The device appears on your dashboard.</li>
          </ol>
          <p className="font-semibold pt-1">Make it run by itself</p>
          <ol className="list-decimal pl-5 space-y-1.5 text-slate-300 text-xs">
            <li>Shortcuts → <b>Automation</b> → <b>+</b> → <b>App</b> → <b>Choose</b> → select <b>all your apps</b> → <b>Is Opened</b> → <b>Run Immediately</b> → pick <b>TrackLock</b>. Turn off "Notify When Run".</li>
            <li>Add more automations the same way for: <b>Time of Day</b> (e.g. 8:00, 12:00, 16:00, 20:00, 0:00), <b>Charger</b> "Is Connected", <b>Wi-Fi</b> join/leave, <b>Airplane Mode</b> "Is Turned Off".</li>
            <li>Settings → Privacy &amp; Security → Location Services → <b>Shortcuts</b>: <b>Always</b> (or While Using) + <b>Precise Location</b> on.</li>
          </ol>
          <p className="text-xs text-slate-500">Locate now, alarm and lost mode take effect at the next check-in (the next time any app is opened). Another iPhone/iPad: create a new device here and use its own key.</p>
        </>
      )}
    </div>
  );
}

export function MacSetup() {
  const { made, form } = useEnroll('mac', 'Mac');
  return (
    <div className="space-y-3 text-sm" data-testid="mac-setup">
      <p className="text-slate-300">Location (Wi-Fi), full-screen lock, loud alarm, webcam photo of whoever types a wrong password, lost mode and offline queue. Runs from start-up, before anyone logs in; removing it needs your TrackLock PIN.</p>
      {!made ? form : (
        <>
          <ol className="list-decimal pl-5 space-y-1.5 text-slate-300 text-xs">
            <li>On the Mac open <b>Terminal</b> (Spotlight ⌘-Space → "Terminal").</li>
            <li>Paste this command and press Return. Type the Mac's own password when asked (nothing shows while typing), then choose a <b>TrackLock PIN</b> (4–8 digits).</li>
          </ol>
          <CopyRow label="Install command (contains this Mac's secret key: use it on one Mac only)" value={MAC_INSTALL(made.device_key)} testid="mac-command" />
          <ol start={3} className="list-decimal pl-5 space-y-1.5 text-slate-300 text-xs">
            <li>A <b>TrackLock</b> window asks for <b>Location</b> and <b>Camera</b>: click <b>Allow</b> for both.</li>
            <li>System Settings may say a background item was added: that's TrackLock. Leave it on.</li>
            <li>Set the number shown on its lock screen here: open the Mac in your device list → ⚙.</li>
          </ol>
          <p className="text-xs text-slate-500">To remove later: <code>sudo /Applications/TrackLock.app/Contents/MacOS/TrackLock uninstall</code> (asks for the PIN).</p>
        </>
      )}
    </div>
  );
}
