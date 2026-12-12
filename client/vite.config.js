/**
 * Vite configuration used when the dev server is started from `client/`.
 *
 * `npm run client` (and the browser smoke suite) run `vite` with `client` as the
 * working directory, so Vite loads THIS file. It is identical to the repository
 * root's `vite.config.js` except that `root` is implicit here.
 *
 * Keep the two in step: the proxy table, `allowedHosts` and the build output
 * directory must match, or `npm run dev` and `npm run build` behave differently.
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiTarget = process.env.API_PROXY_TARGET || 'http://localhost:5000';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    allowedHosts: true,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true, secure: false },
      '/health': { target: apiTarget, changeOrigin: true, secure: false },
      '/socket.io': { target: apiTarget, changeOrigin: true, ws: true }
    }
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true
  },
  preview: {
    host: '0.0.0.0'
  }
});
