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
        target: 'http://app:3000',
        changeOrigin: true,
      },
      '/uploads': {
        target: 'http://app:3000',
        changeOrigin: true,
      },
    },
  },
});
