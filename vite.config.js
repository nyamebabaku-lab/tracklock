import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Web dashboard → dist/ (PWA, works offline with the last saved data). Android → VITE_NATIVE=1 OUT_DIR=build/app (no service worker).
const NATIVE = !!process.env.VITE_NATIVE;

export default defineConfig({
  base: './',
  define: { 'import.meta.env.VITE_NATIVE': JSON.stringify(NATIVE ? '1' : '') },
  plugins: [
    react(),
    VitePWA({
      disable: NATIVE,
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        id: 'tracklock',
        name: 'TrackLock Pro',
        short_name: 'TrackLock',
        description: 'Find, track and lock your devices',
        theme_color: '#0b1220',
        background_color: '#0b1220',
        display: 'standalone',
        start_url: './',
        scope: './',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallbackDenylist: [/privacy\.html$/, /terms\.html$/, /\/mac\//],
        runtimeCaching: [
          { urlPattern: /supabase\.co\//, handler: 'NetworkOnly' },
          // Map tiles you've looked at stay available offline.
          { urlPattern: /tile\.openstreetmap\.org\/|server\.arcgisonline\.com\//, handler: 'CacheFirst', options: { cacheName: 'tracklock-tiles', expiration: { maxEntries: 3000, maxAgeSeconds: 60 * 60 * 24 * 30 }, cacheableResponse: { statuses: [0, 200] } } },
        ],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        navigateFallback: 'index.html',
      },
    }),
  ],
  build: { outDir: process.env.OUT_DIR || 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
