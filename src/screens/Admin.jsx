import { useCallback, useEffect, useState } from 'react';
import { Check, X, Search, Gift, CalendarPlus, Ban, RefreshCw, KeyRound, Download } from 'lucide-react';
import { api, friendly } from '../lib/supabase';
import { ago } from '../lib/format';

const cedi = (n) => `GH₵${Number(n || 0).toLocaleString('en-GH', { maximumFractionDigits: 2 })}`;

/** Owner's admin: approve MoMo payments, manage customers' licences, set price / trial / MoMo number. */
export default function Admin() {
  const [tab, setTab] = useState('payments');
  const [ov, setOv] = useState(null);
  const [err, setErr] = useState('');
  const loadOv = useCallback(() => api.admin.overview().then(setOv).catch((e) => setErr(friendly(e))), []);
  useEffect(() => { loadOv(); }, [loadOv]);

  return (
    <div className="p-3 space-y-3 max-w-3xl mx-auto" data-testid="admin">
      <div className="flex items-center justify-between px-1 pt-2">
        <h2 className="font-bold text-lg">Admin</h2>
        <button className="btn-ghost px-3 py-2" onClick={loadOv} aria-label="Refresh"><RefreshCw size={16} /></button>
      </div>
      {err && <p className="text-sm text-red-300">{err}</p>}
      {ov && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          <Kpi label="To approve" value={ov.pending_payments} hot={ov.pending_payments > 0} />
          <Kpi label="Revenue" value={cedi(ov.revenue_ghs)} sub={`${cedi(ov.revenue_30d_ghs)} last 30 days`} />
          <Kpi label="Customers" value={ov.customers} sub={`${ov.devices} devices`} />
          <Kpi label="Paid · trial · ended" value={`${ov.paid} · ${ov.in_trial} · ${ov.trial_ended}`} />
        </div>
      )}
      <div className="flex gap-1 bg-white/5 rounded-xl p-1">
        {[['payments', 'Payments'], ['resets', 'Passwords'], ['customers', 'Customers'], ['settings', 'Settings']].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`flex-1 text-sm py-2 rounded-lg font-semibold ${tab === k ? 'bg-brand-600 text-white' : 'text-slate-300'}`}>{l}</button>
        ))}
      </div>
      {tab === 'payments' && <Payments onChange={loadOv} />}
      {tab === 'resets' && <Resets />}
      {tab === 'customers' && <Customers onChange={loadOv} />}
      {tab === 'settings' && ov && <><SettingsForm initial={ov.settings} onSaved={loadOv} /><UpdatePolicy initial={ov.settings} onSaved={loadOv} /></>}
    </div>
  );
}

function Kpi({ label, value, sub, hot }) {
  return (
    <div className={`card p-3 ${hot ? 'border-amber-500/40' : ''}`}>
      <p className="text-[11px] text-slate-400">{label}</p>
      <p className={`text-xl font-extrabold ${hot ? 'text-amber-300' : 'text-white'}`}>{value}</p>
      {sub && <p className="text-[11px] text-slate-500">{sub}</p>}
    </div>
  );
}

function Payments({ onChange }) {
  const [status, setStatus] = useState('pending');
  const [rows, setRows] = useState(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api.admin.payments(status).then(setRows).catch((e) => setMsg(friendly(e))), [status]);
  useEffect(() => { load(); }, [load]);

  async function decide(p, approve) {
    const note = approve ? '' : prompt('Reason for declining (the customer sees this):', 'Transaction ID not found') ?? null;
    if (note === null) return;
    if (approve && !confirm(`Approve ${cedi(p.amount)} from ${p.email} (MoMo ID ${p.reference})?\n\nCheck your MoMo statement first: did this transaction arrive?`)) return;
    try { await api.admin.decide(p.id, approve, note); setMsg(approve ? `Approved: ${p.device_name} is now fully on.` : 'Declined.'); load(); onChange(); } catch (e) { setMsg(friendly(e)); }
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-1 text-xs">
        {['pending', 'approved', 'declined', 'all'].map((s) => (
          <button key={s} onClick={() => setStatus(s)} className={`px-2.5 py-1 rounded-lg capitalize ${status === s ? 'bg-white/15 text-white' : 'bg-white/5 text-slate-400'}`}>{s}</button>
        ))}
      </div>
      {msg && <p className="text-xs text-slate-300">{msg}</p>}
      {rows && !rows.length && <p className="card p-4 text-sm text-slate-400">Nothing here.</p>}
      {rows?.map((p) => (
        <div key={p.id} className="card p-3 text-sm" data-testid="payment-row">
          <div className="flex justify-between gap-2">
            <div className="min-w-0">
              <p className="font-semibold truncate">{p.device_name || 'device removed'} · {cedi(p.amount)}</p>
              <p className="text-xs text-slate-400 truncate">{p.email}</p>
              <p className="text-xs mt-1">{p.method === 'admin' ? 'Given free by admin' : <>MoMo ID <span className="font-mono font-bold">{p.reference}</span>{p.payer_phone && <> · from {p.payer_phone}</>}</>}</p>
              <p className="text-[11px] text-slate-500">{ago(p.created_at)}{p.note && ` · ${p.note}`}</p>
            </div>
            {p.status === 'pending' ? (
              <div className="flex flex-col gap-1.5 shrink-0">
                <button className="btn bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-xs" onClick={() => decide(p, true)}><Check size={14} /> Approve</button>
                <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => decide(p, false)}><X size={14} /> Decline</button>
              </div>
            ) : <span className={`text-xs capitalize ${p.status === 'approved' ? 'text-emerald-400' : 'text-red-400'}`}>{p.status}</span>}
          </div>
        </div>
      ))}
    </div>
  );
}

function Customers({ onChange }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState(null);
  const [msg, setMsg] = useState('');
  const load = useCallback((s) => api.admin.customers(s).then(setRows).catch((e) => setMsg(friendly(e))), []);
  useEffect(() => { load(''); }, [load]);

  async function act(d, action) {
    let days = 14, note = '';
    if (action === 'extend') { const v = prompt(`Extend the free trial of ${d.name} by how many days?`, '7'); if (!v) return; days = parseInt(v, 10) || 7; }
    if (action === 'grant') { const v = prompt(`Switch ${d.name} fully on without MoMo (e.g. paid cash, gift). Note:`, 'paid cash'); if (v === null) return; note = v; }
    if (action === 'revoke' && !confirm(`Take the licence away from ${d.name}? Lock, alarm and photo stop on it.`)) return;
    try { await api.admin.licence(d.id, action, days, note); setMsg('Done.'); load(q); onChange(); } catch (e) { setMsg(friendly(e)); }
  }

  return (
    <div className="space-y-2">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); load(q); }}>
        <input className="input" placeholder="Search email or device name" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn-ghost px-3"><Search size={16} /></button>
      </form>
      {msg && <p className="text-xs text-slate-300">{msg}</p>}
      {rows && !rows.length && <p className="card p-4 text-sm text-slate-400">No customers yet.</p>}
      {rows?.map((c) => (
        <div key={c.owner} className="card p-3 text-sm space-y-2">
          <p className="font-semibold truncate">{c.email}{c.admin && <span className="ml-2 text-[11px] text-brand-300">admin</span>}</p>
          <p className="text-[11px] text-slate-500">Joined {ago(c.joined)}</p>
          {c.devices.map((d) => (
            <div key={d.id} className="flex items-center gap-2 rounded-xl bg-white/5 px-3 py-2">
              <div className="flex-1 min-w-0">
                <p className="text-sm truncate">{d.name} <span className="text-xs text-slate-500">{d.platform}</span></p>
                <p className="text-[11px] text-slate-400">
                  {d.paid_at ? <span className="text-emerald-400">Paid {ago(d.paid_at)}{d.note && ` · ${d.note}`}</span>
                    : d.licensed ? `Trial until ${new Date(d.trial_until).toLocaleDateString()}` : <span className="text-red-300">Trial ended</span>}
                  {d.last_seen && ` · seen ${ago(d.last_seen)}`}
                </p>
              </div>
              {!d.paid_at && <button title="Extend trial" className="btn-ghost p-2" onClick={() => act(d, 'extend')}><CalendarPlus size={15} /></button>}
              {!d.paid_at && <button title="Switch on without MoMo" className="btn-ghost p-2" onClick={() => act(d, 'grant')}><Gift size={15} /></button>}
              {d.paid_at && !c.admin && <button title="Take licence away" className="btn-ghost p-2" onClick={() => act(d, 'revoke')}><Ban size={15} /></button>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function SettingsForm({ initial, onSaved }) {
  const [s, setS] = useState(initial);
  const [msg, setMsg] = useState('');
  const set = (k) => (e) => setS({ ...s, [k]: e.target.value });
  async function save(e) {
    e.preventDefault();
    try { await api.admin.settings({ ...s, price_ghs: Number(s.price_ghs), trial_days: parseInt(s.trial_days, 10) }); setMsg('Saved.'); onSaved(); } catch (er) { setMsg(friendly(er)); }
  }
  return (
    <form className="card p-4 space-y-3 text-sm" onSubmit={save}>
      <div className="grid grid-cols-2 gap-3">
        <label>Price per device (GH₵)<input className="input mt-1" inputMode="decimal" value={s.price_ghs} onChange={set('price_ghs')} /></label>
        <label>Free trial (days)<input className="input mt-1" inputMode="numeric" value={s.trial_days} onChange={set('trial_days')} /></label>
      </div>
      <p className="font-semibold pt-1">Mobile Money customers pay to</p>
      <label>MoMo number<input className="input mt-1" inputMode="tel" placeholder="024xxxxxxx" value={s.momo_number} onChange={set('momo_number')} /></label>
      <label>Name on the MoMo account<input className="input mt-1" value={s.momo_name} onChange={set('momo_name')} /></label>
      <label>Network<select className="input mt-1" value={s.momo_network} onChange={set('momo_network')}>{['MTN MoMo', 'Telecel Cash', 'AirtelTigo Money'].map((n) => <option key={n}>{n}</option>)}</select></label>
      <label>Support phone (shown to customers)<input className="input mt-1" inputMode="tel" value={s.support_phone} onChange={set('support_phone')} /></label>
      <p className="text-xs text-slate-500">Paystack (automatic card/MoMo payments) can be switched on later once you have Paystack keys.</p>
      <button className="btn-primary w-full">Save</button>
      {msg && <p className="text-xs text-slate-300">{msg}</p>}
    </form>
  );
}

/** Forgot-password requests: call the customer on the number given, then set a temporary password. */
function Resets() {
  const [rows, setRows] = useState(null);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api.admin.resets().then(setRows).catch((e) => setMsg(friendly(e))), []);
  useEffect(() => { load(); }, [load]);
  async function setPw(r) {
    const tmp = 'TL-' + Math.random().toString(36).slice(2, 8);
    const pw = prompt(`Did you call ${r.phone} and confirm it's the owner of ${r.email}?\n\nTemporary password to give them (they should change it under Account):`, tmp);
    if (!pw) return;
    try { await api.admin.setPassword(r.id, pw); setMsg(`Done. Tell them: sign in with ${r.email} and password ${pw}`); load(); } catch (e) { setMsg(friendly(e)); }
  }
  async function decline(r) { if (!confirm(`Ignore this request from ${r.email}?`)) return; try { await api.admin.declineReset(r.id); load(); } catch (e) { setMsg(friendly(e)); } }
  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-400 px-1">Customers who forgot their password. <b>Always call the number first</b> and check they know their device names before you set a password.</p>
      {msg && <p className="text-sm text-emerald-300 card p-3">{msg}</p>}
      {rows && !rows.length && <p className="card p-4 text-sm text-slate-400">No requests.</p>}
      {rows?.map((r) => (
        <div key={r.id} className="card p-3 text-sm flex gap-2 justify-between" data-testid="reset-row">
          <div className="min-w-0">
            <p className="font-semibold truncate">{r.email}</p>
            <p className="text-xs">Call: <a className="text-brand-400 font-mono" href={`tel:${r.phone}`}>{r.phone}</a> · {ago(r.created_at)}</p>
            <p className="text-[11px] text-slate-400">{r.known ? `Devices: ${r.devices.join(', ')}` : 'No TrackLock devices on this email'}</p>
          </div>
          <div className="flex flex-col gap-1.5 shrink-0">
            {r.known && <button className="btn bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 text-xs" onClick={() => setPw(r)}><KeyRound size={14} /> Set password</button>}
            <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => decline(r)}><X size={14} /> Ignore</button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** Forced update: everyone below this Android version gets a full-screen "Update required". */
function UpdatePolicy({ initial, onSaved }) {
  const [latest, setLatest] = useState(null);
  const [msg, setMsg] = useState('');
  useEffect(() => {
    fetch('https://api.github.com/repos/nyamebabaku-lab/tracklock/releases/latest').then((r) => r.json())
      .then((r) => setLatest(parseInt((r.tag_name || '').split('.').pop(), 10) || null)).catch(() => {});
  }, []);
  async function save(code, note) {
    try { await api.admin.updatePolicy(code, note); setMsg(code ? `Everyone below 1.0.${code} must update now.` : 'Forced update switched off.'); onSaved(); } catch (e) { setMsg(friendly(e)); }
  }
  const min = initial.min_android_code || 0;
  return (
    <div className="card p-4 space-y-3 text-sm mt-3" data-testid="update-policy">
      <p className="font-semibold flex items-center gap-2"><Download size={15} /> App updates</p>
      <p className="text-xs text-slate-400">The Android app checks for new versions by itself. Phones with full protection install them automatically; others see an <b>Update</b> button. To make everyone update, require the latest version.</p>
      <p>Latest released: <b>{latest ? `1.0.${latest}` : '…'}</b> · Required now: <b>{min ? `1.0.${min}` : 'none'}</b></p>
      <div className="flex gap-2">
        <button className="btn-primary flex-1" disabled={!latest || latest === min} onClick={() => save(latest, 'This update has important fixes.')}>Require 1.0.{latest || '…'}</button>
        {min > 0 && <button className="btn-ghost" onClick={() => save(0, '')}>Switch off</button>}
      </div>
      {msg && <p className="text-xs text-slate-300">{msg}</p>}
    </div>
  );
}
