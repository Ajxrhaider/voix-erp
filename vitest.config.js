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
