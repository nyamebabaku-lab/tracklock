import { useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { checkUpdate, installUpdate } from '../lib/updates';
import { isNative } from '../native/agent';

/**
 * Android app only: checks for a new version at start, every 6 hours and when the app comes back to the front.
 * Newer version → banner with Update. Below the admin's minimum → full screen "Update required" (protection keeps running).
 */
export default function UpdateGate({ children }) {
  const [u, setU] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!isNative) return undefined;
    const run = () => checkUpdate().then(setU).catch(() => {});
    run();
    const t = setInterval(run, 6 * 3600e3);
    const vis = () => document.visibilityState === 'visible' && run();
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, []);

  async function update() {
    setBusy(true); setErr('');
    try { await installUpdate(u.latest.url); } catch (e) { setErr(e?.message || 'Download failed. Check your internet and try again.'); }
    setBusy(false);
  }

  const btn = (
    <button className="btn-primary px-4 py-2" onClick={update} disabled={busy}>
      {busy ? <><RefreshCw size={15} className="animate-spin" /> Downloading…</> : <><Download size={15} /> Update</>}
    </button>
  );

  if (u?.state === 'required') {
    return (
      <div className="h-full flex items-center justify-center p-6" data-testid="update-required">
        <div className="max-w-sm text-center space-y-4">
          <img src="./icon.svg" alt="" className="w-20 h-20 mx-auto rounded-3xl" />
          <h1 className="text-2xl font-bold">Update required</h1>
          <p className="text-sm text-slate-300">Please update TrackLock Pro to version {u.latest?.name} to keep using the app. {u.note}</p>
          <p className="text-xs text-slate-500">Your device stays protected in the background while you update. You have version {u.mineName}.</p>
          {u.latest ? <div className="flex justify-center">{btn}</div> : <p className="text-sm text-amber-300">Couldn't reach the update server. Check your internet.</p>}
          {err && <p className="text-sm text-red-300">{err}</p>}
          <p className="text-xs text-slate-500">If Android asks, allow TrackLock to install apps, then tap Update again.</p>
        </div>
      </div>
    );
  }
  return (
    <div className="h-full flex flex-col">
      {u?.state === 'available' && !hidden && (
        <div className="flex items-center gap-3 px-4 py-2 bg-brand-600/20 border-b border-brand-500/30 text-sm" data-testid="update-banner">
          <p className="flex-1 min-w-0"><b>Update available:</b> version {u.latest.name}{err && <span className="block text-xs text-red-300">{err}</span>}</p>
          {btn}
          <button className="text-xs text-slate-400" onClick={() => setHidden(true)}>Later</button>
        </div>
      )}
      <div className="flex-1 min-h-0">{children}</div>
    </div>
  );
}
