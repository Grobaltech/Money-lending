import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { VitePWA } from 'vite-plugin-pwa';
export default defineConfig({
  plugins: [vue(), VitePWA({ registerType: 'autoUpdate', manifest: {
    name: 'Kopa', short_name: 'Kopa', display: 'standalone', theme_color: '#1B2A6B', background_color: '#F6F8FA',
    icons: [{ src: '/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }] } })],
  server: { proxy: { '/api': 'http://localhost:8787' } },
});
