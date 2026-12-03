import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { visualizer } from 'rollup-plugin-visualizer';
import { darwinUiAlias } from './vite.aliases';

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vitejs.dev/config/
// Dev-only bundle analysis: ANALYZE=1 bun run build -> dist/stats.html.
// Never runs in normal builds (no behavior effect on the app).
const analyze = process.env.ANALYZE === '1';

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    ...(analyze
      ? [
          visualizer({ filename: 'dist/stats.html', gzipSize: true, brotliSize: true }),
          visualizer({ filename: 'dist/stats.json', template: 'raw-data', gzipSize: true }),
        ]
      : []),
  ],
  root: './src',
  envDir: '../',
  // The Playwright Jam suite runs a second dev server next to the audit one;
  // two servers must not share (and race on) one dep-optimizer cache.
  cacheDir: path.resolve(__dirname, process.env.UI_VITE_CACHE_DIR || './node_modules/.vite'),
  resolve: {
    alias: [darwinUiAlias, { find: '@', replacement: path.resolve(__dirname, './src') }],
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-dev-runtime'],
  },
  clearScreen: false,
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        // P1: keep the boot chunk lean — heavy third-party code loads once,
        // cached across view-chunk fetches.
        manualChunks: {
          vendor: ['react', 'react-dom'],
          motion: ['framer-motion'],
          dnd: ['@dnd-kit/core', '@dnd-kit/sortable', '@dnd-kit/utilities'],
          data: ['@supabase/supabase-js', 'transliteration', 'js-md5'],
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1420,
        }
      : undefined,
    cors: true,
    watch: {
      // Prevent Vite from watching Rust source files to avoid infinite reload loop
      ignored: ['**/src-tauri/**'],
    },
  },
});


