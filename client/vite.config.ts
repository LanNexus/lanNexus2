import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import vueMcpNext from '@xiaou66/vite-plugin-vue-mcp-next';

export default defineConfig({
  plugins: [vue(), vueMcpNext()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:3000',
        ws: true,
      },
    },
  },
});
