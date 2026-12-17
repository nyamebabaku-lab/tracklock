// In-app updates (Android app only). Newest release from GitHub (tag android-v1.0.N → code N);
// the minimum allowed version from the server (admin sets it in Admin → Settings).
import { isNative, TrackLock } from '../native/agent';
import { supabase } from './supabase';
import { parseRelease, updateState } from './updateState';

const LATEST = 'https://api.github.com/repos/nyamebabaku-lab/tracklock/releases/latest';

export async function checkUpdate() {
  if (!isNative) return null;
  const info = await TrackLock.info();
  const [rel, pol] = await Promise.all([
    fetch(LATEST, { headers: { Accept: 'application/vnd.github+json' } }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    supabase.rpc('tracklock_update_policy').then(({ data }) => data).catch(() => null),
  ]);
  const latest = parseRelease(rel);
  const min = pol?.min_android_code || 0;
  return { mine: info.version_code, mineName: info.version_name, latest, min, note: pol?.note || '', state: updateState(info.version_code, latest, min) };
}

export const installUpdate = (url) => TrackLock.installUpdate({ url });
