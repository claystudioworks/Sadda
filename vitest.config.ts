import { defineConfig } from 'vitest/config';
import { darwinUiAlias } from './vite.aliases';

export default defineConfig({
  resolve: { alias: [darwinUiAlias] },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
