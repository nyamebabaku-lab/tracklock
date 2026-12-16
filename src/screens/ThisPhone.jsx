import { useCallback, useEffect, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { ShieldCheck, ShieldOff, Check, ChevronRight, Bell, Lock, KeyRound, Camera, MessageSquare } from 'lucide-react';
import { TrackLock } from '../native/agent';
import { api, friendly, SUPABASE_URL, SUPABASE_ANON } from '../lib/supabase';
import { ago } from '../lib/format';

// Order matters: Android only offers "Allow all the time" after normal location is allowed.
const STEPS = [
  ['location', 'Location', 'So the phone knows where it is'],
  ['background', 'Location: "Allow all the time"', 'Keeps tracking when the app is closed. Choose "Allow all the time"'],
  ['gps_on', 'Location switched on', 'Turn on Location in quick settings'],
  ['notifications', 'Notifications', 'Shows the "Protected" notice that keeps protection running'],
  ['overlay', 'Display over other apps', 'Needed to show the lock screen with your message'],
  ['admin', 'Device admin', 'Locks the screen instantly and makes the app harder to remove'],
  ['battery', 'Battery: unrestricted', 'Stops Android from putting protection to sleep'],
  ['sms', 'SMS', 'Lets you control the phone by text when it has no internet'],
  ['phone', 'Phone', 'Notices when someone swaps the SIM card'],
  ['camera', 'Camera', 'Takes a photo of whoever types a wrong PIN or swaps the SIM'],
];

export default function ThisPhone({ refresh }) {
  const [st, setSt] = useState(null);
  const [err, setErr] = useState('');

  const load = useCallback(() => TrackLock.status().then(setSt).catch((e) => setErr(e.message)), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    // Back from an Android settings screen: refresh, and let the tracker pick up new permissions right away.
    const sub = CapApp.addListener('resume', () => { load(); TrackLock.syncNow().catch(() => {}); });
    return () => { clearInterval(t); sub.then((s) => s.remove()); };
  }, [load]);

  if (!st) return <div className="p-6 text-slate-400">Loading…</div>;
  return (
    <div className="p-4 max-w-lg mx-auto space-y-4 pb-24">
      {err && <p className="text-sm text-red-400">{err}</p>}
      {st.configured ? <Protected st={st} load={load} setErr={setErr} /> : <Setup load={load} refresh={refresh} setErr={setErr} />}
    </div>
  );
}

function Setup({ load, refresh, setErr }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { TrackLock.info().then((i) => setName((n) => n || i.model)); }, []);

  async function go(e) {
    e.preventDefault();
    if (!/^\d{4,8}$/.test(pin)) return setErr('PIN must be 4 to 8 digits.');
    if (pin !== pin2) return setErr('The two PINs are different.');
    setBusy(true); setErr('');
    try {
      const info = await TrackLock.info();
      const r = await api.enroll(info.uid, name.trim(), 'android', info.model);
      if (phone.trim()) await api.update(r.device_id, name.trim(), r.lock_message, phone.trim());
      await TrackLock.configure({ url: SUPABASE_URL, anonKey: SUPABASE_ANON, deviceKey: r.device_key, deviceId: r.device_id, deviceName: name.trim(), lockMessage: r.lock_message, contactPhone: phone.trim() || r.contact_phone });
      if (phone.trim()) await TrackLock.setTrusted({ numbers: [phone.trim()] });
      await TrackLock.setPin({ pin });
      await TrackLock.start();
      await TrackLock.openPermission({ which: 'location' });
      refresh();
      load();
    } catch (e2) { setErr(friendly(e2)); }
    setBusy(false);
  }

  return (
    <form onSubmit={go} className="space-y-4">
      <div className="text-center pt-4">
        <ShieldCheck size={48} className="mx-auto text-brand-400" />
        <h2 className="text-xl font-bold mt-3">Protect this phone</h2>
        <p className="text-sm text-slate-400 mt-1">You will be able to find, lock and ring it from any of your devices or the website.</p>
      </div>
      <div><label className="label">Name for this phone</label><input className="input" required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. My Samsung A54" /></div>
      <div><label className="label">Number to call if found (shown on the lock screen)</label><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="e.g. 024 000 0000 (another number, not this phone)" /></div>
      <div className="grid grid-cols-2 gap-3">
        <div><label className="label">TrackLock PIN</label><input className="input" type="password" inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value)} placeholder="4–8 digits" /></div>
        <div><label className="label">PIN again</label><input className="input" type="password" inputMode="numeric" value={pin2} onChange={(e) => setPin2(e.target.value)} /></div>
      </div>
      <p className="text-xs text-slate-500">The PIN unlocks the TrackLock lock screen and is needed to switch protection off, so a thief can't. It is stored only on this phone.</p>
      <button className="btn-primary w-full py-3" disabled={busy}>{busy ? 'Setting up…' : 'Protect this phone'}</button>
    </form>
  );
}

function Protected({ st, load, setErr }) {
  const [ask, setAsk] = useState(null); // 'stop' | 'pin' | 'release'
  const p = st.perms || {};
  const done = STEPS.filter(([k]) => p[k]).length;
  const on = st.enabled && st.running;

  async function test(what) {
    setErr('');
    try { await TrackLock.test({ what }); } catch (e) { setErr(e.message); }
  }

  return (
    <>
      <div className={`card p-5 ${on ? 'border-emerald-500/30' : 'border-red-500/30'}`}>
        <div className="flex items-center gap-3">
          {on ? <ShieldCheck size={36} className="text-emerald-400" /> : <ShieldOff size={36} className="text-red-400" />}
          <div>
            <p className="font-bold text-lg">{on ? 'This phone is protected' : 'Protection is off'}</p>
            <p className="text-xs text-slate-400">{st.lost ? 'LOST MODE · ' : ''}Last sent {st.lastSync ? ago(st.lastSync) : 'never'}{st.queued ? ` · ${st.queued} location${st.queued > 1 ? 's' : ''} waiting for internet` : ''}</p>
          </div>
        </div>
        {st.lastError && <p className="text-xs text-amber-300 mt-3">{st.lastError}</p>}
        {!st.enabled && <button className="btn-primary w-full mt-4" onClick={() => TrackLock.start().then(load)}>Turn protection on</button>}
      </div>

      <div className="card p-2">
        <p className="text-sm font-semibold px-3 pt-2 pb-1">Protection checklist <span className="text-slate-400 font-normal">· {done}/{STEPS.length}</span></p>
        {STEPS.map(([k, label, hint]) => (
          <button key={k} disabled={p[k]} onClick={() => TrackLock.openPermission({ which: k })} className="w-full flex items-center gap-3 px-3 py-3 rounded-xl text-left hover:bg-white/5 disabled:hover:bg-transparent">
            <span className={`w-6 h-6 rounded-full flex items-center justify-center ${p[k] ? 'bg-emerald-500 text-ink-950' : 'border-2 border-amber-400'}`}>{p[k] && <Check size={14} strokeWidth={3} />}</span>
            <span className="flex-1"><span className="block text-sm font-medium">{label}</span>{!p[k] && <span className="block text-xs text-slate-400">{hint}</span>}</span>
            {!p[k] && <span className="text-xs text-brand-400 flex items-center">Turn on<ChevronRight size={14} /></span>}
          </button>
        ))}
      </div>

      <OwnerCard st={st} load={load} />

      <Trusted st={st} load={load} setErr={setErr} />

      <div className="grid grid-cols-2 gap-2">
        <button className="btn-ghost py-3" onClick={() => test('alarm')}><Bell size={16} /> Test alarm</button>
        <button className="btn-ghost py-3" onClick={() => test('lock')}><Lock size={16} /> Test lock</button>
        <button className="btn-ghost py-3" onClick={() => test('photo')}><Camera size={16} /> Test photo</button>
        <button className="btn-ghost py-3" onClick={() => test('sms')}><MessageSquare size={16} /> Test alert SMS</button>
      </div>
      {st.photosQueued > 0 && <p className="text-xs text-slate-400 px-1">{st.photosQueued} photo{st.photosQueued > 1 ? 's' : ''} waiting for internet.</p>}

      <div className="card p-4 text-sm space-y-2">
        <p className="font-semibold flex items-center gap-2"><MessageSquare size={16} /> No internet? Text this phone</p>
        <p className="text-xs text-slate-400">From any phone, send one of these with your TrackLock PIN (e.g. <b>TL WHERE 1234</b>). It works with only phone signal.</p>
        <ul className="text-xs grid grid-cols-2 gap-x-3 gap-y-1 text-slate-300">
          <li><b>TL WHERE</b>: map link back</li><li><b>TL LOCK</b>: lock screen</li>
          <li><b>TL ALARM</b>: loud siren</li><li><b>TL STOP</b>: stop siren</li>
          <li><b>TL LOST</b>: lost mode</li><li><b>TL FOUND</b>: end lost mode</li>
          <li><b>TL PHOTO</b>: front photo</li><li><b>TL UNLOCK</b>: unlock</li>
        </ul>
      </div>
      <div className="flex justify-between px-1">
        <button className="text-sm text-slate-400 flex items-center gap-1" onClick={() => setAsk('pin')}><KeyRound size={14} /> Change PIN</button>
        {st.enabled && <button className="text-sm text-red-400" onClick={() => setAsk('stop')}>Turn protection off…</button>}
      </div>
      <p className="text-xs text-slate-500 px-1">Protection keeps running after a restart and with no internet. Locations are saved on the phone and sent when it's back online.</p>
      {ask && <PinSheet mode={ask} onClose={() => setAsk(null)} done={() => { setAsk(null); load(); }} />}
    </>
  );
}

function PinSheet({ mode, onClose, done }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [err, setErr] = useState('');
  async function go() {
    setErr('');
    try {
      if (mode === 'stop') await TrackLock.stop({ pin: a });
      else if (mode === 'release') await TrackLock.releaseOwner({ pin: a });
      else {
        if (!/^\d{4,8}$/.test(b)) throw new Error('New PIN must be 4 to 8 digits.');
        await TrackLock.setPin({ oldPin: a, pin: b });
      }
      done();
    } catch (e) { setErr(e.message); }
  }
  return (
    <div className="fixed inset-0 z-[2000] bg-black/60 flex items-end justify-center" onClick={onClose}>
      <div className="w-full bg-ink-900 rounded-t-3xl p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold text-lg">{mode === 'stop' ? 'Turn protection off' : mode === 'release' ? 'Remove maximum protection' : 'Change PIN'}</h3>
        {mode === 'stop' && <p className="text-sm text-amber-300">While off, this phone can't be located or locked.</p>}
        {mode === 'release' && <p className="text-sm text-amber-300">Factory reset and uninstalling will be possible again. Tracking keeps working.</p>}
        <input className="input" type="password" inputMode="numeric" placeholder={mode === 'stop' ? 'Your TrackLock PIN' : 'Current PIN'} value={a} onChange={(e) => setA(e.target.value)} />
        {mode === 'pin' && <input className="input" type="password" inputMode="numeric" placeholder="New PIN (4–8 digits)" value={b} onChange={(e) => setB(e.target.value)} />}
        {err && <p className="text-sm text-red-400">{err}</p>}
        <div className="flex gap-2"><button className="btn-ghost flex-1" onClick={onClose}>Cancel</button><button className={mode === 'pin' ? 'btn-primary flex-1' : 'btn-danger flex-1'} onClick={go}>{mode === 'stop' ? 'Turn off' : mode === 'release' ? 'Remove' : 'Save'}</button></div>
      </div>
    </div>
  );
}

function Trusted({ st, load, setErr }) {
  const [nums, setNums] = useState(() => [...(st.trusted || []), '', '', ''].slice(0, 3));
  const [saved, setSaved] = useState(false);
  async function save() {
    setErr('');
    try { await TrackLock.setTrusted({ numbers: nums.filter((n) => n.trim()) }); setSaved(true); load(); setTimeout(() => setSaved(false), 2000); } catch (e) { setErr(e.message); }
  }
  return (
    <div className="card p-4 space-y-2">
      <p className="font-semibold text-sm">Trusted numbers</p>
      <p className="text-xs text-slate-400">If someone puts a new SIM in this phone, it texts these numbers from the new SIM, so you see the thief's number. Use numbers that are not this phone's.</p>
      {nums.map((n, i) => (
        <input key={i} className="input" inputMode="tel" placeholder={`Number ${i + 1}${i ? ' (optional)' : ''}`} value={n} onChange={(e) => setNums(nums.map((x, j) => (j === i ? e.target.value : x)))} />
      ))}
      <button className="btn-primary w-full" onClick={save}>{saved ? 'Saved ✓' : 'Save numbers'}</button>
    </div>
  );
}

function OwnerCard({ st }) {
  const [ask, setAsk] = useState(false);
  const owner = st.perms?.owner;
  return (
    <div className={`card p-4 space-y-2 ${owner ? 'border-emerald-500/30' : ''}`}>
      <p className="font-semibold text-sm">{owner ? 'Maximum protection is ON' : 'Maximum protection is off'}</p>
      {owner
        ? <p className="text-xs text-slate-400">Factory reset is removed from Settings, TrackLock can't be uninstalled, no safe mode, and the lock screen can't be escaped. Keep your Google account signed in on this phone, so a recovery-mode reset still asks for it.</p>
        : <p className="text-xs text-slate-400">A thief could factory-reset this phone from Settings. To block that, open the dashboard → <b>Add a device → Android → Maximum</b>. It works on a new or reset phone by QR code, or on this phone with a computer (adb).</p>}
      {owner && <button className="text-xs text-red-400" onClick={() => setAsk(true)}>Remove maximum protection…</button>}
      {ask && <PinSheet mode="release" onClose={() => setAsk(false)} done={() => setAsk(false)} />}
    </div>
  );
}
