import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Dev server proxies the gateway so the dashboard has no CORS concerns and no hard-coded host.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': process.env.GATEWAY_URL ?? 'http://localhost:8080',
      '/v1': process.env.GATEWAY_URL ?? 'http://localhost:8080',
    },
  },
});
