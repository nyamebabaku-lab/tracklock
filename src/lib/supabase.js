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
  if (/TRIAL_ENDED/.test(m)) return m.replace(/^.*TRIAL_ENDED:\s*/, '');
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
  billing: () => rpc('tracklock_billing'),
  payMomo: (device, reference, phone) => rpc('tracklock_pay_momo', { p_device: device, p_reference: reference, p_phone: phone }),
  admin: {
    overview: () => rpc('tracklock_admin_overview'),
    payments: (status = 'pending') => rpc('tracklock_admin_payments', { p_status: status }),
    decide: (id, approve, note = '') => rpc('tracklock_admin_decide', { p_payment: id, p_approve: approve, p_note: note }),
    customers: (search = '') => rpc('tracklock_admin_customers', { p_search: search }),
    licence: (device, action, days = 14, note = '') => rpc('tracklock_admin_licence', { p_device: device, p_action: action, p_days: days, p_note: note }),
    resets: () => rpc('tracklock_admin_resets'),
    setPassword: (id, pw) => rpc('tracklock_admin_set_password', { p_request: id, p_password: pw }),
    declineReset: (id) => rpc('tracklock_admin_decline_reset', { p_request: id }),
    updatePolicy: (minCode, note) => rpc('tracklock_admin_update_policy', { p_min_code: minCode, p_note: note }),
    settings: (s) => rpc('tracklock_admin_settings', { p_price: s.price_ghs, p_trial_days: s.trial_days, p_momo_number: s.momo_number, p_momo_name: s.momo_name, p_momo_network: s.momo_network, p_support_phone: s.support_phone }),
  },
  enroll: (uid, name, platform, model) => rpc('tracklock_enroll', { p_device_uid: uid, p_name: name, p_platform: platform, p_model: model }),
};
