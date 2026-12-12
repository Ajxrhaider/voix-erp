/**
 * Vite configuration — the canonical one, loaded from the repository root.
 *
 * `npm run build` / `npm run preview` run here, so this is the file that must
 * describe the project. It sets `root: 'client'`.
 *
 * Hazard this file documents: `client/vite.config.js` also exists. When the dev
 * server is started with `cd client && vite` (which is what `npm run client` and
 * the browser smoke do), Vite resolves *that* file instead. The two files must
 * therefore stay in step; the only difference between them is `root`.
 *
 * Proxy targets point at the API on port 5000 by default. `API_PROXY_TARGET`
 * overrides it so a test run can put the API on a free port, and the browser
 * only ever talks to the Vite origin (relative `/api` URLs), which is what keeps
 * the app working behind a preview proxy.
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiTarget = process.env.API_PROXY_TARGET || 'http://localhost:5000';

export default defineConfig({
  root: 'client',
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    // Preview hosts (Arena, tunnelled sandboxes, Vercel previews) are dynamic;
    // the dev server is not a production surface, so accept whatever host the
    // proxy presents rather than maintaining an allowlist that goes stale.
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
