import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  resolve: {
    alias: { '@contracts': fileURLToPath(new URL('../server/src/contracts.ts', import.meta.url)) },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // Plugin-injected registerSW.js; avoids the workbox-window dependency of virtual:pwa-register.
      injectRegister: 'script',
      includeAssets: ['favicon.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'Medical RevOps',
        short_name: 'RevOps',
        description: 'AI front desk and practice operations for Atlantic Dental',
        theme_color: '#284277', // --sidebar-bg, the brand navy
        background_color: '#ede8e4', // --bg
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Offline shell only: the API and webhooks always go to the network.
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/webhooks\//],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // Push and notification taps (LD-19).
        importScripts: ['/push-sw.js'],
        // A new version activates and takes over open pages at once; src/lib/update.ts reloads them into it (LD-21).
        // Without skipWaiting it waited until every window was closed (often two relaunches on an iPhone).
        skipWaiting: true,
        clientsClaim: true,
      },
    }),
  ],
  server: { proxy: { '/api': 'http://localhost:3000', '/webhooks': 'http://localhost:3000' } },
  test: { include: ['src/**/*.test.{ts,tsx}'], environment: 'node', passWithNoTests: false },
});
