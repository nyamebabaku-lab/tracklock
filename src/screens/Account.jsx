import { AppLockSwitch } from './AppLock';
import { useEffect, useState } from 'react';
import { FileText, KeyRound, Shield, Trash2, X } from 'lucide-react';
import { supabase, friendly, api } from '../lib/supabase';
import { isNative, TrackLock } from '../native/agent';

const BASE = 'https://nyamebabaku-lab.github.io/tracklock/';

/** Account: change password, privacy policy + terms, delete my TrackLock data, app version. */
export default function Account({ email, userId, onClose, onDeleted }) {
  const [pw, setPw] = useState(''), [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState(''), [err, setErr] = useState('');
  const [del, setDel] = useState(false), [confirmText, setConfirmText] = useState('');
  const [ver, setVer] = useState('');
  const [support, setSupport] = useState('');
  useEffect(() => { api.billing().then((b) => setSupport(b?.support_phone || '')).catch(() => {}); }, []);
  useEffect(() => { if (isNative) TrackLock.info().then((i) => setVer(i.version_name)).catch(() => {}); }, []);

  async function changePw(e) {
    e.preventDefault(); setMsg(''); setErr('');
    if (pw !== pw2) { setErr('The two passwords are not the same.'); return; }
    const { error } = await supabase.auth.updateUser({ password: pw });
    if (error) setErr(friendly(error)); else { setMsg('Password changed.'); setPw(''); setPw2(''); }
  }
  async function deleteData() {
    setErr('');
    const { data, error } = await supabase.rpc('tracklock_delete_my_data');
    if (error) { setErr(friendly(error)); return; }
    setMsg(`Deleted ${data} device${data === 1 ? '' : 's'} and all their locations, photos and alerts.`);
    setDel(false); setConfirmText(''); onDeleted?.();
  }

  return (
    <div className="fixed inset-0 z-[2000] bg-black/60 flex items-end md:items-center justify-center" onClick={onClose}>
      <div className="w-full md:max-w-md bg-ink-900 rounded-t-3xl md:rounded-3xl p-5 space-y-4 max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()} data-testid="account">
        <div className="flex items-center justify-between">
          <div><h3 className="font-bold text-lg">Account</h3><p className="text-xs text-slate-400">{email}{ver && ` · app ${ver}`}</p></div>
          <button className="btn-ghost p-2" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        <form className="card p-4 space-y-2" onSubmit={changePw}>
          <p className="font-semibold text-sm flex items-center gap-2"><KeyRound size={15} /> Change password</p>
          <input className="input" type="password" placeholder="New password" minLength={6} required value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
          <input className="input" type="password" placeholder="New password again" minLength={6} required value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
          <button className="btn-primary w-full">Save new password</button>
        </form>

        <AppLockSwitch user={userId ? { id: userId } : null} appName="TrackLock Pro" className="card" style={{ padding: '0 16px' }} />

        <div className="card p-4 space-y-2 text-sm">
          <a className="flex items-center gap-2 text-brand-400" href={`${BASE}privacy.html`} target="_blank" rel="noreferrer"><Shield size={15} /> Privacy policy</a>
          {support && <p className="text-slate-300">Support: <a className="text-brand-400 font-semibold" href={`tel:${support}`}>{support}</a></p>}
          <a className="flex items-center gap-2 text-brand-400" href={`${BASE}terms.html`} target="_blank" rel="noreferrer"><FileText size={15} /> Terms of use</a>
        </div>

        <div className="card p-4 space-y-2 text-sm">
          <p className="font-semibold flex items-center gap-2 text-red-300"><Trash2 size={15} /> Delete my TrackLock data</p>
          {!del ? (
            <button className="btn-ghost w-full text-red-300" onClick={() => setDel(true)}>Delete all my devices and their data…</button>
          ) : (
            <div className="space-y-2">
              <p className="text-xs text-red-200">This removes every device on this account with all its locations, photos, alerts and commands. It can't be undone. Devices stop being protected. Paid licences are lost. Type <b>DELETE</b> to confirm.</p>
              <input className="input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="DELETE" />
              <button className="btn-danger w-full" disabled={confirmText !== 'DELETE'} onClick={deleteData}>Delete everything</button>
            </div>
          )}
          <p className="text-[11px] text-slate-500">Your sign-in itself is kept (it may be used by other apps). To remove it completely, ask support.</p>
        </div>
        {msg && <p className="text-sm text-emerald-300">{msg}</p>}
        {err && <p className="text-sm text-red-300">{err}</p>}
      </div>
    </div>
  );
}
