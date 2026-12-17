import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Battery, BatteryCharging, Bell, BellOff, Camera, Crosshair, Lock, LockOpen, Siren, Settings2, ShieldAlert, Trash2, Wifi, WifiOff, AlertTriangle, RefreshCw, X } from 'lucide-react';
import Map from '../components/Map';
import AddDevice from './AddDevice';
import { api, friendly } from '../lib/supabase';
import { useStore } from '../store';
import { lookupAddress } from '../lib/address';
import { licence, licenceBadge, PAID_KINDS } from '../lib/licence';
import { LicenceCard, PaySheet } from './Billing';
import { ago, online, fmtTime, KIND, STATUS, eventText, ALERT_KINDS, PHOTO_REASON } from '../lib/format';

const RANGES = { off: 0, '24h': 24, '7d': 24 * 7 };
const PERM_LABEL = { location: 'Location permission', background: 'Location "Allow all the time"', overlay: 'Display over other apps (lock screen)', admin: 'Device admin (instant screen lock)', battery: 'Battery: unrestricted', gps_on: 'Location switched on', notifications: 'Notifications', sms: 'SMS (text commands)', phone: 'Phone (SIM-change alerts)', camera: 'Camera (thief photo)', trusted: 'A trusted number for alerts' };
const recentAlert = (d) => d.last_alert && Date.now() - new Date(d.last_alert.at).getTime() < 3 * 86400e3 ? d.last_alert : null;

export default function Devices({ refresh, error }) {
  const { devices, selected, select, history, loadedAt } = useStore();
  const dev = devices.find((d) => d.id === selected);
  const onSelect = useCallback((id) => select(id), [select]);
  const trail = dev && history[dev.id]?.range !== 'off' ? history[dev.id]?.points : null;

  return (
    <div className="h-full flex flex-col md:flex-row">
      <div className="h-[42vh] md:h-full md:flex-1 md:order-2 relative">
        <Map devices={devices} selected={selected} trail={trail} onSelect={onSelect} />
      </div>
      <div className="flex-1 md:flex-none md:w-[400px] md:order-1 overflow-y-auto border-r border-white/5">
        {error && <div className="m-3 rounded-xl bg-amber-500/10 text-amber-300 text-xs p-3">{error}{loadedAt && <> Last update {ago(loadedAt)}.</>}</div>}
        {dev ? <DevicePanel dev={dev} refresh={refresh} onBack={() => select(null)} /> : <DeviceList devices={devices} onSelect={onSelect} refresh={refresh} />}
      </div>
    </div>
  );
}

function DeviceList({ devices, onSelect, refresh }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="p-3 space-y-2">
      {adding && <AddDevice onClose={() => setAdding(false)} />}
      <div className="flex items-center justify-between px-1 py-2">
        <h2 className="font-bold text-lg">My devices</h2>
        <button className="btn-ghost px-3 py-2" onClick={refresh} aria-label="Refresh"><RefreshCw size={16} /></button>
      </div>
      {!devices.length && (
        <div className="card p-5 text-sm text-slate-300 space-y-2">
          <p className="font-semibold text-white">No devices yet</p>
          <p>Install the TrackLock Pro app on each phone, sign in with this same account, and tap <b>Protect this phone</b>. It will appear here.</p>
        </div>
      )}
      <TrialReminder devices={devices} onSelect={onSelect} />
      {devices.map((d) => <DeviceRow key={d.id} d={d} onClick={() => onSelect(d.id)} />)}
      <button className="btn-primary w-full mt-2" onClick={() => setAdding(true)}>+ Add a device</button>
    </div>
  );
}

function DeviceRow({ d, onClick }) {
  const live = online(d);
  const missing = Object.entries(d.status || {}).filter(([k, v]) => v === false && PERM_LABEL[k]).length;
  return (
    <button onClick={onClick} className="card w-full p-4 text-left hover:bg-ink-800 transition">
      <div className="flex items-center gap-3">
        <span className={`w-2.5 h-2.5 rounded-full ${d.lost_mode ? 'bg-red-500 animate-pulse' : live ? 'bg-emerald-400' : 'bg-slate-500'}`} />
        <div className="flex-1 min-w-0">
          <p className="font-semibold truncate">{d.name}</p>
          <p className="text-xs text-slate-400 truncate">{d.model || d.platform} · {live ? 'Online' : `Seen ${ago(d.last_seen)}`}</p>
        </div>
        {d.battery != null && <span className="text-xs text-slate-400">{d.battery}%</span>}
      </div>
      <div className="flex gap-2 mt-2 flex-wrap">
        {recentAlert(d) && <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-500 text-white">{eventText(recentAlert(d)).split('.')[0]} · {ago(recentAlert(d).at)}</span>}
        {d.lost_mode && <span className="text-[11px] px-2 py-0.5 rounded-full bg-red-500/15 text-red-300">Lost mode</span>}
        {d.locked && <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300">Locked</span>}
        {licenceBadge(d) && <span className={`text-[11px] px-2 py-0.5 rounded-full ${licenceBadge(d).cls}`}>{licenceBadge(d).text}</span>}
        {missing > 0 && <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300">{missing} protection{missing > 1 ? 's' : ''} off</span>}
      </div>
    </button>
  );
}

function DevicePanel({ dev, refresh, onBack }) {
  const { history, setHistory } = useStore();
  const [cmds, setCmds] = useState([]);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [lockOpen, setLockOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const range = history[dev.id]?.range || '24h';
  const live = online(dev);

  const loadCmds = useCallback(() => api.commands(dev.id).then(setCmds).catch(() => {}), [dev.id]);
  const loadHistory = useCallback(async (r) => {
    if (r === 'off') { setHistory(dev.id, r, []); return; }
    try { setHistory(dev.id, r, await api.history(dev.id, new Date(Date.now() - RANGES[r] * 3600e3))); } catch { /* keep saved trail */ }
  }, [dev.id, setHistory]);

  useEffect(() => { loadCmds(); loadHistory(range); }, [dev.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = cmds.some((c) => c.status === 'pending' || c.status === 'delivered');
  useEffect(() => {
    const t = setInterval(() => { loadCmds(); if (waiting) refresh(); }, waiting ? 5000 : 20000);
    return () => clearInterval(t);
  }, [loadCmds, waiting, refresh]);
  useEffect(() => { if (range !== 'off') loadHistory(range); }, [dev.last_fix_at]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(kind, payload) {
    if (PAID_KINDS.includes(kind) && licence(dev).kind === 'ended') { setPayOpen(true); return; }
    setBusy(kind); setMsg('');
    try {
      await api.command(dev.id, kind, payload);
      setMsg(dev.platform === 'ios' ? `${KIND[kind]} saved. It runs at the next check-in (the next time an app is opened on it).`
        : live ? `${KIND[kind]} sent.` : `${KIND[kind]} saved. It runs as soon as the device comes online.`);
      await Promise.all([loadCmds(), refresh()]);
    } catch (e) { setMsg(friendly(e)); }
    setBusy('');
  }

  const missing = Object.entries(dev.status || {}).filter(([k, v]) => v === false && PERM_LABEL[k]);
  const ios = dev.platform === 'ios';

  return (
    <div className="p-3 space-y-3">
      <div className="flex items-center gap-2">
        <button className="btn-ghost px-3 py-2" onClick={onBack} aria-label="Back"><ArrowLeft size={16} /></button>
        <div className="flex-1 min-w-0">
          <h2 className="font-bold text-lg truncate">{dev.name}</h2>
          <p className="text-xs text-slate-400 truncate">{dev.model || dev.platform}{dev.app_version ? ` · app ${dev.app_version}` : ''}</p>
        </div>
        <button className="btn-ghost px-3 py-2" onClick={() => setEditOpen(true)} aria-label="Settings"><Settings2 size={16} /></button>
      </div>

      <div className="card p-4 grid grid-cols-2 gap-3 text-sm">
        <Stat icon={live ? <Wifi size={15} className="text-emerald-400" /> : <WifiOff size={15} className="text-slate-500" />} label={live ? 'Online' : 'Offline'} value={`Seen ${ago(dev.last_seen)}`} />
        <Stat icon={dev.charging ? <BatteryCharging size={15} className="text-emerald-400" /> : <Battery size={15} />} label="Battery" value={dev.battery != null ? `${dev.battery}%${dev.charging ? ' charging' : ''}` : '—'} />
        <Stat icon={<Crosshair size={15} />} label="Location" value={dev.fix_at ? ago(dev.fix_at) : 'none yet'} sub={dev.acc ? `± ${Math.round(dev.acc)} m` : ''} />
        <Stat icon={<Lock size={15} />} label="Screen" value={dev.locked ? 'Locked by you' : 'Normal'} sub={dev.alarm_on ? 'Alarm ringing' : ''} />
        <div className="col-span-2 text-xs border-t border-white/5 pt-2">
          {ios
            ? <span className="text-slate-400">Checks in through Apple Shortcuts. Lock and reset protection: Apple Find My (Activation Lock).</span>
            : dev.platform === 'windows' || dev.platform === 'mac'
            ? <span className="text-slate-400">Runs from start-up; removing it needs your TrackLock PIN.</span>
            : dev.status?.owner
            ? <span className="text-emerald-300">Maximum protection: factory reset and uninstall are blocked</span>
            : <span className="text-slate-400">Standard protection. Factory reset is still possible from Settings.</span>}
        </div>
      </div>

      <LicenceCard dev={dev} onPay={() => setPayOpen(true)} />
      {payOpen && <PaySheet dev={dev} onClose={() => setPayOpen(false)} onDone={refresh} />}
      {dev.lat != null && <WhereNow dev={dev} />}

      {recentAlert(dev) && (
        <div className="rounded-xl bg-red-500/15 border border-red-500/30 p-3 text-xs text-red-200">
          <p className="font-semibold flex items-center gap-1.5"><ShieldAlert size={14} /> {ago(recentAlert(dev).at)}</p>
          <p className="mt-1">{eventText(recentAlert(dev))}</p>
        </div>
      )}

      {missing.length > 0 && (
        <div className="rounded-xl bg-amber-500/10 p-3 text-xs text-amber-200">
          <p className="font-semibold flex items-center gap-1.5"><AlertTriangle size={14} /> Not fully protected</p>
          <p className="mt-1">Open TrackLock on this device and switch on: {missing.map(([k]) => PERM_LABEL[k]).join(', ')}.</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        <Action icon={<Crosshair size={18} />} label="Locate now" onClick={() => send('locate')} busy={busy === 'locate'} />
        {dev.alarm_on
          ? <Action icon={<BellOff size={18} />} label="Stop alarm" onClick={() => send('stop_alarm')} busy={busy === 'stop_alarm'} />
          : <Action icon={<Bell size={18} />} label="Play alarm" onClick={() => send('alarm', { seconds: 120 })} busy={busy === 'alarm'} />}
        {ios
          ? <a href="https://www.icloud.com/find" target="_blank" rel="noreferrer" className="btn flex-col py-4 bg-amber-500/15 text-amber-200"><Lock size={18} /><span className="text-xs">Lock in Find My</span></a>
          : dev.locked
          ? <Action icon={<LockOpen size={18} />} label="Unlock" onClick={() => send('unlock')} busy={busy === 'unlock'} />
          : <Action icon={<Lock size={18} />} label="Lock" tone="warn" onClick={() => (licence(dev).kind === 'ended' ? setPayOpen(true) : setLockOpen(true))} busy={busy === 'lock'} />}
        <Action icon={<Siren size={18} />} label={dev.lost_mode ? 'Found it' : 'Mark as lost'} tone={dev.lost_mode ? '' : 'danger'} onClick={() => send(dev.lost_mode ? 'lost_off' : 'lost_on')} busy={busy.startsWith('lost')} />
        {!ios && <button onClick={() => send('photo')} disabled={busy === 'photo'} className="btn col-span-2 bg-ink-800 hover:bg-ink-700 text-white"><Camera size={16} />{busy === 'photo' ? 'Sending…' : 'Take photo with front camera'}</button>}
      </div>
      {dev.lost_mode && <p className="text-xs text-red-300 px-1">{ios ? 'Lost mode: your message and number show on it at every check-in. Also mark it lost in Find My.' : 'Lost mode: the device reports its location every 30 seconds.'}</p>}
      {msg && <p className="text-xs text-slate-300 px-1">{msg}</p>}

      <div className="card p-4">
        <div className="flex items-center justify-between">
          <p className="font-semibold text-sm">Where it has been</p>
          <div className="flex gap-1">
            {Object.keys(RANGES).map((r) => (
              <button key={r} onClick={() => loadHistory(r)} className={`text-xs px-2.5 py-1 rounded-lg ${range === r ? 'bg-brand-600 text-white' : 'bg-white/5 text-slate-300'}`}>{r === 'off' ? 'Hide' : r}</button>
            ))}
          </div>
        </div>
        {range !== 'off' && <p className="text-xs text-slate-400 mt-2">{history[dev.id]?.points?.length || 0} points on the map{history[dev.id]?.points?.length ? `, from ${fmtTime(history[dev.id].points[0].at)}` : ''}.</p>}
      </div>

      <AlertsAndPhotos dev={dev} />

      <div className="card p-4">
        <p className="font-semibold text-sm mb-2">Recent commands</p>
        {!cmds.length && <p className="text-xs text-slate-500">None yet.</p>}
        <ul className="space-y-1.5">
          {cmds.slice(0, 8).map((c) => (
            <li key={c.id} className="flex justify-between text-xs gap-2">
              <span>{KIND[c.kind]} <span className="text-slate-500">· {ago(c.created_at)}</span></span>
              <span className={c.status === 'done' ? 'text-emerald-400' : c.status === 'failed' ? 'text-red-400' : 'text-slate-400'} title={c.result ? JSON.stringify(c.result) : ''}>
                {STATUS[c.status]}{c.status === 'failed' && c.result?.error ? `: ${c.result.error}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {lockOpen && <LockDialog dev={dev} onClose={() => setLockOpen(false)} onLock={(p) => { setLockOpen(false); send('lock', p); }} />}
      {editOpen && <EditDialog dev={dev} onClose={() => setEditOpen(false)} refresh={refresh} onRemoved={onBack} />}
    </div>
  );
}

function Stat({ icon, label, value, sub }) {
  return (
    <div>
      <p className="text-xs text-slate-400 flex items-center gap-1.5">{icon}{label}</p>
      <p className="font-semibold mt-0.5">{value}</p>
      {sub && <p className="text-[11px] text-slate-500">{sub}</p>}
    </div>
  );
}

function Action({ icon, label, onClick, busy, tone }) {
  const cls = tone === 'danger' ? 'bg-red-600/90 hover:bg-red-500 text-white' : tone === 'warn' ? 'bg-amber-500/90 hover:bg-amber-400 text-ink-950' : 'bg-ink-800 hover:bg-ink-700 text-white';
  return (
    <button onClick={onClick} disabled={busy} className={`btn flex-col py-4 ${cls}`}>
      {icon}<span>{busy ? 'Sending…' : label}</span>
    </button>
  );
}

function Sheet({ title, children, onClose }) {
  return (
    <div className="fixed inset-0 z-[2000] bg-black/60 flex items-end md:items-center justify-center" onClick={onClose}>
      <div className="w-full md:max-w-md bg-ink-900 rounded-t-3xl md:rounded-3xl p-5 space-y-4 animate-slide-up" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold text-lg">{title}</h3>
        {children}
      </div>
    </div>
  );
}

function LockDialog({ dev, onClose, onLock }) {
  const [message, setMessage] = useState(dev.lock_message);
  const [phone, setPhone] = useState(dev.contact_phone);
  return (
    <Sheet title={`Lock ${dev.name}`} onClose={onClose}>
      <p className="text-sm text-slate-400">The device shows this message full-screen until you press Unlock here or type your TrackLock PIN on it.</p>
      <div><label className="label">Message on the screen</label><textarea className="input" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} /></div>
      <div><label className="label">Phone number to call</label><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" /></div>
      <div className="flex gap-2"><button className="btn-ghost flex-1" onClick={onClose}>Cancel</button><button className="btn bg-amber-500 text-ink-950 flex-1" onClick={() => onLock({ message, phone })}>Lock now</button></div>
    </Sheet>
  );
}

function EditDialog({ dev, onClose, refresh, onRemoved }) {
  const [name, setName] = useState(dev.name);
  const [message, setMessage] = useState(dev.lock_message);
  const [phone, setPhone] = useState(dev.contact_phone);
  const [err, setErr] = useState('');
  const [confirm, setConfirm] = useState(false);
  async function save() {
    try { await api.update(dev.id, name, message, phone); await refresh(); onClose(); } catch (e) { setErr(friendly(e)); }
  }
  async function remove() {
    try { await api.remove(dev.id); await refresh(); onClose(); onRemoved(); } catch (e) { setErr(friendly(e)); }
  }
  return (
    <Sheet title="Device settings" onClose={onClose}>
      <div><label className="label">Name</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div><label className="label">Default lock message</label><textarea className="input" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} /></div>
      <div><label className="label">Phone number to call</label><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" /></div>
      {err && <p className="text-sm text-red-400">{err}</p>}
      <div className="flex gap-2"><button className="btn-ghost flex-1" onClick={onClose}>Cancel</button><button className="btn-primary flex-1" onClick={save}>Save</button></div>
      <div className="pt-2 border-t border-white/5">
        {confirm
          ? <div className="space-y-2"><p className="text-xs text-red-300">This deletes the device and its whole location history. The phone stops reporting until it is set up again.</p><button className="btn-danger w-full" onClick={remove}><Trash2 size={16} /> Yes, remove {dev.name}</button></div>
          : <button className="text-sm text-red-400" onClick={() => setConfirm(true)}>Remove this device…</button>}
      </div>
    </Sheet>
  );
}

function AlertsAndPhotos({ dev }) {
  const [events, setEvents] = useState([]);
  const [photos, setPhotos] = useState([]);
  const [imgs, setImgs] = useState({});
  const [open, setOpen] = useState(null);
  const load = useCallback(() => {
    api.events(dev.id).then(setEvents).catch(() => {});
    api.photos(dev.id).then(setPhotos).catch(() => {});
  }, [dev.id]);
  useEffect(() => { load(); }, [load, dev.photos, dev.last_alert?.at]);
  useEffect(() => {
    for (const p of photos.slice(0, 8)) {
      if (imgs[p.id]) continue;
      api.photo(p.id).then((b64) => setImgs((m) => ({ ...m, [p.id]: `data:image/jpeg;base64,${b64}` }))).catch(() => {});
    }
  }, [photos]); // eslint-disable-line react-hooks/exhaustive-deps
  const alerts = events.filter((e) => ALERT_KINDS.includes(e.kind) || e.kind === 'sms_command').slice(0, 10);

  async function del(p) {
    await api.deletePhoto(p.id).catch(() => {});
    setOpen(null);
    load();
  }

  return (
    <div className="card p-4 space-y-3">
      <p className="font-semibold text-sm">Alerts & photos</p>
      {photos.length > 0 && (
        <div className="grid grid-cols-4 gap-2">
          {photos.slice(0, 8).map((p) => (
            <button key={p.id} onClick={() => setOpen(p)} className="aspect-square rounded-lg overflow-hidden bg-ink-800" title={`${PHOTO_REASON[p.reason] || p.reason} · ${fmtTime(p.at)}`}>
              {imgs[p.id] ? <img src={imgs[p.id]} alt="" className="w-full h-full object-cover" /> : <Camera size={16} className="m-auto text-slate-600" />}
            </button>
          ))}
        </div>
      )}
      {!alerts.length && !photos.length && <p className="text-xs text-slate-500">Nothing yet. SIM changes, wrong PINs and photos of whoever is trying show up here.</p>}
      <ul className="space-y-2">
        {alerts.map((e) => (
          <li key={e.id} className="text-xs flex gap-2">
            <span className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${ALERT_KINDS.includes(e.kind) ? 'bg-red-400' : 'bg-slate-500'}`} />
            <span><span className="text-slate-200">{eventText(e)}</span> <span className="text-slate-500">· {fmtTime(e.at)}</span></span>
          </li>
        ))}
      </ul>
      {open && (
        <div className="fixed inset-0 z-[2000] bg-black/80 flex items-center justify-center p-4" onClick={() => setOpen(null)}>
          <div className="max-w-md w-full space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex justify-between items-center"><p className="text-sm font-semibold">{PHOTO_REASON[open.reason] || open.reason} · {fmtTime(open.at)}</p><button onClick={() => setOpen(null)} aria-label="Close"><X /></button></div>
            {imgs[open.id] && <img src={imgs[open.id]} alt="" className="w-full rounded-xl" />}
            <div className="flex gap-2">
              {imgs[open.id] && <a className="btn-ghost flex-1" href={imgs[open.id]} download={`tracklock-${open.at}.jpg`}>Save</a>}
              {open.lat != null && <a className="btn-ghost flex-1" target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${open.lat},${open.lng}`}>Where</a>}
              <button className="btn-danger flex-1" onClick={() => del(open)}><Trash2 size={14} /> Delete</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Where the device is in words: area / street and, when known, the GhanaPostGPS digital address of the nearest building. */
function WhereNow({ dev }) {
  const [addr, setAddr] = useState(null);
  useEffect(() => {
    let live = true;
    setAddr(null);
    lookupAddress(dev.lat, dev.lng).then((a) => { if (live) setAddr(a); });
    return () => { live = false; };
  }, [dev.lat, dev.lng]);
  const rough = dev.acc && dev.acc > 300;
  return (
    <div className="card p-3 text-xs space-y-1" data-testid="where-now">
      {addr?.code && (
        <p className="flex items-center gap-2"><span className="text-slate-400">Ghana Post GPS</span>
          <button className="font-mono font-bold text-sm text-brand-300" onClick={() => navigator.clipboard?.writeText(addr.code)} title="Copy">{addr.code}</button>
          <span className="text-slate-500">{rough ? '(area only: rough location)' : '(nearest address)'}</span></p>
      )}
      <p className="text-slate-300">{addr?.place || (addr === null ? 'Finding the address…' : '')}</p>
      <p className="text-slate-500">{dev.lat.toFixed(5)}, {dev.lng.toFixed(5)}{dev.acc ? ` · accurate to ± ${Math.round(dev.acc)} m` : ''}{rough ? ' (rough: network/internet guess)' : ''}</p>
      <a className="block text-brand-400 pt-1" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${dev.lat},${dev.lng}`}>Directions in Google Maps →</a>
    </div>
  );
}

/** Reminder at the top of the list when a free trial ends within 3 days (or has ended). */
function TrialReminder({ devices, onSelect }) {
  const soon = devices.filter((d) => { const l = licence(d); return (l.kind === 'trial' && l.soon) || l.kind === 'ended'; });
  if (!soon.length) return null;
  const ended = soon.filter((d) => licence(d).kind === 'ended');
  return (
    <button onClick={() => onSelect(soon[0].id)} className="w-full text-left rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200" data-testid="trial-reminder">
      <b className="text-white">{ended.length ? `Free trial ended for ${ended.map((d) => d.name).join(', ')}.` : `Free trial ends soon for ${soon.map((d) => d.name).join(', ')}.`}</b>{' '}
      Tracking keeps working; pay once per device to keep lock, alarm and photo. Tap to pay.
    </button>
  );
}
