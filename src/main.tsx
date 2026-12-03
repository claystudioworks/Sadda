import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from './services/queryClient';
import { createLogger } from './utils/logger';

const log = createLogger('Main');
import App from './App';
// Tajawal's Arabic subset ships with the app (OFL); Latin keeps the system
// font. It used to be @imported from Google Fonts, which made first paint wait
// on the network and was blocked outright by the desktop CSP
// (style-src 'self'), so Arabic text never got it.
// SF Pro is not redistributable: Apple devices have it as the system font and
// everything else falls back through the --font-* stacks.
import './fonts.css';
import { settingsRepository } from './storage/settingsRepository';

// One-time migration of legacy outlier keys (Sadda_user_profile_v1,
// catalog_backend_url, sadda_setting_* double prefix) to canonical names,
// via the single settings repository.
settingsRepository.migrate();

// Startup integration report: optional keys fail silently per-feature, so
// say once, up front, which integrations are live and which are dormant.
//
// Each key is read as `import.meta.env.VITE_X` on purpose. Vite inlines
// exactly the keys referenced that way. Reading the whole `import.meta.env`
// object (as this block used to) makes Vite inline EVERY VITE_* value from
// .env into the shipped bundle, including secrets no code uses.
try {
  const flag = (v: string | undefined): string => (v && v.trim() ? 'on' : 'off');
  log.info('Integrations', {
    supabase: flag(import.meta.env.VITE_SUPABASE_URL),
    lastfm: flag(import.meta.env.VITE_LASTFM_API_KEY),
    soundcloud: flag(import.meta.env.VITE_SOUNDCLOUD_CLIENT_ID),
    discogs: flag(import.meta.env.VITE_DISCOGS_KEY),
  });
} catch { /* never block boot on reporting */ }

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      log.warn('SW registration failed: ', err);
    });
  });
}

