import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { visualizer } from 'rollup-plugin-visualizer';
import { darwinUiAlias } from './vite.aliases.ts';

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
  cacheDir: path.resolve(import.meta.dirname, './node_modules/.vite'),
  resolve: {
    alias: [darwinUiAlias, { find: '@', replacement: path.resolve(import.meta.dirname, './src') }],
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
    rolldownOptions: {
      output: {
        // Keep shared dependencies in stable chunks across view updates.
        codeSplitting: {
          groups: [
            { name: 'vendor', test: /[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]/ },
            { name: 'motion', test: /[\\/]node_modules[\\/](?:framer-motion|motion-dom|motion-utils)[\\/]/ },
            { name: 'dnd', test: /[\\/]node_modules[\\/]@dnd-kit[\\/]/ },
            { name: 'data', test: /[\\/]node_modules[\\/](?:@supabase|transliteration|js-md5)[\\/]/ },
          ],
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


