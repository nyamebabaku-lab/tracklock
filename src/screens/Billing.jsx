import { useEffect, useState } from 'react';
import { BadgeCheck, Clock, Copy, CreditCard } from 'lucide-react';
import { api, friendly } from '../lib/supabase';
import { licence } from '../lib/licence';

const cedi = (n) => `GH₵${Number(n || 0).toLocaleString('en-GH', { maximumFractionDigits: 2 })}`;
export const payRef = (d) => `TL-${d.id.slice(0, 6).toUpperCase()}`;

/** Card on the device page while it isn't paid for: trial days left / ended / waiting for approval, with a Pay button. */
export function LicenceCard({ dev, onPay }) {
  const l = licence(dev);
  if (l.kind === 'paid') return null;
  const tone = l.kind === 'ended' ? 'bg-red-500/10 border-red-500/30 text-red-200' : l.kind === 'pending' ? 'bg-sky-500/10 border-sky-500/30 text-sky-200'
    : l.soon ? 'bg-amber-500/10 border-amber-500/30 text-amber-200' : 'bg-white/5 border-white/10 text-slate-300';
  return (
    <div className={`rounded-xl border p-3 text-xs space-y-2 ${tone}`} data-testid="licence-card">
      {l.kind === 'trial' && <p><b className="text-white">Free trial: {l.days === 0 ? 'ends today' : `${l.days} day${l.days === 1 ? '' : 's'} left`}.</b> After it ends, tracking keeps working; lock, alarm and photo need a one-time payment for this device.</p>}
      {l.kind === 'ended' && <p><b className="text-white">Free trial ended.</b> You can still see where it is. Pay once to switch lock, alarm, photo and SMS lock back on for this device: it's yours for life.</p>}
      {l.kind === 'pending' && <p className="flex gap-1.5"><Clock size={14} className="shrink-0" /> <span><b className="text-white">Payment received, being checked.</b> Usually within a few hours. Everything switches on as soon as it's approved.</span></p>}
      {l.kind !== 'pending' && <button className="btn-primary w-full py-2" onClick={onPay}><CreditCard size={15} /> Pay once for this device</button>}
    </div>
  );
}

/** Pay by Mobile Money: send to the number shown, then enter the transaction ID from the SMS. Admin approves. */
export function PaySheet({ dev, onClose, onDone }) {
  const [b, setB] = useState(null);
  const [ref, setRef] = useState('');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.billing().then(setB).catch((e) => setErr(friendly(e))); }, []);

  async function submit() {
    setBusy(true); setErr('');
    try { await api.payMomo(dev.id, ref.trim(), phone.trim()); await onDone(); onClose(); } catch (e) { setErr(friendly(e)); }
    setBusy(false);
  }
  const copy = (t) => navigator.clipboard?.writeText(t);

  return (
    <div className="fixed inset-0 z-[2000] bg-black/60 flex items-end md:items-center justify-center" onClick={onClose}>
      <div className="w-full md:max-w-md bg-ink-900 rounded-t-3xl md:rounded-3xl p-5 space-y-4 animate-slide-up max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()} data-testid="pay-sheet">
        <div>
          <h3 className="font-bold text-lg">Pay for {dev.name}</h3>
          <p className="text-xs text-slate-400">One-time payment. No monthly fees. Lock, alarm, photo and SMS commands stay on for this device for life.</p>
        </div>
        {!b && !err && <p className="text-sm text-slate-400">Loading…</p>}
        {b && !b.momo_number && <p className="text-sm text-amber-300">Mobile Money payment details are being set up. Please try again later{b.support_phone ? ` or call ${b.support_phone}` : ''}.</p>}
        {b && b.momo_number && (
          <>
            <div className="text-center rounded-2xl bg-brand-600/15 p-4">
              <p className="text-xs text-slate-400">Amount</p>
              <p className="text-3xl font-extrabold text-white">{cedi(b.price_ghs)}</p>
            </div>
            <ol className="text-sm space-y-3">
              <li><b>1.</b> Send {cedi(b.price_ghs)} by {b.momo_network} to:
                <button onClick={() => copy(b.momo_number)} className="mt-1 w-full flex items-center justify-between rounded-xl bg-ink-800 px-3 py-2">
                  <span><span className="font-mono font-bold text-lg">{b.momo_number}</span><br /><span className="text-xs text-slate-400">{b.momo_name}</span></span><Copy size={15} className="text-slate-400" />
                </button>
              </li>
              <li><b>2.</b> Use this as the reference:
                <button onClick={() => copy(payRef(dev))} className="mt-1 w-full flex items-center justify-between rounded-xl bg-ink-800 px-3 py-2 font-mono font-bold">{payRef(dev)}<Copy size={15} className="text-slate-400" /></button>
              </li>
              <li><b>3.</b> Enter the <b>Transaction ID</b> from the MoMo SMS you receive:
                <input className="input mt-1 font-mono" placeholder="e.g. 51234567890" value={ref} onChange={(e) => setRef(e.target.value)} />
                <input className="input mt-2" placeholder="Number you paid from (optional)" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
              </li>
            </ol>
            <button className="btn-primary w-full" disabled={busy || ref.trim().length < 6} onClick={submit}><BadgeCheck size={16} /> {busy ? 'Sending…' : 'I have paid'}</button>
          </>
        )}
        {err && <p className="text-sm text-red-300">{err}</p>}
        <button className="btn-ghost w-full" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
