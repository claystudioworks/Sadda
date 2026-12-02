-- Per-user settings mirror used by sadaaa/src/storage/settingsRepository.ts
-- (optional cloud sync of app settings). Secrets are never stored here.

create table if not exists public.app_settings (
  user_id    uuid        not null references auth.users (id) on delete cascade,
  key        text        not null,
  value      text        not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

alter table public.app_settings enable row level security;

drop policy if exists "Users manage their own settings" on public.app_settings;
create policy "Users manage their own settings"
  on public.app_settings for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());
