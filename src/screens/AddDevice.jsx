import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { X, Copy, Check } from 'lucide-react';
import { APK_URL, WINDOWS_URL, ADB_COMMAND, provisioningPayload } from '../lib/provision';
import { IosSetup, MacSetup } from './AppleSetup';

const KINDS = [
  ['android', 'Android'],
  ['ios', 'iPhone / iPad'],
  ['windows', 'Windows'],
  ['mac', 'Mac'],
];
const TABS = [
  ['normal', 'Normal'],
  ['max', 'Maximum (new/reset phone)'],
  ['adb', 'Maximum (phone already in use)'],
];

/** How to add a phone: normal install, or Device Owner ("maximum protection") by QR code or adb. */
export default function AddDevice({ onClose }) {
  const [kind, setKind] = useState('android');
  const [tab, setTab] = useState('normal');
  const [ssid, setSsid] = useState('');
  const [pw, setPw] = useState('');
  const [qr, setQr] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const text = tab === 'max' ? provisioningPayload({ wifiSsid: ssid.trim(), wifiPassword: pw }) : APK_URL;
    QRCode.toDataURL(text, { margin: 2, width: 320, errorCorrectionLevel: 'M' }).then(setQr).catch(() => setQr(''));
  }, [tab, ssid, pw]);

  const copy = (t) => { navigator.clipboard?.writeText(t); setCopied(true); setTimeout(() => setCopied(false), 1500); };

  return (
    <div className="fixed inset-0 z-[2000] bg-black/70 flex items-end md:items-center justify-center" onClick={onClose}>
      <div className="w-full md:max-w-lg max-h-[92vh] overflow-y-auto bg-ink-900 rounded-t-3xl md:rounded-3xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex justify-between items-center"><h3 className="font-bold text-lg">Add a device</h3><button onClick={onClose} aria-label="Close"><X /></button></div>
        <div className="grid grid-cols-4 gap-1 bg-ink-800 rounded-xl p-1">
          {KINDS.map(([k, l]) => <button key={k} onClick={() => setKind(k)} className={`text-xs font-semibold rounded-lg py-2 ${kind === k ? 'bg-brand-600 text-white' : 'text-slate-400'}`}>{l}</button>)}
        </div>
        {kind === 'ios' && <IosSetup />}
        {kind === 'mac' && <MacSetup />}
        {kind === 'android' && <div className="flex gap-1 bg-ink-800/60 rounded-xl p-1">
          {TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={`flex-1 text-xs font-semibold rounded-lg py-2 ${tab === k ? 'bg-ink-700 text-white' : 'text-slate-400'}`}>{l}</button>)}
        </div>}

        {kind === 'windows' && (
          <div className="space-y-3 text-sm" data-testid="windows-setup">
            <p className="text-slate-300">Location (Wi-Fi), lock screen, loud alarm, webcam photo of whoever types a wrong password, and alerts. It runs in the background from start-up, even before anyone signs in, and can only be removed with your TrackLock PIN.</p>
            <ol className="list-decimal pl-5 space-y-1 text-slate-300">
              <li>On the laptop, download <b>TrackLockPro-Windows.exe</b> (button below).</li>
              <li>Run it and choose <b>Yes</b> when Windows asks for admin permission. If a blue "Windows protected your PC" box appears: <b>More info → Run anyway</b>.</li>
              <li>Sign in with <b>this same account</b>, name the laptop, choose a PIN (4–8 digits) and tap <b>Protect this laptop</b>.</li>
              <li>For precise locations: Settings → Privacy &amp; security → Location → turn on Location services and "Let desktop apps access your location".</li>
            </ol>
            <a className="btn-primary block text-center" href={WINDOWS_URL}>Download for Windows</a>
            <p className="text-xs text-slate-500">Windows 10 or 11. No internet? It keeps recording and sends everything when it's back online.</p>
          </div>
        )}

        {kind === 'android' && tab === 'normal' && (
          <div className="space-y-3 text-sm">
            <p className="text-slate-300">Tracking, lock, alarm, SMS commands, SIM alerts and thief photos. Someone who knows how could still factory-reset the phone from Settings.</p>
            <ol className="list-decimal pl-5 space-y-1 text-slate-300">
              <li>On the phone, scan this QR code (or open the link) and install the app. Allow "Install unknown apps" when asked.</li>
              <li>Open TrackLock Pro, sign in with <b>this same account</b>.</li>
              <li>Tap <b>This phone → Protect this phone</b> and switch on everything in the checklist.</li>
            </ol>
            {qr && <img src={qr} alt="Download QR" className="w-48 h-48 mx-auto rounded-xl bg-white" />}
            <a className="block text-center text-xs text-brand-400 break-all" href={APK_URL}>{APK_URL}</a>
          </div>
        )}

        {kind === 'android' && tab === 'max' && (
          <div className="space-y-3 text-sm">
            <p className="text-slate-300">Everything in Normal, plus: <b>Factory reset is removed from Settings</b>, the app <b>can't be uninstalled</b>, no safe mode, and the lock screen can't be escaped (no Home, status bar or power menu). In lost mode, airplane mode and switching location off are also blocked.</p>
            <div className="rounded-xl bg-amber-500/10 text-amber-200 text-xs p-3">Only works on a <b>new or factory-reset phone</b>, at the first "Welcome" screen. Back up the phone first if it has data.</div>
            <ol className="list-decimal pl-5 space-y-1 text-slate-300">
              <li>Turn the phone on. On the first <b>Welcome</b> screen, <b>tap the same spot 6 times</b>. A QR scanner opens (on Android 7–8 it may ask to download a reader first).</li>
              <li>Scan the code below. The phone downloads TrackLock and sets it up as its protector. Accept the screens that follow.</li>
              <li>Finish setup and <b>sign in to your Google account</b> on the phone. After a recovery-mode reset, the phone then asks for that account.</li>
              <li>Open TrackLock Pro, sign in, then <b>This phone → Protect this phone</b>.</li>
            </ol>
            <div className="grid grid-cols-2 gap-2">
              <div><label className="label">Wi-Fi name (optional)</label><input className="input" value={ssid} onChange={(e) => setSsid(e.target.value)} /></div>
              <div><label className="label">Wi-Fi password</label><input className="input" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            </div>
            {qr && <img src={qr} alt="Setup QR" className="w-64 h-64 mx-auto rounded-xl bg-white" data-testid="provision-qr" />}
            <p className="text-xs text-slate-500">Recovery-mode resets (holding buttons while the phone starts) can't be blocked by any app. Google's reset protection then asks for the Google account that was on the phone, so the thief can't use it.</p>
          </div>
        )}

        {kind === 'android' && tab === 'adb' && (
          <div className="space-y-3 text-sm">
            <p className="text-slate-300">Gives a phone you already use maximum protection <b>without resetting it</b>. You need a computer with <b>adb</b> (Android platform-tools) and a USB cable.</p>
            <ol className="list-decimal pl-5 space-y-1 text-slate-300">
              <li>Install TrackLock Pro on the phone (Normal tab) and set it up.</li>
              <li>On the phone: <b>Settings → Accounts</b>: <b>remove every account</b> for now (Google, Samsung, WhatsApp…). Android refuses otherwise. Your data stays.</li>
              <li>Turn on <b>Developer options → USB debugging</b>, connect the cable, and run:</li>
            </ol>
            <button className="w-full flex items-center gap-2 rounded-xl bg-black/40 px-3 py-3 font-mono text-xs text-left" onClick={() => copy(ADB_COMMAND)}>
              <span className="flex-1 break-all">{ADB_COMMAND}</span>{copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
            </button>
            <ol start={4} className="list-decimal pl-5 space-y-1 text-slate-300">
              <li>It should say <i>Success: Device owner set</i>. USB debugging switches off by itself (it's blocked from now on).</li>
              <li>Add your accounts back. Your Google account then also protects the phone after a recovery-mode reset.</li>
            </ol>
            <p className="text-xs text-slate-500">To undo: TrackLock Pro → This phone → Remove maximum protection (needs your PIN).</p>
          </div>
        )}
      </div>
    </div>
  );
}
