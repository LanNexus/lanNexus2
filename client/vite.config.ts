import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';
import tailwindcss from '@tailwindcss/vite';
import vueMcpNext from '@xiaou66/vite-plugin-vue-mcp-next';

const apiDir = fileURLToPath(new URL('../server/', import.meta.url));
const repoDir = fileURLToPath(new URL('../', import.meta.url));

export default defineConfig(({ mode }) => {
  const apiPort = process.env.PORT
    ?? loadEnv(mode, apiDir, 'PORT').PORT
    ?? loadEnv(mode, repoDir, 'PORT').PORT
    ?? '3000';

  return {
    plugins: [vue(), tailwindcss(), vueMcpNext()],
    server: {
      host: '0.0.0.0',
      port: 5173,
      // Allow the reserved .local suffix for the API's mDNS hostname.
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
  };
});
