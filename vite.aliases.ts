import { fileURLToPath } from 'node:url';

// Only intercept the root import; the facade itself uses the actual subpaths.
export const darwinUiAlias = {
  find: /^@pikoloo\/darwin-ui$/,
  replacement: fileURLToPath(new URL('./src/lib/darwinUi.ts', import.meta.url)),
};
