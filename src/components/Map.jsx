import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { online } from '../lib/format';

const ICON = { android: '📱', ios: '📱', windows: '💻', mac: '💻', web: '🌐' };

function pin(d, active) {
  const live = online(d);
  const ring = d.lost_mode ? '#ef4444' : live ? '#22d3ee' : '#64748b';
  return L.divIcon({
    className: 'tl-pin',
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    html: `<div style="width:44px;height:44px;border-radius:999px;background:#0f172a;border:3px solid ${ring};display:flex;align-items:center;justify-content:center;font-size:20px;box-shadow:0 0 0 ${active ? 6 : 0}px ${ring}55">${ICON[d.platform] || '📍'}</div>`,
  });
}

/** Map of every device (last position) + the selected device's trail. */
export default function Map({ devices, selected, trail, onSelect }) {
  const el = useRef(null);
  const map = useRef(null);
  const layers = useRef({ pins: null, trail: null, circle: null });
  const fitted = useRef('');

  useEffect(() => {
    map.current = L.map(el.current, { zoomControl: false, attributionControl: true }).setView([7.95, -1.03], 6);
    // Satellite photos (Esri World Imagery) with roads + place names on top; or a clean street map. Choice is remembered.
    const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services';
    const sat = L.layerGroup([
      L.tileLayer(`${esri}/World_Imagery/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 19, maxZoom: 21, attribution: 'Imagery © Esri, Maxar, Earthstar Geographics' }),
      // Road + place names: Esri's are only sharp up to zoom 17 in Ghana (beyond that they're stretched), so they hide there.
      L.tileLayer(`${esri}/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 17, maxZoom: 17, opacity: 0.8 }),
      L.tileLayer(`${esri}/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 17, maxZoom: 17 }),
    ]);
    const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 21, attribution: '© OpenStreetMap' });
    const base = { Satellite: sat, Street: street };
    const saved = localStorage.getItem('tracklock-map') || 'Satellite';
    (base[saved] || sat).addTo(map.current);
    L.control.layers(base, null, { position: 'topright' }).addTo(map.current);
    map.current.on('baselayerchange', (e) => localStorage.setItem('tracklock-map', e.name));
    L.control.zoom({ position: 'bottomright' }).addTo(map.current);
    L.control.scale({ position: 'bottomleft', imperial: false }).addTo(map.current);
    layers.current.pins = L.layerGroup().addTo(map.current);
    const ro = new ResizeObserver(() => map.current?.invalidateSize());
    ro.observe(el.current);
    return () => { ro.disconnect(); map.current.remove(); };
  }, []);

  useEffect(() => {
    const m = map.current, g = layers.current;
    g.pins.clearLayers();
    const located = devices.filter((d) => d.lat != null);
    for (const d of located) {
      L.marker([d.lat, d.lng], { icon: pin(d, d.id === selected), zIndexOffset: d.id === selected ? 1000 : 0 })
        .on('click', () => onSelect(d.id)).bindTooltip(d.name, { direction: 'top', offset: [0, -22] }).addTo(g.pins);
    }
    if (g.circle) { g.circle.remove(); g.circle = null; }
    const sel = located.find((d) => d.id === selected);
    if (sel?.acc) g.circle = L.circle([sel.lat, sel.lng], { radius: sel.acc, color: '#22d3ee', weight: 2, fillOpacity: 0.12, dashArray: sel.acc > 300 ? '6 6' : null }).addTo(m);

    const key = `${selected || 'all'}:${located.length}`;
    if (fitted.current !== key) {
      fitted.current = key;
      if (sel) m.setView([sel.lat, sel.lng], sel.acc && sel.acc > 300 ? 15 : Math.max(m.getZoom(), 17));
      else if (located.length) m.fitBounds(L.latLngBounds(located.map((d) => [d.lat, d.lng])).pad(0.4), { maxZoom: 15 });
    }
  }, [devices, selected, onSelect]);

  useEffect(() => {
    const g = layers.current;
    if (g.trail) { g.trail.remove(); g.trail = null; }
    if (trail?.length > 1) {
      // Rough points (mobile-network / internet-address guesses, > 300 m) don't join the line: they'd make it zig-zag.
      const good = trail.filter((p) => p.acc == null || p.acc <= 300);
      const label = (p) => `${new Date(p.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${p.acc ? ` · ± ${Math.round(p.acc)} m` : ''}`;
      g.trail = L.layerGroup([
        L.polyline(good.map((p) => [p.lat, p.lng]), { color: '#22d3ee', weight: 3, opacity: 0.85 }),
        ...trail.map((p, i) => {
          const rough = p.acc != null && p.acc > 300;
          return L.circleMarker([p.lat, p.lng], { radius: i === trail.length - 1 ? 6 : rough ? 3 : 4, color: rough ? '#94a3b8' : '#22d3ee', fillOpacity: rough ? 0.4 : 1, weight: i === trail.length - 1 ? 2 : 0 })
            .bindTooltip(label(p) + (rough ? ' (rough)' : ''));
        }),
      ]).addTo(map.current);
    }
  }, [trail]);

  return <div ref={el} className="h-full w-full" />;
}
