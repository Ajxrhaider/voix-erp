/**
 * Vitest configuration for the client UI test suite.
 *
 * Rooted at `client/` so the `src/.../*.ui.test.jsx` suites resolve the same
 * relative imports as the Vite build. Each test file gets a fresh jsdom (hence the
 * ~65s wall time for 52 files): the components touch `localStorage`, timers
 * and `document.title`, so sharing an environment would leak state between
 * suites. `clearMocks`/`restoreMocks` keep spies from one test bleeding into
 * the next.
 */
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: './client',
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.ui.test.jsx'],
    clearMocks: true,
    restoreMocks: true
  }
});
