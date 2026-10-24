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
      includeAssets: ['logo.png', 'crest.png', 'favicon.png', 'apple-touch-icon.png'],
      manifest: {
        name: 'Prima Lead Desk',
        short_name: 'Lead Desk',
        description: 'Prima Luxury Real Estate — WhatsApp lead desk',
        theme_color: '#1F2A5E',
        background_color: '#F4F5F9',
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
      },
    }),
  ],
  server: { proxy: { '/api': 'http://localhost:3000', '/webhooks': 'http://localhost:3000' } },
  test: { include: ['src/**/*.test.{ts,tsx}'], environment: 'node', passWithNoTests: false },
});
