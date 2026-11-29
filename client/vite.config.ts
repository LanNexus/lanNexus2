import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import vueMcpNext from '@xiaou66/vite-plugin-vue-mcp-next';

const apiPort = process.env.PORT || '80';

export default defineConfig({
  plugins: [vue(), vueMcpNext()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    // The API's mDNS responder advertises <name>.local on the LAN. Vite 5.4+
    // rejects Host headers outside this list, so allow the reserved .local
    // suffix (not publicly registrable) without sharing server/.env with Vite.
    allowedHosts: ['.local'],
    proxy: {
      '/api': {
        target: `http://localhost:${apiPort}`,
        changeOrigin: true,
      },
      '/uploads': {
        target: `http://localhost:${apiPort}`,
        changeOrigin: true,
      },
      '/ws': {
        target: `ws://localhost:${apiPort}`,
        ws: true,
      },
    },
  },
});
