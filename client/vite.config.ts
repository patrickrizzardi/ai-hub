import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The hub's own server, as the compose network names it. The browser only ever talks to the dev
// server's origin; /api (REST, and the session socket at /api/v1/ws) is forwarded from here, and
// /api/v1/media, the bytes of chat images, to the hub's media listener
// (server/modules/images/media.ts). The longer prefix is listed first: the first match wins.
const apiTarget = 'http://server:3200';
const mediaTarget = 'http://server:3201';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@shared': fileURLToPath(new URL('../shared', import.meta.url)),
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/v1/media': { target: mediaTarget },
      '/api': { target: apiTarget, ws: true },
    },
  },
});
