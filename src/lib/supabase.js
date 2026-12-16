import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
export const SUPABASE_ANON = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON, {
  auth: { storageKey: 'tracklock-auth', persistSession: true, autoRefreshToken: true },
});

export const isNetwork = (e) => /Failed to fetch|NetworkError|network|Load failed|timeout|fetch/i.test(e?.message || String(e || ''));

export function friendly(e) {
  const m = e?.message || String(e || 'Something went wrong');
  if (/Invalid login credentials/i.test(m)) return 'Wrong email or password.';
  if (/already registered/i.test(m)) return 'This email already has an account. Sign in instead.';
  if (isNetwork(e)) return 'No internet connection. Showing your last saved data.';
  if (/JWT|token/i.test(m)) return 'Your session expired. Please sign in again.';
  if (/Password should be/i.test(m)) return 'Password must be at least 6 characters.';
  return m.replace(/^.*?ERROR:\s*/, '');
}

async function rpc(fn, args = {}) {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data;
}

export const api = {
  devices: () => rpc('tracklock_devices'),
  history: (device, from, to = new Date()) => rpc('tracklock_history', { p_device: device, p_from: from.toISOString(), p_to: to.toISOString() }),
  command: (device, kind, payload = {}) => rpc('tracklock_command', { p_device: device, p_kind: kind, p_payload: payload }),
  commands: (device) => rpc('tracklock_commands', { p_device: device, p_limit: 15 }),
  update: (device, name, lockMessage, phone) => rpc('tracklock_update_device', { p_device: device, p_name: name, p_lock_message: lockMessage, p_contact_phone: phone }),
  remove: (device) => rpc('tracklock_remove_device', { p_device: device }),
  events: (device) => rpc('tracklock_events', { p_device: device, p_limit: 30 }),
  photos: (device) => rpc('tracklock_photos', { p_device: device, p_limit: 24 }),
  photo: (id) => rpc('tracklock_photo', { p_photo: id }),
  deletePhoto: (id) => rpc('tracklock_photo_delete', { p_photo: id }),
  enroll: (uid, name, platform, model) => rpc('tracklock_enroll', { p_device_uid: uid, p_name: name, p_platform: platform, p_model: model }),
};
