import { useState } from 'react';
import { supabase, friendly } from '../lib/supabase';

const BASE = 'https://nyamebabaku-lab.github.io/tracklock/';

export default function Login() {
  const [mode, setMode] = useState('in'); // in | up | forgot | sent
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [phone, setPhone] = useState('');
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setErr('');
    if (mode === 'forgot') {
      const { error } = await supabase.rpc('tracklock_request_reset', { p_email: email.trim().toLowerCase(), p_phone: phone.trim(), p_note: '' });
      if (error) setErr(friendly(error)); else setMode('sent');
    } else {
      const fn = mode === 'in' ? supabase.auth.signInWithPassword : supabase.auth.signUp;
      const { error } = await fn.call(supabase.auth, { email: email.trim().toLowerCase(), password: pw });
      if (error) setErr(friendly(error));
    }
    setBusy(false);
  }
  const go = (m) => { setMode(m); setErr(''); };

  return (
    <div className="min-h-full flex items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4">
        <div className="text-center mb-6">
          <img src="./icon.svg" alt="" className="w-20 h-20 mx-auto rounded-3xl" />
          <h1 className="text-2xl font-bold mt-4">TrackLock Pro</h1>
          <p className="text-slate-400 text-sm mt-1">{mode === 'forgot' || mode === 'sent' ? 'Forgot your password?' : 'Find, track and lock all your devices'}</p>
        </div>

        {mode === 'sent' ? (
          <div className="card p-4 text-sm space-y-2" data-testid="reset-sent">
            <p className="font-semibold text-white">Request received.</p>
            <p className="text-slate-300">We'll call you on <b>{phone}</b> to confirm it's you, then give you a temporary password. Sign in with it and change it under <b>Account</b>.</p>
            <button type="button" className="btn-ghost w-full mt-2" onClick={() => go('in')}>Back to sign in</button>
          </div>
        ) : (
          <>
            <div><label className="label">Email</label><input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></div>
            {mode === 'forgot' ? (
              <div><label className="label">Phone number we can call</label><input className="input" type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="024 123 4567" /></div>
            ) : (
              <div><label className="label">Password</label><input className="input" type="password" required minLength={6} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete={mode === 'in' ? 'current-password' : 'new-password'} /></div>
            )}
            {mode === 'up' && (
              <label className="flex gap-2 items-start text-xs text-slate-300">
                <input type="checkbox" className="mt-0.5" checked={agree} onChange={(e) => setAgree(e.target.checked)} required />
                <span>I agree to the <a className="text-brand-400 underline" href={`${BASE}terms.html`} target="_blank" rel="noreferrer">Terms of use</a> and <a className="text-brand-400 underline" href={`${BASE}privacy.html`} target="_blank" rel="noreferrer">Privacy policy</a>, and I will only protect devices that are mine or that I'm allowed to track.</span>
              </label>
            )}
            {err && <p className="text-sm text-red-400">{err}</p>}
            <button className="btn-primary w-full py-3" disabled={busy || (mode === 'up' && !agree)}>
              {busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : 'Ask for a password reset'}
            </button>
            {mode === 'in' && <button type="button" className="w-full text-sm text-slate-400" onClick={() => go('forgot')}>Forgot password?</button>}
            <button type="button" className="w-full text-sm text-brand-400" onClick={() => go(mode === 'in' ? 'up' : 'in')}>
              {mode === 'in' ? 'New here? Create your owner account' : 'Back to sign in'}
            </button>
          </>
        )}
        <p className="text-xs text-slate-500 text-center pt-4">Use the same account on every device you want to protect.</p>
        <p className="text-[11px] text-slate-600 text-center"><a href={`${BASE}privacy.html`} target="_blank" rel="noreferrer">Privacy</a> · <a href={`${BASE}terms.html`} target="_blank" rel="noreferrer">Terms</a></p>
      </form>
    </div>
  );
}
