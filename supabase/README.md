# Sadda cloud backend (Supabase)

The desktop app talks to Supabase for accounts, published and collaborative
playlists, Jam rooms, bug reports, the remote kill switch (`app_config`) and
cloud recommendation shelves.

## Set up your own project

1. Create a project at [supabase.com](https://supabase.com).
2. Apply the migrations in order, either with the Supabase CLI
   (`supabase link` then `supabase db push`) or by pasting each file into the
   SQL editor:
   - `20261029000000_baseline.sql`: all tables, views, functions and RLS policies
   - `20261029000100_access_jam_bug_reports.sql`: access check RPC, jam_rooms column grants, bug-report limits
   - `20261029000200_app_settings.sql`: per-user settings sync
   - `20261127000000_source_flags.sql`: per-source kill switches (`app_config.disabled_sources`)
3. Put the project URL and **publishable** (anon) key in `sadaaa/.env` as
   `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Never put the
   service-role key in the app.

All migrations are idempotent, so re-running them is safe.

## Optional pieces

- `match_tracks_by_embedding` (pgvector similarity search) is called by
  `src/services/recommendation/contentBasedService.ts`, but the app falls back
  to an in-memory scan when it's missing, so it isn't defined here.
- `user_cf_recommendations` and `track_similarity_cache` are filled by an
  offline batch job using the service-role key. Without it those shelves
  stay empty.
