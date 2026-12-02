-- Per-source remote kill switches (read by src/services/remoteFlags.ts).
--
-- `disabled_sources` lists stream tiers the client must skip while resolving
-- audio: 'direct', 'soundcloud', 'engine', 'preview', 'web'. Unknown values are
-- ignored by the client. Example, switching off the YouTube engine tier:
--
--   update public.app_config set disabled_sources = '{engine}' where id = 'global';
--
-- and back on:
--
--   update public.app_config set disabled_sources = '{}' where id = 'global';
--
-- The existing "Public can read app config" select policy already covers the
-- new column. Idempotent: safe to re-run.

alter table public.app_config
  add column if not exists disabled_sources text[] not null default '{}';
