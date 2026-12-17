// Street / area name and, when known, the GhanaPostGPS digital address (e.g. GA-123-4567) for a location.
// Source: GhanaAPI (api.ghana-api.dev, third party, free, no key). Its code is the one of the nearest known
// address, not a calculation for the exact spot, so the dashboard labels it "nearest". Cached per ~10 m.
const CACHE = 'tracklock-addr';
const GPS_CODE = /\b[A-Z]{2}-\d{3,4}-\d{3,4}\b/;

function cache() { try { return JSON.parse(localStorage.getItem(CACHE) || '{}'); } catch { return {}; } }

/** Pure: turn the service's answer (object, {data}, or array) into { code, place }. */
export function parseAddress(j) {
  const r = Array.isArray(j) ? j[0] : j?.data ?? j;
  if (!r) return null;
  const line = String(r.addressLine1 || '');
  const code = (r.digitalCode && GPS_CODE.test(r.digitalCode) ? r.digitalCode : (line.match(GPS_CODE) || [String(r.postalCode || '').match(GPS_CODE)?.[0]])[0]) || '';
  const place = line.replace(GPS_CODE, '').split(',').map((s) => s.trim()).filter((s) => s && s !== 'Ghana' && !/^\d+$/.test(s)).slice(0, 4).join(', ');
  return code || place ? { code, place } : null;
}

export async function lookupAddress(lat, lng) {
  const k = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const c = cache();
  if (c[k]) return c[k];
  try {
    const r = await fetch(`https://api.ghana-api.dev/api/v1/addresses/lookup?lat=${lat.toFixed(6)}&lng=${lng.toFixed(6)}`, { signal: AbortSignal.timeout?.(12000) });
    if (!r.ok) return null;
    const a = parseAddress(await r.json());
    if (a) {
      const keys = Object.keys(c);
      if (keys.length > 300) for (const old of keys.slice(0, 100)) delete c[old];
      c[k] = a;
      localStorage.setItem(CACHE, JSON.stringify(c));
    }
    return a;
  } catch { return null; }
}
