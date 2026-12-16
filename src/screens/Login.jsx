import { useState } from 'react';
import { supabase, friendly } from '../lib/supabase';

export default function Login() {
  const [mode, setMode] = useState('in');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function submit(e) {
    e.preventDefault();
    setBusy(true); setErr('');
    const fn = mode === 'in' ? supabase.auth.signInWithPassword : supabase.auth.signUp;
    const { error } = await fn.call(supabase.auth, { email: email.trim().toLowerCase(), password: pw });
    if (error) setErr(friendly(error));
    setBusy(false);
  }

  return (
    <div className="min-h-full flex items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4">
        <div className="text-center mb-6">
          <img src="./icon.svg" alt="" className="w-20 h-20 mx-auto rounded-3xl" />
          <h1 className="text-2xl font-bold mt-4">TrackLock Pro</h1>
          <p className="text-slate-400 text-sm mt-1">Find, track and lock all your devices</p>
        </div>
        <div><label className="label">Email</label><input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></div>
        <div><label className="label">Password</label><input className="input" type="password" required minLength={6} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete={mode === 'in' ? 'current-password' : 'new-password'} /></div>
        {err && <p className="text-sm text-red-400">{err}</p>}
        <button className="btn-primary w-full py-3" disabled={busy}>{busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : 'Create account'}</button>
        <button type="button" className="w-full text-sm text-brand-400" onClick={() => { setMode(mode === 'in' ? 'up' : 'in'); setErr(''); }}>
          {mode === 'in' ? 'New here? Create your owner account' : 'Already have an account? Sign in'}
        </button>
        <p className="text-xs text-slate-500 text-center pt-4">Use the same account on every device you want to protect.</p>
      </form>
    </div>
  );
}
