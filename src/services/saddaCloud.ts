import { supabase, isCloudConfigured } from './supabaseClient';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import { Playlist, Track } from '../types';
import { createLogger } from '../utils/logger';

const log = createLogger('SaddaCloud');

/**
 * Malformed escape sequences (e.g. a stray `%` in a pasted link) make
 * decodeURIComponent throw — never let a bad share link crash the caller.
 */
function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * saddaCloud.ts — bridge between the desktop app and the Sadda website backend
 * (Supabase project shared with web/sadda-web). Implements the "publish-on-share"
 * contract from docs/WebsiteAndBackendPlan.md §2:
 *   - playlists stay local until the user explicitly publishes ("Copy link")
 *   - published rows are keyed by local_id for push-sync on later edits
 */

export const SADDA_WEB_URL: string =
  (import.meta.env.VITE_SADDA_WEB_URL as string | undefined)?.replace(/\/+$/, '') || '';

const PUBLISHED_MAP_KEY = 'sadda_published_playlists_v1';

/** Local playlist id -> remote (uuid) id mapping for already-published playlists. */
export function getPublishedRemoteId(localId: string): string | null {
  try {
    const map = JSON.parse(localStorage.getItem(PUBLISHED_MAP_KEY) || '{}');
    return map[localId] || null;
  } catch {
    return null;
  }
}

export function savePublishedRemoteId(localId: string, remoteId: string) {
  try {
    const map = JSON.parse(localStorage.getItem(PUBLISHED_MAP_KEY) || '{}');
    map[localId] = remoteId;
    localStorage.setItem(PUBLISHED_MAP_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

export function playlistUrl(remoteId: string): string {
  return SADDA_WEB_URL
    ? `${SADDA_WEB_URL}/playlist/${remoteId}`
    : `sadda://playlist/${remoteId}`;
}

export function inviteUrl(token: string): string {
  return SADDA_WEB_URL
    ? `${SADDA_WEB_URL}/invite/${encodeURIComponent(token)}`
    : `sadda://invite/${encodeURIComponent(token)}`;
}

/** Map an app Track to the website Track shape (web/src/types/index.ts). */
export function toWebTrack(t: Track) {
  return {
    id: t.id || undefined,
    title: t.t,
    artist: t.a || 'Unknown Artist',
    album: t.album || undefined,
    durationSec: t.durationSec || undefined,
    durationFormatted: t.d || undefined,
    coverUrl: t.coverUrl || undefined,
    sourcePlatform: t.sourcePlatform || undefined,
  };
}

// Perf F4: session cache. `getSessionUser()` was called once per playlist op
// (and per cloud write), each hitting `supabase.auth.getSession()`. The user
// identity only changes on auth events, so cache it + dedupe in-flight calls
// and invalidate on any auth state change. Never throws — callers treat null
// as signed-out, same as before.
let cachedSessionUser: SupabaseUser | null | undefined;
let inflightSessionUser: Promise<SupabaseUser | null> | null = null;
let sessionInvalidationInstalled = false;

function ensureSessionInvalidation(): void {
  if (sessionInvalidationInstalled) return;
  sessionInvalidationInstalled = true;
  try {
    supabase.auth.onAuthStateChange(() => {
      cachedSessionUser = undefined;
      inflightSessionUser = null;
    });
  } catch {
    // Auth listener unavailable — worst case is the old per-call behavior.
    sessionInvalidationInstalled = false;
  }
}

export async function getSessionUser(): Promise<SupabaseUser | null> {
  if (!isCloudConfigured()) return null;
  ensureSessionInvalidation();
  if (cachedSessionUser !== undefined) return cachedSessionUser;
  if (!inflightSessionUser) {
    inflightSessionUser = (async () => {
      const { data } = await supabase.auth.getSession();
      return data.session?.user ?? null;
    })();
  }
  try {
    cachedSessionUser = await inflightSessionUser;
  } finally {
    inflightSessionUser = null;
  }
  return cachedSessionUser;
}

/**
 * Publish (or re-publish) a playlist snapshot. "Copy playlist link" is the only
 * path that creates a server row — nothing is uploaded speculatively.
 */
export async function publishPlaylist(playlist: Playlist, tracks: Track[]): Promise<string> {
  const user = await getSessionUser();
  if (!user) throw new Error('auth_required');

  const webTracks = tracks.map(toWebTrack);
  const totalDurationSec = webTracks.reduce((acc, t) => acc + (t.durationSec || 0), 0);
  const existing = getPublishedRemoteId(playlist.id);

  const base = {
    owner_id: user.id,
    owner_username:
      (user.user_metadata?.username as string) ||
      user.email?.split('@')[0] ||
      'sadda-user',
    title: playlist.title,
    description: playlist.desc,
    cover_url: playlist.coverUrl || null,
    tracks: webTracks,
    track_count: webTracks.length,
    total_duration_sec: totalDurationSec,
  };

  let remoteId: string;
  if (existing) {
    const { error } = await supabase
      .from('playlists')
      .update({ ...base })
      .eq('id', existing);
    if (error) throw error;
    remoteId = existing;
  } else {
    const { data, error } = await supabase
      .from('playlists')
      .insert({ ...base, local_id: playlist.id })
      .select('id')
      .single();
    if (error) throw error;
    remoteId = data.id;
    savePublishedRemoteId(playlist.id, remoteId);
  }
  log.info('Playlist published', { localId: playlist.id, remoteId });
  return remoteId;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Extract a shared playlist id from any Sadda playlist link format:
 *   - https://configured-web-host/playlist/<id>
 *   - sadda://playlist/<id>  (deep link, optional ?action=add)
 *   - a bare playlist uuid
 * Returns null if the input is not a Sadda playlist link/id.
 */
export function parseSaddaPlaylistLink(input: string): string | null {
  if (!input) return null;
  const q = input.trim();
  if (!q) return null;

  // Deep link: sadda://playlist/<id>
  const deepMatch = q.match(/^sadda:\/\/playlist\/([^/?#]+)/i);
  if (deepMatch) {
    return safeDecodeSegment(deepMatch[1]) || null;
  }

  // Web URL: any host followed by /playlist/<id> — only for known sadda hosts or generic /playlist/ path
  if (/^https?:\/\//i.test(q)) {
    try {
      const url = new URL(q);
      const isSaddaHost = /(^|\.)sadda\.app$/i.test(url.hostname) || /sadda/i.test(url.hostname);
      const pathMatch = url.pathname.match(/\/playlist\/([^/?#]+)/i);
      if (pathMatch && isSaddaHost) {
        return safeDecodeSegment(pathMatch[1]) || null;
      }
    } catch {
      /* not a valid URL */
    }
    return null;
  }

  // Bare playlist id (uuid)
  if (UUID_RE.test(q)) return q;

  return null;
}

/** Map website Track shape to the app's compact Track shape. */
interface SaddaWebTrack {
  id?: string;
  title?: string;
  artist?: string;
  album?: string;
  durationFormatted?: string;
  durationSec?: number;
  coverUrl?: string;
  sourcePlatform?: string;
}

function mapWebTracksToAppTracks(webTracks: SaddaWebTrack[]): Track[] {
  return (webTracks || []).map((w: SaddaWebTrack, idx: number) => ({
    id: w.id || `sadda_${idx}`,
    t: w.title || '',
    a: w.artist || 'Unknown Artist',
    album: w.album,
    d: w.durationFormatted,
    durationSec: w.durationSec,
    coverUrl: w.coverUrl,
    sourcePlatform: w.sourcePlatform,
  }));
}

export interface SharedPlaylistResult {
  id: string;
  title: string;
  description?: string;
  coverUrl?: string;
  ownerUsername?: string;
  trackCount: number;
  tracks: Track[];
}

/**
 * Resolve a shared Sadda playlist from a link pasted into the search bar.
 * Strategy: try the website API first (GET /api/playlists/<id>), then fall back
 * to reading directly from the shared Supabase backend.
 */
export async function resolveSharedPlaylistFromLink(
  linkOrId: string,
  signal?: AbortSignal,
): Promise<SharedPlaylistResult | null> {
  const playlistId = parseSaddaPlaylistLink(linkOrId);
  if (!playlistId) return null;

  // 1. Primary: website API endpoint (same route the web app uses)
  if (SADDA_WEB_URL) try {
    const res = await fetch(
      `${SADDA_WEB_URL}/api/playlists/${encodeURIComponent(playlistId)}`,
      { headers: { Accept: 'application/json' }, signal }
    );
    if (res.ok) {
      const data = await res.json();
      if (data && !data.error) {
        const tracks = mapWebTracksToAppTracks(data.tracks || []);
        log.info('Shared playlist resolved via web API', { playlistId, tracks: tracks.length });
        return {
          id: data.id || playlistId,
          title: data.title || 'Sadda Playlist',
          description: data.description || undefined,
          coverUrl: data.coverUrl || undefined,
          ownerUsername: data.ownerUsername || undefined,
          trackCount: data.trackCount ?? tracks.length,
          tracks,
        };
      }
    } else if (res.status !== 404) {
      log.warn('Web API returned non-404 error, will try Supabase fallback', {
        playlistId,
        status: res.status,
      });
    }
  } catch (err) {
    log.warn('Web API fetch failed, falling back to Supabase', { playlistId, err });
  }

  // 2. Fallback: read straight from Supabase (shared with the website backend)
  signal?.throwIfAborted();
  const remote = await fetchRemotePlaylist(playlistId, signal);
  if (remote) {
    return {
      id: remote.id,
      title: remote.title,
      description: remote.description,
      coverUrl: remote.coverUrl,
      ownerUsername: remote.ownerUsername,
      trackCount: remote.tracks.length,
      tracks: remote.tracks,
    };
  }

  log.warn('Shared playlist could not be resolved', { playlistId });
  return null;
}

/** Fetch a published playlist from the website backend and map back to app Tracks. */
export async function fetchRemotePlaylist(
  remoteId: string,
  signal?: AbortSignal,
): Promise<{
  id: string;
  title: string;
  description?: string;
  coverUrl?: string;
  ownerUsername?: string;
  tracks: Track[];
} | null> {
  const request = supabase.from('playlists')
    .select('id, title, description, cover_url, owner_username, tracks')
    .eq('id', remoteId);
  const { data, error } = await (signal ? request.abortSignal(signal) : request).single();
  if (error || !data) {
    log.warn('fetchRemotePlaylist failed', { remoteId, error });
    return null;
  }
  const tracks: Track[] = mapWebTracksToAppTracks(data.tracks);
  return {
    id: data.id,
    title: data.title,
    description: data.description || '',
    coverUrl: data.cover_url || '',
    ownerUsername: data.owner_username || undefined,
    tracks,
  };
}

/** Link a published playlist into the signed-in user's library (web "Add to Library"). */
export async function addToUserLibrary(remoteId: string): Promise<boolean> {
  const user = await getSessionUser();
  if (!user) return false;
  const { error } = await supabase
    .from('user_libraries')
    .upsert({ user_id: user.id, playlist_id: remoteId });
  if (error) {
    log.warn('addToUserLibrary failed', error);
    return false;
  }
  return true;
}

export type AcceptInviteResult =
  | { ok: true; playlistId: string; role: string }
  | { ok: false; reason: 'auth_required' | 'invalid' | 'used' | 'expired' | 'error' };

/**
 * Redeem a collaboration invite token: verify against collab_invites, mark it
 * used, and add the signed-in user as a collaborator with the invite's role.
 */
export async function acceptCollabInvite(token: string): Promise<AcceptInviteResult> {
  const user = await getSessionUser();
  if (!user) return { ok: false, reason: 'auth_required' };

  // Redemption is a single server-side transaction: it validates the token,
  // checks expiry/single-use, inserts the collaborator for auth.uid() and burns
  // the invite — all under a row lock.
  //
  // The previous client-side flow (SELECT the token -> UPDATE used=true ->
  // UPSERT the collaborator) required `collab_invites` to be world-readable and
  // let ANY authenticated user add ANY user_id as an editor, or simply burn
  // somebody else's invite.
  const { data, error } = await supabase.rpc('redeem_collab_invite', { p_token: token });

  if (error) {
    const msg = `${error.message || ''} ${error.details || ''}`.toLowerCase();
    if (msg.includes('already_used')) return { ok: false, reason: 'used' };
    if (msg.includes('expired')) return { ok: false, reason: 'expired' };
    if (msg.includes('invalid_invite')) return { ok: false, reason: 'invalid' };
    if (msg.includes('auth_required')) return { ok: false, reason: 'auth_required' };
    log.warn('acceptCollabInvite failed', error);
    return { ok: false, reason: 'error' };
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row?.playlist_id) return { ok: false, reason: 'error' };

  log.info('Collab invite accepted', { playlistId: row.playlist_id, role: row.role });
  return { ok: true, playlistId: row.playlist_id, role: row.role };
}

/**
 * Generate a new collaboration invite link for a playlist.
 * If the playlist has not yet been published to Sadda Cloud, publishes it first.
 */
export async function createCollabInvite(
  playlist: Playlist,
  tracks: Track[],
  role: 'editor' | 'viewer' = 'editor'
): Promise<string> {
  const user = await getSessionUser();
  if (!user) throw new Error('auth_required');

  // 1. Ensure playlist is published to get remote UUID
  let remoteId = getPublishedRemoteId(playlist.id);
  if (!remoteId) {
    remoteId = await publishPlaylist(playlist, tracks);
  }

  // 2. Generate invite row in collab_invites
  const { data, error } = await supabase
    .from('collab_invites')
    .insert({
      playlist_id: remoteId,
      created_by: user.id,
      role,
    })
    .select('token')
    .single();

  if (error || !data?.token) {
    log.warn('createCollabInvite failed', error);
    throw error || new Error('invite_creation_failed');
  }

  const link = inviteUrl(data.token);
  log.info('Collab invite created', { playlistId: remoteId, role, token: data.token, link });
  return link;
}

