-- ==============================================================================
-- Sadda Database Schema (Supabase / PostgreSQL)
-- System of record for Jam Rooms, Published Playlists, Collaboration Ops,
-- Bug Reporting, and Remote App Control & Kill Switch.
-- Completely idempotent: safe to run multiple times.
-- ==============================================================================

-- Enable UUID generation extension
create extension if not exists "uuid-ossp";

-- ------------------------------------------------------------------------------
-- 1. Jam Room Registry
-- Broadcast channels stay the live signaling/presence layer;
-- This durable table allows website link previewing, status checks, and expiry sweep.
-- ------------------------------------------------------------------------------
create table if not exists public.jam_rooms (
  code text primary key,
  host_id uuid references auth.users(id) on delete cascade not null,
  host_username text,
  current_track jsonb,
  listener_count int not null default 1,
  is_active boolean not null default true,
  last_active_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

alter table public.jam_rooms enable row level security;

-- Public can read jam room metadata (for website landing page and status)
drop policy if exists "Public can view active jam rooms" on public.jam_rooms;
create policy "Public can view active jam rooms"
  on public.jam_rooms for select
  using (true);

-- Authenticated hosts can insert/update their rooms
drop policy if exists "Hosts can manage their rooms" on public.jam_rooms;
create policy "Hosts can manage their rooms"
  on public.jam_rooms for all
  using (auth.uid() = host_id);


-- ------------------------------------------------------------------------------
-- 2. Published Playlists
-- A row here only exists once a user has published it ("Copy playlist link").
-- Unpublished/local-only playlists never touch this table.
-- ------------------------------------------------------------------------------
create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) on delete cascade not null,
  owner_username text,
  local_id text,                                    -- desktop app's local playlist id, for push-sync
  title text not null,
  description text,
  cover_url text,
  track_count int not null default 0,
  tracks jsonb not null default '[]'::jsonb,        -- snapshot of tracks for fast read
  total_duration_sec int not null default 0,
  version bigint not null default 0,                -- bumped on every accepted op
  published_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.playlists enable row level security;

-- Public can read published playlists
drop policy if exists "Public can read published playlists" on public.playlists;
create policy "Public can read published playlists"
  on public.playlists for select
  using (true);

-- Owners can update/delete their playlists
drop policy if exists "Owners can update their playlists" on public.playlists;
create policy "Owners can update their playlists"
  on public.playlists for update
  using (owner_id = auth.uid());

drop policy if exists "Owners can delete their playlists" on public.playlists;
create policy "Owners can delete their playlists"
  on public.playlists for delete
  using (owner_id = auth.uid());

drop policy if exists "Authenticated users can publish playlists" on public.playlists;
create policy "Authenticated users can publish playlists"
  on public.playlists for insert
  with check (owner_id = auth.uid());


-- ------------------------------------------------------------------------------
-- 3. Playlist Collaborators
-- Roles: owner, editor, viewer
-- ------------------------------------------------------------------------------
create table if not exists public.playlist_collaborators (
  playlist_id uuid references public.playlists(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  user_email text,
  username text,
  role text check (role in ('owner', 'editor', 'viewer')) not null,
  invited_at timestamptz not null default now(),
  accepted_at timestamptz,
  primary key (playlist_id, user_id)
);

alter table public.playlist_collaborators enable row level security;

drop policy if exists "Collaborators can read collaborator list" on public.playlist_collaborators;
create policy "Collaborators can read collaborator list"
  on public.playlist_collaborators for select
  using (
    exists (
      select 1 from public.playlists p
      where p.id = playlist_id and (p.owner_id = auth.uid() or exists (
        select 1 from public.playlist_collaborators pc
        where pc.playlist_id = playlist_id and pc.user_id = auth.uid()
      ))
    )
  );

drop policy if exists "Owners can manage collaborators" on public.playlist_collaborators;
create policy "Owners can manage collaborators"
  on public.playlist_collaborators for all
  using (
    exists (
      select 1 from public.playlists p
      where p.id = playlist_id and p.owner_id = auth.uid()
    )
  );


-- ------------------------------------------------------------------------------
-- 4. Playlist Operation Log (Op-Log)
-- Instead of last-write-wins blobs, concurrent edits merge sequentially.
-- ------------------------------------------------------------------------------
create table if not exists public.playlist_ops (
  id bigserial primary key,
  playlist_id uuid references public.playlists(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  op_type text check (op_type in ('add_track', 'remove_track', 'reorder', 'rename', 'update_meta')) not null,
  payload jsonb not null,
  client_seq bigint not null,                        -- per-client monotonic ordering
  created_at timestamptz not null default now()
);

alter table public.playlist_ops enable row level security;

drop policy if exists "Read ops if collaborator" on public.playlist_ops;
create policy "Read ops if collaborator"
  on public.playlist_ops for select
  using (
    exists (
      select 1 from public.playlists p
      where p.id = playlist_id and (p.owner_id = auth.uid() or exists (
        select 1 from public.playlist_collaborators pc
        where pc.playlist_id = playlist_id and pc.user_id = auth.uid()
      ))
    )
  );

drop policy if exists "Write op if editor or owner" on public.playlist_ops;
create policy "Write op if editor or owner"
  on public.playlist_ops for insert
  with check (
    exists (
      select 1 from public.playlists p
      where p.id = playlist_id and (
        p.owner_id = auth.uid() or exists (
          select 1 from public.playlist_collaborators pc
          where pc.playlist_id = playlist_id and pc.user_id = auth.uid() and pc.role in ('owner', 'editor')
        )
      )
    )
  );


-- ------------------------------------------------------------------------------
-- 5. User Saved/Added Playlists ("Add to Library" link)
-- ------------------------------------------------------------------------------
create table if not exists public.user_libraries (
  user_id uuid references auth.users(id) on delete cascade,
  playlist_id uuid references public.playlists(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (user_id, playlist_id)
);

alter table public.user_libraries enable row level security;

drop policy if exists "Users can manage their own library references" on public.user_libraries;
create policy "Users can manage their own library references"
  on public.user_libraries for all
  using (user_id = auth.uid());


-- ------------------------------------------------------------------------------
-- 5b. Membership helpers (RLS recursion fix, see migration 20260920)
-- Policies must never read the table they are defined on, so membership
-- questions go through SECURITY DEFINER helpers owned by the table owner.
-- ------------------------------------------------------------------------------
create or replace function public.is_playlist_member(
  p_playlist_id uuid,
  p_roles text[] default null
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.playlists p
    where p.id = p_playlist_id
      and (
        p.owner_id = auth.uid()
        or exists (
          select 1
          from public.playlist_collaborators pc
          where pc.playlist_id = p_playlist_id
            and pc.user_id = auth.uid()
            and (p_roles is null or pc.role = any (p_roles))
        )
      )
  );
$$;

create or replace function public.is_playlist_owner(p_playlist_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.playlists p
    where p.id = p_playlist_id and p.owner_id = auth.uid()
  );
$$;

revoke all on function public.is_playlist_member(uuid, text[]) from public;
revoke all on function public.is_playlist_owner(uuid) from public;
grant execute on function public.is_playlist_member(uuid, text[]) to anon, authenticated;
grant execute on function public.is_playlist_owner(uuid) to anon, authenticated;

-- ------------------------------------------------------------------------------
-- 6. Collaboration Share-Link Invite Tokens
-- ------------------------------------------------------------------------------
-- Invite tokens are one-time secrets: the table is NOT world-readable. Only the
-- creator/owner can list invites; public pages resolve a single token through
-- get_collab_invite() (below), which returns just the row for the token you
-- already hold.
create table if not exists public.collab_invites (
  token text primary key default encode(gen_random_bytes(16), 'hex'),
  playlist_id uuid references public.playlists(id) on delete cascade not null,
  created_by uuid references auth.users(id) on delete cascade not null,
  role text check (role in ('editor', 'viewer')) not null default 'editor',
  expires_at timestamptz not null default (now() + interval '7 days'),
  used boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.collab_invites enable row level security;

drop policy if exists "Public can view valid invite tokens" on public.collab_invites;

drop policy if exists "Owners can read their own invites" on public.collab_invites;
create policy "Owners can read their own invites"
  on public.collab_invites for select
  using (created_by = auth.uid() or public.is_playlist_owner(playlist_id));

drop policy if exists "Owners can create invites" on public.collab_invites;
create policy "Owners can create invites"
  on public.collab_invites for insert
  with check (
    exists (
      select 1 from public.playlists p
      where p.id = playlist_id and p.owner_id = auth.uid()
    )
  );

-- ------------------------------------------------------------------------------
-- 7. Server-side Op Application
-- A trigger on playlist_ops applies each accepted op to playlists.tracks,
-- recomputes track_count / total_duration_sec, and bumps version.
-- ------------------------------------------------------------------------------
create or replace function public.apply_playlist_op()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  pl record;
  track jsonb;
  from_idx int;
  to_idx int;
begin
  select * into pl from public.playlists where id = new.playlist_id;
  if not found then
    raise exception 'playlist % not found', new.playlist_id;
  end if;

  if pl.tracks is null then
    pl.tracks := '[]'::jsonb;
  end if;

  case new.op_type
    when 'add_track' then
      track := new.payload->'track';
      if track is null or jsonb_typeof(track) = 'null' then
        raise exception 'add_track op requires payload.track';
      end if;
      if (new.payload->>'position') is not null then
        to_idx := least(greatest((new.payload->>'position')::int, 0), jsonb_array_length(pl.tracks));
        pl.tracks := jsonb_insert(pl.tracks, array[to_idx::text], track);
      else
        pl.tracks := pl.tracks || track;
      end if;

    when 'remove_track' then
      if (new.payload->>'index') is null then
        raise exception 'remove_track op requires payload.index';
      end if;
      from_idx := (new.payload->>'index')::int;
      if from_idx < 0 or from_idx >= jsonb_array_length(pl.tracks) then
        raise exception 'remove_track index out of range';
      end if;
      pl.tracks := pl.tracks - from_idx;

    when 'reorder' then
      from_idx := (new.payload->>'from')::int;
      to_idx := (new.payload->>'to')::int;
      if from_idx < 0 or from_idx >= jsonb_array_length(pl.tracks)
         or to_idx < 0 or to_idx >= jsonb_array_length(pl.tracks) then
        raise exception 'reorder index out of range';
      end if;
      track := pl.tracks->from_idx;
      pl.tracks := pl.tracks - from_idx;
      pl.tracks := jsonb_insert(pl.tracks, array[to_idx::text], track);

    when 'rename' then
      if (new.payload->>'title') is null or length(trim(new.payload->>'title')) = 0 then
        raise exception 'rename op requires payload.title';
      end if;
      pl.title := trim(new.payload->>'title');

    when 'update_meta' then
      if new.payload ? 'description' then
        pl.description := new.payload->>'description';
      end if;
      if new.payload ? 'cover_url' then
        pl.cover_url := nullif(new.payload->>'cover_url', '');
      end if;

    else
      raise exception 'unsupported op_type %', new.op_type;
  end case;

  pl.track_count := jsonb_array_length(pl.tracks);
  pl.total_duration_sec := coalesce((
    select sum((t->>'durationSec')::int)
    from jsonb_array_elements(pl.tracks) t
    where (t->>'durationSec') ~ '^[0-9]+$'
  ), 0);
  pl.version := pl.version + 1;
  pl.updated_at := now();

  update public.playlists
     set title = pl.title,
         description = pl.description,
         cover_url = pl.cover_url,
         tracks = pl.tracks,
         track_count = pl.track_count,
         total_duration_sec = pl.total_duration_sec,
         version = pl.version,
         updated_at = pl.updated_at
   where id = pl.id;

  return new;
end;
$$;

drop trigger if exists playlist_ops_apply on public.playlist_ops;
create trigger playlist_ops_apply
after insert on public.playlist_ops
for each row execute function public.apply_playlist_op();

-- ------------------------------------------------------------------------------
-- 8. Indexes
-- ------------------------------------------------------------------------------
create index if not exists idx_playlist_ops_playlist
  on public.playlist_ops (playlist_id, id);
create index if not exists idx_jam_rooms_active
  on public.jam_rooms (is_active, last_active_at);
create index if not exists idx_playlists_owner_username
  on public.playlists (owner_username);
create index if not exists idx_collab_invites_token
  on public.collab_invites (token);

-- ------------------------------------------------------------------------------
-- 9. Invite redemption (server-side accept flow)
-- ------------------------------------------------------------------------------
-- The old UPDATE policy let ANYONE mark any live invite as used (DoS), and the
-- old insert policy let any authenticated user add any user_id as editor while
-- an unused invite existed. Consumption now happens atomically inside
-- redeem_collab_invite() and joining is only possible through it.
drop policy if exists "Invitee can redeem invite" on public.collab_invites;
drop policy if exists "Invitee can join via invite" on public.playlist_collaborators;

create or replace function public.redeem_collab_invite(p_token text)
returns table (playlist_id uuid, role text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_invite public.collab_invites%rowtype;
  v_uid    uuid := auth.uid();
  v_email  text;
  v_name   text;
begin
  if v_uid is null then
    raise exception 'auth_required' using errcode = '42501';
  end if;

  select * into v_invite
  from public.collab_invites ci
  where ci.token = p_token
  for update;

  if not found then
    raise exception 'invalid_invite' using errcode = 'P0002';
  end if;
  if v_invite.used then
    raise exception 'invite_already_used' using errcode = 'P0002';
  end if;
  if v_invite.expires_at <= now() then
    raise exception 'invite_expired' using errcode = 'P0002';
  end if;

  select u.email, u.raw_user_meta_data ->> 'username'
    into v_email, v_name
  from auth.users u
  where u.id = v_uid;

  insert into public.playlist_collaborators
    (playlist_id, user_id, user_email, username, role, accepted_at)
  values
    (v_invite.playlist_id, v_uid, v_email, coalesce(v_name, split_part(v_email, '@', 1)),
     v_invite.role, now())
  on conflict on constraint playlist_collaborators_pkey
  do update set role = excluded.role, accepted_at = now();

  update public.collab_invites ci set used = true where ci.token = p_token;

  return query select v_invite.playlist_id, v_invite.role;
end;
$$;

revoke all on function public.redeem_collab_invite(text) from public, anon;
grant execute on function public.redeem_collab_invite(text) to authenticated;

-- Public /invite/<token> landing page: resolves only the row matching a token
-- the caller already holds (no table listing, no token enumeration).
create or replace function public.get_collab_invite(p_token text)
returns table (
  playlist_id     uuid,
  role            text,
  expires_at      timestamptz,
  used            boolean,
  playlist_title  text,
  cover_url       text,
  owner_username  text
)
language sql
stable
security definer
set search_path = public
as $$
  select ci.playlist_id, ci.role, ci.expires_at, ci.used,
         p.title, p.cover_url, p.owner_username
  from public.collab_invites ci
  left join public.playlists p on p.id = ci.playlist_id
  where ci.token = p_token
  limit 1;
$$;

revoke all on function public.get_collab_invite(text) from public;
grant execute on function public.get_collab_invite(text) to anon, authenticated;


-- ------------------------------------------------------------------------------
-- 10. Bug Reports System
-- Replaces mailto: with direct persistent Supabase database storage.
-- ------------------------------------------------------------------------------
create table if not exists public.bug_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  username text,
  email text,
  what_happened text not null,
  where_it_happened text not null,
  expected_behaviour text not null,
  app_version text default 'unknown',
  os text default 'unknown',
  device_id text,
  language text default 'en',
  logs jsonb default '[]'::jsonb,
  status text not null default 'open' check (status in ('open', 'investigating', 'resolved', 'closed')),
  admin_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.bug_reports enable row level security;

-- Anyone (authenticated or guest/anon) can submit bug reports
drop policy if exists "Anyone can submit bug reports" on public.bug_reports;
create policy "Anyone can submit bug reports"
  on public.bug_reports for insert
  with check (true);

-- Users can view their own submitted bug reports
drop policy if exists "Users can view their own bug reports" on public.bug_reports;
create policy "Users can view their own bug reports"
  on public.bug_reports for select
  using (auth.uid() is not null and auth.uid() = user_id);

create index if not exists idx_bug_reports_status
  on public.bug_reports (status, created_at desc);
create index if not exists idx_bug_reports_user_id
  on public.bug_reports (user_id);


-- ------------------------------------------------------------------------------
-- 11. Remote App Configuration & Global Kill Switch
-- Allows remote maintenance, global kill switch, and enforcing minimum versions.
-- ------------------------------------------------------------------------------
create table if not exists public.app_config (
  id text primary key default 'global',
  is_killswitch_active boolean not null default false,
  min_supported_version text not null default '1.0.0',
  killswitch_title text not null default 'App Temporarily Unavailable',
  killswitch_title_ar text not null default 'التطبيق غير متاح مؤقتًا',
  killswitch_message text not null default 'Sadda is currently undergoing scheduled maintenance or updates. Please check back shortly.',
  killswitch_message_ar text not null default 'يخضع تطبيق صدى للصيانة المجدولة حاليًا. يرجى المحاولة بعد قليل.',
  download_url text,
  updated_at timestamptz not null default now()
);

alter table public.app_config enable row level security;

-- Everyone can read the public app config status
drop policy if exists "Public can read app config" on public.app_config;
create policy "Public can read app config"
  on public.app_config for select
  using (true);

-- Seed default global configuration row if not present
insert into public.app_config (
  id,
  is_killswitch_active,
  min_supported_version,
  killswitch_title,
  killswitch_title_ar,
  killswitch_message,
  killswitch_message_ar
) values (
  'global',
  false,
  '1.0.0',
  'App Temporarily Unavailable',
  'التطبيق غير متاح مؤقتًا',
  'Sadda is currently undergoing scheduled maintenance or updates. Please check back shortly.',
  'يخضع تطبيق صدى للصيانة المجدولة حاليًا. يرجى المحاولة بعد قليل.'
) on conflict (id) do nothing;


-- ------------------------------------------------------------------------------
-- 12. Banned Entities & Remote Revocation
-- Remotely ban specific users (by ID / email), hardware/device IDs, or cracked clients.
-- ------------------------------------------------------------------------------
create table if not exists public.banned_entities (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (target_type in ('user_id', 'email', 'device_id', 'all')),
  target_value text not null,                       -- e.g. user uuid, email, or device identifier
  reason text not null default 'Access has been revoked by administration.',
  reason_ar text not null default 'تم تعليق إمكانية الوصول إلى التطبيق من قبل الإدارة.',
  is_banned boolean not null default true,
  banned_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.banned_entities enable row level security;

-- Client apps can query banned entities for real-time validation checks
drop policy if exists "Public can read active bans for access verification" on public.banned_entities;
create policy "Public can read active bans for access verification"
  on public.banned_entities for select
  using (is_banned = true);

create index if not exists idx_banned_entities_lookup
  on public.banned_entities (target_type, target_value)
  where is_banned = true;

-- ==============================================================================
-- 13. Music Recommendation Engine — Event Logging & Recommendation Subsystem
-- Implements spec: data model → signal collection → scoring → section generation
-- ==============================================================================

-- Enable pgvector for embedding similarity (optional — falls back to cube/text search if unavailable)
create extension if not exists "vector";
create extension if not exists "pgcrypto";

-- ------------------------------------------------------------------------------
-- 13.1 Core event table — most important table in the app
-- ------------------------------------------------------------------------------
create table if not exists public.play_events (
    id              uuid primary key default gen_random_uuid(),
    user_id         uuid not null references auth.users(id) on delete cascade,
    track_id        text not null,                  -- opaque track key (yt_/sc_/sp_/local_...)
    track_title     text not null default '',
    artist_name     text not null default '',
    album_id        text,
    source          text not null default 'unknown', -- 'youtube','spotify','soundcloud','bandcamp','local'
    started_at      timestamptz not null default now(),
    ms_played       integer not null default 0,
    track_duration_ms integer not null default 0,
    completion_pct  real generated always as (ms_played::real / nullif(track_duration_ms,0)) stored,
    skipped         boolean not null default false,   -- ms_played < 30000 AND completion_pct < 0.5
    liked           boolean not null default false,   -- denormalized: was track liked at play time
    context_type    text,                             -- 'playlist','album','artist','radio','search','queue'
    context_id      text,
    device          text,
    shuffle         boolean default false,
    repeat_mode     text
);

create index if not exists idx_play_events_user_time on public.play_events(user_id, started_at desc);
create index if not exists idx_play_events_track on public.play_events(track_id);
create index if not exists idx_play_events_user_track on public.play_events(user_id, track_id);
create index if not exists idx_play_events_skipped on public.play_events(user_id, skipped) where skipped = false;

-- ------------------------------------------------------------------------------
-- 13.2 Explicit signal tables (supplements auth.users + playlists)
-- ------------------------------------------------------------------------------
create table if not exists public.likes (
    user_id uuid not null references auth.users(id) on delete cascade,
    track_id text not null,
    track_title text,
    artist_name text,
    liked_at timestamptz not null default now(),
    primary key (user_id, track_id)
);
create index if not exists idx_likes_user on public.likes(user_id, liked_at desc);

create table if not exists public.follows (
    user_id uuid not null references auth.users(id) on delete cascade,
    artist_id text not null,
    artist_name text not null,
    followed_at timestamptz not null default now(),
    primary key (user_id, artist_id)
);
create index if not exists idx_follows_user on public.follows(user_id);

create table if not exists public.playlist_tracks (
    playlist_id uuid not null references public.playlists(id) on delete cascade,
    track_id text not null,
    added_at timestamptz not null default now(),
    position int not null default 0,
    added_by uuid references auth.users(id) on delete set null,
    primary key (playlist_id, track_id)
);

-- ------------------------------------------------------------------------------
-- 13.3 Item metadata — canonical tracks & artists with embedding vectors
-- Populated by batch ingestion from listening data + external catalog lookups.
-- ------------------------------------------------------------------------------
create table if not exists public.tracks_meta (
    id text primary key,                            -- same opaque key as play_events.track_id
    title text not null,
    artist_id text,
    artist_name text,
    album_id text,
    album_name text,
    duration_ms int,
    isrc text,
    embedding vector(128),                          -- pgvector; null until batch computes
    tempo real,
    energy real,
    valence real,
    danceability real,
    acousticness real,
    genre_tags text[],
    release_date date,
    global_play_count bigint not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index if not exists idx_tracks_meta_artist on public.tracks_meta(artist_id);
create index if not exists idx_tracks_meta_genre on public.tracks_meta using gin (genre_tags);
-- HNSW index for fast ANN; only created if vector extension available
-- (safe to keep — ignored if embedding is null)
-- create index if not exists idx_tracks_meta_embedding on public.tracks_meta using hnsw (embedding vector_cosine_ops);

create table if not exists public.artists_meta (
    id text primary key,                            -- normalized lowercase artist name or external id
    name text not null,
    genre_tags text[],
    embedding vector(128),
    related_artist_ids text[],                      -- precomputed top-30 nearest neighbors cache
    image_url text,
    global_play_count bigint not null default 0,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create index if not exists idx_artists_meta_name on public.artists_meta(name);

-- ------------------------------------------------------------------------------
-- 13.4 Precomputed recommendation caches — batch layer writes, serving reads
-- These are NEVER computed at request time; home page only does cache lookups.
-- ------------------------------------------------------------------------------
create table if not exists public.user_cf_recommendations (
    user_id uuid not null references auth.users(id) on delete cascade,
    track_id text not null,
    score real not null,
    rank int not null,
    generated_at timestamptz not null default now(),
    primary key (user_id, track_id)
);
create index if not exists idx_user_cf_user_rank on public.user_cf_recommendations(user_id, rank);

create table if not exists public.track_similarity_cache (
    track_id text not null,
    similar_track_id text not null,
    score real not null,
    rank int not null,
    generated_at timestamptz not null default now(),
    primary key (track_id, similar_track_id)
);
create index if not exists idx_track_sim_track on public.track_similarity_cache(track_id, rank);

create table if not exists public.user_top_mixes (
    user_id uuid not null references auth.users(id) on delete cascade,
    mix_index int not null,                         -- 0..k-1
    title text not null,                            -- e.g. "Chill Mix"
    genre_tag text,
    centroid vector(128),                           -- cluster centroid
    track_ids text[] not null default '{}',         -- ordered 50 track keys (real + CF fill-in)
    cover_url text,
    generated_at timestamptz not null default now(),
    primary key (user_id, mix_index)
);

create table if not exists public.user_recommendation_shelf_cache (
    user_id uuid not null references auth.users(id) on delete cascade,
    shelf_type text not null check (shelf_type in ('recommended_stations','more_like','daily_mixes','jump_back_in','top_mixes','albums_featuring','favourite_artists','recents')),
    payload jsonb not null default '[]'::jsonb,
    generated_at timestamptz not null default now(),
    expires_at timestamptz not null default (now() + interval '6 hours'),
    primary key (user_id, shelf_type)
);
create index if not exists idx_shelf_cache_user on public.user_recommendation_shelf_cache(user_id);
create index if not exists idx_shelf_cache_expiry on public.user_recommendation_shelf_cache(expires_at);

-- ------------------------------------------------------------------------------
-- 13.5 RLS — play_events and likes are private per user; caches are user-owned
-- ------------------------------------------------------------------------------
alter table public.play_events enable row level security;
alter table public.likes enable row level security;
alter table public.follows enable row level security;
alter table public.playlist_tracks enable row level security;
alter table public.tracks_meta enable row level security;
alter table public.artists_meta enable row level security;
alter table public.user_cf_recommendations enable row level security;
alter table public.track_similarity_cache enable row level security;
alter table public.user_top_mixes enable row level security;
alter table public.user_recommendation_shelf_cache enable row level security;

drop policy if exists "Users manage own play events" on public.play_events;
create policy "Users manage own play events" on public.play_events for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage own likes" on public.likes;
create policy "Users manage own likes" on public.likes for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage own follows" on public.follows;
create policy "Users manage own follows" on public.follows for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Playlist tracks readable by collaborators" on public.playlist_tracks;
create policy "Playlist tracks readable by collaborators" on public.playlist_tracks for select using (
  exists (select 1 from public.playlists p where p.id = playlist_id and (p.owner_id = auth.uid() or exists (
    select 1 from public.playlist_collaborators pc where pc.playlist_id = playlist_id and pc.user_id = auth.uid()
  )))
);
drop policy if exists "Playlist tracks writable by editors" on public.playlist_tracks;
create policy "Playlist tracks writable by editors" on public.playlist_tracks for all using (
  exists (select 1 from public.playlists p where p.id = playlist_id and (p.owner_id = auth.uid() or exists (
    select 1 from public.playlist_collaborators pc where pc.playlist_id = playlist_id and pc.user_id = auth.uid() and pc.role in ('owner','editor')
  )))
) with check (
  exists (select 1 from public.playlists p where p.id = playlist_id and (p.owner_id = auth.uid() or exists (
    select 1 from public.playlist_collaborators pc where pc.playlist_id = playlist_id and pc.user_id = auth.uid() and pc.role in ('owner','editor')
  )))
);

drop policy if exists "Public can read tracks_meta" on public.tracks_meta;
create policy "Public can read tracks_meta" on public.tracks_meta for select using (true);
-- NOTE: there is deliberately NO client-facing write policy on tracks_meta.
-- The recommendation batch job uses the service_role key, which bypasses RLS.
-- A previous revision granted `for all using (true) with check (true)` here, which
-- would have made the table publicly writable/deletable by any anonymous client.
drop policy if exists "Service can write tracks_meta" on public.tracks_meta;

drop policy if exists "Public can read artists_meta" on public.artists_meta;
create policy "Public can read artists_meta" on public.artists_meta for select using (true);
-- No client-facing write policy — see the tracks_meta note above.
drop policy if exists "Service can write artists_meta" on public.artists_meta;

drop policy if exists "Public can read similarity cache" on public.track_similarity_cache;
create policy "Public can read similarity cache" on public.track_similarity_cache for select using (true);
-- No client-facing write policy — see the tracks_meta note above.
drop policy if exists "Service can write similarity cache" on public.track_similarity_cache;

drop policy if exists "Users read own cf recs" on public.user_cf_recommendations;
create policy "Users read own cf recs" on public.user_cf_recommendations for select using (auth.uid() = user_id);
-- No client-facing write policy — the batch job writes with service_role.
drop policy if exists "Service writes cf recs" on public.user_cf_recommendations;

drop policy if exists "Users manage own top mixes" on public.user_top_mixes;
create policy "Users manage own top mixes" on public.user_top_mixes for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage own shelf cache" on public.user_recommendation_shelf_cache;
create policy "Users manage own shelf cache" on public.user_recommendation_shelf_cache for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ------------------------------------------------------------------------------
-- 13.6 Server-side helpers: decay & signal weight as SQL functions
-- ------------------------------------------------------------------------------
create or replace function public.signal_weight(
  p_ms_played int,
  p_duration_ms int,
  p_skipped boolean,
  p_liked boolean,
  p_added_to_playlist boolean,
  p_followed boolean,
  p_repeat_count int
) returns real
language plpgsql immutable as $$
declare
  w real := 0;
  pct real;
begin
  if p_skipped then
    w := -1.0;
  else
    pct := case when p_duration_ms > 0 then p_ms_played::real / p_duration_ms else 0 end;
    if pct > 0.9 then w := 1.0;
    elsif pct > 0.5 then w := 0.6;
    else w := 0.2;
    end if;
  end if;
  if p_liked then w := w + 2.0; end if;
  if p_added_to_playlist then w := w + 1.5; end if;
  if p_followed then w := w + 1.0; end if;
  if p_repeat_count > 0 then w := w + least(p_repeat_count * 0.5, 2.0); end if;
  return w;
end;$$;

create or replace function public.recency_decay(
  p_started_at timestamptz,
  p_half_life_days real
) returns real
language sql immutable as $$
  select pow(0.5, greatest(extract(epoch from (now() - p_started_at))/86400.0, 0) / p_half_life_days);
$$;

-- Decayed weight sugar for favourite-artists ranking (21-day half-life)
create or replace view public.v_user_artist_scores as
select
  pe.user_id,
  lower(pe.artist_name) as artist_key,
  min(pe.artist_name) as artist_name,
  sum(
    public.signal_weight(pe.ms_played, pe.track_duration_ms, pe.skipped, pe.liked, false, false, 0)
    * public.recency_decay(pe.started_at, 21.0)
  ) as decayed_score,
  count(*) as play_count,
  max(pe.started_at) as last_played_at
from public.play_events pe
where pe.started_at > now() - interval '90 days'
  and pe.artist_name is not null and pe.artist_name <> ''
group by pe.user_id, lower(pe.artist_name);

-- Jump Back In helper: contexts (album/playlist/artist) by recency decay
create or replace view public.v_user_contexts_jump_back_in as
select
  pe.user_id,
  pe.context_type,
  pe.context_id,
  max(pe.started_at) as last_played,
  count(*) filter (where not pe.skipped) as engaged_plays,
  avg(public.signal_weight(pe.ms_played, pe.track_duration_ms, pe.skipped, pe.liked, false, false, 0)) as avg_weight
from public.play_events pe
where pe.started_at > now() - interval '30 days'
  and pe.context_type is not null and pe.context_id is not null
group by pe.user_id, pe.context_type, pe.context_id;

