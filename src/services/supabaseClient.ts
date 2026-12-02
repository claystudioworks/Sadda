import { createClient } from '@supabase/supabase-js';

/**
 * Supabase client for the Sadda desktop app.
 *
 * The cloud backend is OPTIONAL. Credentials come from `VITE_SUPABASE_URL`
 * and `VITE_SUPABASE_PUBLISHABLE_KEY`, with `VITE_SADDA_WEB_URL` for account
 * recovery and sharing (see .env.example). There is no
 * hardcoded fallback. Without them the app still runs fully local: accounts,
 * cloud playlists, Jam and cloud recommendations are hidden, and
 * `isCloudConfigured()` returns false.
 *
 * In that case `supabase` is a stub client pointed at an unresolvable host,
 * so any call that slips past an `isCloudConfigured()` guard fails fast with
 * a network error instead of crashing the app at import time.
 */
const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').trim();
const SUPABASE_PUBLISHABLE_KEY = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '').trim();
const WEB_URL = (import.meta.env.VITE_SADDA_WEB_URL ?? '').trim();

const CONFIGURED = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && WEB_URL);

/** True when this build has a cloud backend (accounts, sync, Jam). */
export function isCloudConfigured(): boolean {
  return CONFIGURED;
}

export const supabase = createClient(
  CONFIGURED ? SUPABASE_URL : 'https://cloud-not-configured.invalid',
  CONFIGURED ? SUPABASE_PUBLISHABLE_KEY : 'not-configured',
  {
    auth: CONFIGURED ? undefined : { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: {
      params: {
        eventsPerSecond: 10,
      },
    },
  },
);
