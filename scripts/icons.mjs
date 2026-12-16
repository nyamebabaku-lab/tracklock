// Renders launcher icons (legacy + adaptive), PWA PNGs and splash screens from the TrackLock SVG with headless Chromium.
import { chromium } from 'playwright-core';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'fs';
const exe = `${process.env.HOME}/.cache/ms-playwright/chromium-1148/chrome-linux/chrome`;
const BG = '#0b1220';
const glyph = '<circle cx="256" cy="232" r="150" fill="none" stroke="#22d3ee" stroke-width="22" opacity=".35"/><circle cx="256" cy="232" r="96" fill="none" stroke="#22d3ee" stroke-width="22" opacity=".7"/><path d="M256 96c-75 0-136 61-136 136 0 102 136 200 136 200s136-98 136-200c0-75-61-136-136-136z" fill="#0891b2"/><rect x="206" y="214" width="100" height="78" rx="16" fill="#fff"/><path d="M226 214v-22a30 30 0 0 1 60 0v22" fill="none" stroke="#fff" stroke-width="18"/><circle cx="256" cy="250" r="11" fill="#0891b2"/>';
const full = (round) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${round ? `<circle cx="256" cy="256" r="256" fill="${BG}"/>` : `<rect width="512" height="512" rx="112" fill="${BG}"/>`}${glyph}</svg>`;
const square = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${BG}"/>${glyph}</svg>`;
const fg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-88 -88 688 688">${glyph}</svg>`;
const LIBS = `${process.env.HOME}/.local/chromium-libs/root`;
const b = await chromium.launch({ executablePath: exe, env: { ...process.env, LD_LIBRARY_PATH: `${LIBS}/usr/lib/x86_64-linux-gnu:${LIBS}/lib/x86_64-linux-gnu` } });
const p = await b.newPage();
async function render(svg, w, path, h = w) {
  await p.setViewportSize({ width: Math.max(w, 300), height: Math.max(h, 300) });
  await p.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${w}" height="${h}" `)}</body></html>`);
  await p.screenshot({ path, omitBackground: true, clip: { x: 0, y: 0, width: w, height: h } });
}
const res = 'android/app/src/main/res';
const dens = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [d, k] of Object.entries(dens)) {
  const dir = `${res}/mipmap-${d}`;
  mkdirSync(dir, { recursive: true });
  await render(full(false), 48 * k, `${dir}/ic_launcher.png`);
  await render(full(true), 48 * k, `${dir}/ic_launcher_round.png`);
  await render(fg, 108 * k, `${dir}/ic_launcher_foreground.png`);
}
writeFileSync(`${res}/values/ic_launcher_background.xml`, `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${BG}</color>\n</resources>\n`);
await render(square, 192, 'public/icon-192.png');
await render(square, 512, 'public/icon-512.png');
await render(square, 180, 'public/apple-touch-icon.png');
for (const d of readdirSync(res).filter((x) => x.startsWith('drawable'))) {
  const f = `${res}/${d}/splash.png`;
  let buf; try { buf = readFileSync(f); } catch { continue; }
  const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20), s = Math.round(Math.min(w, h) * 0.32);
  await render(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${BG}"/><svg x="${(w - s) / 2}" y="${(h - s) / 2}" width="${s}" height="${s}" viewBox="0 0 512 512">${glyph}</svg></svg>`, w, f, h);
}
await b.close();
console.log('icons done');
