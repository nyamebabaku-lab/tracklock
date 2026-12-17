// Licence state of a device: paid, in its free trial, waiting for payment approval, or trial ended.
export const PAID_KINDS = ['lock', 'alarm', 'photo'];

export function licence(d, now = Date.now()) {
  if (d.paid) return { kind: 'paid' };
  const until = d.trial_until ? new Date(d.trial_until).getTime() : null;
  const days = until ? Math.max(0, Math.ceil((until - now) / 86400e3)) : null;
  if (d.licensed && !until) return { kind: 'paid' }; // e.g. admin's own devices
  if (d.payment_pending) return { kind: 'pending', days, active: !!d.licensed };
  if (d.licensed) return { kind: 'trial', days, soon: days != null && days <= 3 };
  return { kind: 'ended' };
}

export function licenceBadge(d) {
  const l = licence(d);
  if (l.kind === 'paid') return null;
  if (l.kind === 'pending') return { text: 'Payment being checked', cls: 'bg-sky-500/15 text-sky-300' };
  if (l.kind === 'trial') return { text: l.days === 0 ? 'Trial ends today' : `Free trial: ${l.days} day${l.days === 1 ? '' : 's'} left`, cls: l.soon ? 'bg-amber-500/15 text-amber-300' : 'bg-white/5 text-slate-300' };
  return { text: 'Trial ended: lock, alarm, photo off', cls: 'bg-red-500/15 text-red-300' };
}
