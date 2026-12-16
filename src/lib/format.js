export function ago(t, now = Date.now()) {
  if (!t) return 'never';
  const s = Math.max(0, Math.round((now - new Date(t).getTime()) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

/** online = reported in the last 2 intervals (lost mode 30 s, normal 5 min). */
export function online(d, now = Date.now()) {
  if (!d?.last_seen) return false;
  const limit = (d.lost_mode ? 90 : 12 * 60) * 1000;
  return now - new Date(d.last_seen).getTime() < limit;
}

export const fmtTime = (t) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const KIND = { locate: 'Locate now', lock: 'Lock', unlock: 'Unlock', alarm: 'Alarm', stop_alarm: 'Stop alarm', lost_on: 'Lost mode on', lost_off: 'Lost mode off' };
export const STATUS = { pending: 'Waiting for device', delivered: 'Received by device', done: 'Done', failed: 'Failed', expired: 'Expired' };
