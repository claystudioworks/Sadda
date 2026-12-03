import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { darwinUiAlias } from './vite.aliases';

/**
 * DOM/component tests (jsdom + Testing Library).
 *
 * Kept separate from vitest.config.ts so `*.test.ts` files run only in
 * Vitest's DOM-free `node` environment. Both suites use the Bun runtime.
 */
export default defineConfig({
  plugins: [react()],
  resolve: { alias: [darwinUiAlias] },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.ui.test.tsx'],
    globals: false,
  },
});
