import { AppLock } from './screens/AppLock';
import { useCallback, useEffect, useState } from 'react';
import { Map as MapIcon, ShieldCheck, LogOut, Crown, UserRound } from 'lucide-react';
import { supabase, api, friendly } from './lib/supabase';
import { useStore } from './store';
import { isNative } from './native/agent';
import { clearSaved } from './lib/idbStorage';
import Login from './screens/Login';
import Devices from './screens/Devices';
import ThisPhone from './screens/ThisPhone';
import Admin from './screens/Admin';
import UpdateGate from './screens/UpdateGate';
import Account from './screens/Account';

export default function App() {
  const [session, setSession] = useState(undefined);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  if (session === undefined) return null;
  return (
    <UpdateGate>
      <AppLock user={session ? { id: session.user.id } : null} appName="TrackLock Pro" color="#0b1220" secret="password" onSignOut={async () => { await supabase.auth.signOut(); useStore.getState().reset(); clearSaved((k) => k === 'tracklock-live'); }}>
        {session ? <Home session={session} /> : <Login />}
      </AppLock>
    </UpdateGate>
  );
}

function Home({ session }) {
  const setDevices = useStore((s) => s.setDevices);
  const [tab, setTab] = useState('devices');
  const [error, setError] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [account, setAccount] = useState(false);
  useEffect(() => { api.billing().then((b) => setIsAdmin(!!b?.is_admin)).catch(() => {}); }, []);

  const refresh = useCallback(async () => {
    try { setDevices(await api.devices()); setError(''); } catch (e) { setError(friendly(e)); }
  }, [setDevices]);

  useEffect(() => {
    refresh();
    const t = setInterval(() => document.visibilityState === 'visible' && refresh(), 15000);
    window.addEventListener('online', refresh);
    return () => { clearInterval(t); window.removeEventListener('online', refresh); };
  }, [refresh]);

  async function signOut() {
    if (isNative && !confirm('Sign out? Protection on this phone keeps running.')) return;
    await supabase.auth.signOut();
    useStore.getState().reset();
    clearSaved((k) => k === 'tracklock-live');
  }

  return (
    <div className="h-full flex flex-col">
      <header className="flex items-center gap-3 px-4 py-3 border-b border-white/5 bg-ink-950" style={{ paddingTop: 'max(.75rem, env(safe-area-inset-top))' }}>
        <img src="./icon.svg" alt="" className="w-8 h-8 rounded-xl" />
        <div className="flex-1 min-w-0">
          <p className="font-bold leading-tight">TrackLock Pro</p>
          <p className="text-[11px] text-slate-500 truncate">{session.user.email}</p>
        </div>
        {isAdmin && <button className={`btn-ghost px-3 py-2 ${tab === 'admin' ? 'text-brand-300' : ''}`} onClick={() => setTab(tab === 'admin' ? 'devices' : 'admin')} aria-label="Admin"><Crown size={16} /></button>}
        <button className="btn-ghost px-3 py-2" onClick={() => setAccount(true)} aria-label="Account"><UserRound size={16} /></button>
        <button className="btn-ghost px-3 py-2" onClick={signOut} aria-label="Sign out"><LogOut size={16} /></button>
      </header>
      {account && <Account email={session.user.email} userId={session.user.id} onClose={() => setAccount(false)} onDeleted={refresh} />}
      <main className="flex-1 min-h-0 overflow-y-auto">
        {tab === 'admin' ? <Admin /> : tab === 'devices' ? <Devices refresh={refresh} error={error} /> : <ThisPhone refresh={refresh} />}
      </main>
      {isNative && (
        <nav className="grid grid-cols-2 border-t border-white/5 bg-ink-950" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
          <Tab active={tab === 'devices'} onClick={() => setTab('devices')} icon={<MapIcon size={20} />} label="My devices" />
          <Tab active={tab === 'phone'} onClick={() => setTab('phone')} icon={<ShieldCheck size={20} />} label="This phone" />
        </nav>
      )}
    </div>
  );
}

function Tab({ active, onClick, icon, label }) {
  return (
    <button onClick={onClick} className={`flex flex-col items-center gap-0.5 py-2.5 text-xs font-semibold ${active ? 'text-brand-400' : 'text-slate-500'}`}>
      {icon}{label}
    </button>
  );
}
