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
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map.current);
    L.control.zoom({ position: 'bottomright' }).addTo(map.current);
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
    if (sel?.acc) g.circle = L.circle([sel.lat, sel.lng], { radius: sel.acc, color: '#22d3ee', weight: 1, fillOpacity: 0.08 }).addTo(m);

    const key = `${selected || 'all'}:${located.length}`;
    if (fitted.current !== key) {
      fitted.current = key;
      if (sel) m.setView([sel.lat, sel.lng], Math.max(m.getZoom(), 16));
      else if (located.length) m.fitBounds(L.latLngBounds(located.map((d) => [d.lat, d.lng])).pad(0.4), { maxZoom: 15 });
    }
  }, [devices, selected, onSelect]);

  useEffect(() => {
    const g = layers.current;
    if (g.trail) { g.trail.remove(); g.trail = null; }
    if (trail?.length > 1) {
      g.trail = L.layerGroup([
        L.polyline(trail.map((p) => [p.lat, p.lng]), { color: '#22d3ee', weight: 3, opacity: 0.7 }),
        ...trail.map((p, i) => L.circleMarker([p.lat, p.lng], { radius: i === trail.length - 1 ? 5 : 3, color: '#22d3ee', fillOpacity: 1, weight: 0 })
          .bindTooltip(new Date(p.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))),
      ]).addTo(map.current);
    }
  }, [trail]);

  return <div ref={el} className="h-full w-full" />;
}
