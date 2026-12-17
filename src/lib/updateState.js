// Pure helpers for in-app updates (tested in tests/updates.test.js).
/** Pure: GitHub release JSON → { code, name, url } or null. */
export function parseRelease(r) {
  const tag = r?.tag_name || '';
  if (!tag.startsWith('android-v')) return null;
  const name = tag.slice(9);
  const code = parseInt(name.split('.').pop(), 10);
  const apk = (r.assets || []).find((a) => a.name?.endsWith('.apk'));
  return Number.isFinite(code) && apk ? { code, name, url: apk.browser_download_url } : null;
}

/** Pure: what to show. 'required' blocks the app, 'available' shows a banner. */
export function updateState(mine, latest, min) {
  if (!mine || !latest || latest.code <= mine) return mine && min > mine ? 'required' : 'none';
  return mine < min ? 'required' : 'available';
}

