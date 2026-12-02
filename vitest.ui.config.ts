import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * DOM/component tests (jsdom + Testing Library).
 *
 * Kept separate from vitest.config.ts so the existing pure-logic suite keeps
 * running in the node environment unchanged, and so `*.test.ts` files are not
 * accidentally picked up twice.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.ui.test.tsx'],
    globals: false,
    server: {
      deps: { inline: ['@pikoloo/darwin-ui', '@uiw/react-md-editor'] },
    },
  },
});
