import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // Deferred so the service-worker registration never blocks first paint
      // (the site audit flagged the synchronous head script).
      injectRegister: 'script-defer',
      includeAssets: ['favicon.svg', 'images/**/*.svg'],
      manifest: {
        name: 'تک پیشخوان',
        short_name: 'تک پیشخوان',
        description: 'سامانه جامع خدمات دفتر پیشخوان دولت',
        lang: 'fa',
        dir: 'rtl',
        theme_color: '#071a2e',
        background_color: '#f2f6fc',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          // A maskable icon needs its mark inside Android's safe zone: the
          // plain mark gets its ribbon cropped by the circle.
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        importScripts: ['/push-sw.js'],
        navigateFallback: '/index.html',
        // APK downloads are navigations too; never replace their binary response with the SPA shell.
        navigateFallbackDenylist: [/^\/api\//, /^\/uploads\//, /^\/downloads\//],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // Nginx serves this only through an internal error redirect (external
        // requests return 404). Precaching it makes Workbox installation fail.
        globIgnores: ['**/maintenance.html'],
        runtimeCaching: [
          {
            urlPattern: /\/api\//,
            handler: 'NetworkOnly',
          },
        ],
      },
    }),
  ],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    allowedHosts: true,
    proxy: {
      '/api': { target: process.env.PISHKAN_API_TARGET || 'http://127.0.0.1:3000', changeOrigin: false },
      '/uploads': { target: process.env.PISHKAN_API_TARGET || 'http://127.0.0.1:3000', changeOrigin: false },
    },
  },
  preview: { host: '0.0.0.0', port: 4173, allowedHosts: true },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1200 },
});
