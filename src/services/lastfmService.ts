import { Track } from '../types';
import { createLogger } from '../utils/logger';
import { resolveHighResArtistImage, resolveTrackCover, normalizeLastFmImageUrl } from './catalogService';
import type { LastFmImage } from './catalog/core';

const log = createLogger('Lastfm');

const API_ROOT = 'https://ws.audioscrobbler.com/2.0/';
const AUTH_URL = 'https://www.last.fm/api/auth/';

// API key and request signing live in lastfmClient.ts (the secret never
// enters the JS bundle; signatures are computed in Rust).

const SESSION_STORAGE_KEY = 'sadda_lastfm_session_v1';

export interface LastfmSession {
  sessionKey: string;
  username: string;
}

export interface LastfmUserProfile {
  username: string;
  realName: string;
  realname?: string;
  avatar: string;
  playcount: number;
  artistCount?: number;
  albumCount?: number;
  trackCount?: number;
  registeredDate?: string;
  registered?: number;
  url?: string;
  country?: string;
}

// Low-level Last.fm transport lives in services/lastfmClient.ts (single
// implementation shared with catalogService's fallback lookups).
import {
  lfmFetch as lfmApiGet,
  lfmSignedFetch as lfmApiSignedGet,
  resolveLfmApiKey,
  lfmSignedPost as lfmApiSignedPost,
  LastfmError,
  LFM_AUTH_ERROR_CODES,
} from './lastfmClient';
import type { SendOutcome } from './pendingScrobbles';
export { md5hex } from './lastfmClient';

function cleanLfmImageUrl(url?: string): string | undefined {
  const norm = normalizeLastFmImageUrl(url);
  return norm || undefined;
}

async function apiGet(params: Record<string, string>): Promise<any> {
  return lfmApiGet(params.method, Object.fromEntries(Object.entries(params).filter(([k]) => k !== 'method')));
}

async function apiSignedGet(method: string, params: Record<string, string> = {}): Promise<any> {
  return lfmApiSignedGet(method, params);
}

async function apiSignedPost(method: string, params: Record<string, string> = {}): Promise<any> {
  return lfmApiSignedPost(method, params);
}

/* ---------------------------------------------------------------------- */
/* Auth (token flow)                                                       */
/* ---------------------------------------------------------------------- */

export async function getLfmAuthToken(): Promise<string> {
  log.info('Requesting Last.fm auth token');
  const data = await apiSignedGet('auth.getToken');
  if (typeof data?.token === 'string' && data.token) return data.token;
  throw new Error(data?.message || 'Could not reach Last.fm.');
}

export function buildLastfmAuthUrl(token: string): string {
  return `${AUTH_URL}?api_key=${encodeURIComponent(resolveLfmApiKey())}&token=${encodeURIComponent(token)}`;
}

export async function getLfmSession(token: string): Promise<{ session: LastfmSession | null; rawData?: { message?: string } & Record<string, unknown> }> {
  try {
    const data = await apiSignedGet('auth.getSession', { token });
    log.info('auth.getSession raw response:', data);
    const key = data?.session?.key;
    if (typeof key === 'string' && key) {
      const session: LastfmSession = { sessionKey: key, username: String(data.session.name || '') };
      setStoredLfmSession(session);
      return { session, rawData: data };
    }
    return { session: null, rawData: data };
  } catch (e) {
    log.warn('getLfmSession caught exception:', e);
    if (e instanceof Error && /not configured/i.test(e.message)) {
      throw e;
    }
    return { session: null, rawData: { error: -1, message: e instanceof Error ? e.message : 'Network error' } };
  }
}

/* ---------------------------------------------------------------------- */
/* Profile                                                                 */
/* ---------------------------------------------------------------------- */

export async function fetchLfmUserInfo(username: string): Promise<LastfmUserProfile> {
  const data = await apiGet({ method: 'user.getinfo', user: username });
  const u = data?.user;
  if (!u?.name) throw new Error('Last.fm user not found.');
  const imgs = Array.isArray(u.image) ? (u.image as Array<{ '#text': string }>) : [];
  const avatar = imgs.map(i => i && i['#text']).filter(Boolean).pop() || '';

  let registeredDate = '';
  if (u.registered?.unixtime) {
    const d = new Date(Number(u.registered.unixtime) * 1000);
    registeredDate = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  }

  return {
    username: String(u.name),
    realName: typeof u.realname === 'string' && u.realname ? u.realname : String(u.name),
    avatar,
    playcount: Number(u.playcount || 0),
    artistCount: Number(u.artist_count || 0),
    albumCount: Number(u.album_count || 0),
    trackCount: Number(u.track_count || 0),
    registeredDate,
    country: u.country && u.country !== 'None' ? u.country : undefined,
  };
}

/**
 * Fetch the user's authentic recent scrobbles directly from Last.fm
 */
export async function fetchLfmRecentTracks(username: string, limit = 50): Promise<Track[]> {
  try {
    const data = await apiGet({
      method: 'user.getrecenttracks',
      user: username,
      limit: String(limit),
      extended: '1',
    });

    const rawTracks = data?.recenttracks?.track;
    if (!rawTracks) return [];
    const list = Array.isArray(rawTracks) ? rawTracks : [rawTracks];

    const tracks: Track[] = [];
    for (const t of list) {
      if (!t) continue;
      const title = String(t.name || '').trim();
      const artist = typeof t.artist === 'string'
        ? t.artist
        : String(t.artist?.name || t.artist?.['#text'] || '').trim();
      if (!title || !artist) continue;

      const imgs = Array.isArray(t.image) ? t.image : [];
      const rawCover = imgs.map((i: LastFmImage) => i && i['#text']).filter(Boolean).pop();
      const coverUrl = cleanLfmImageUrl(rawCover);
      const dateText = t.date?.['#text'] || t.date?.uts;

      tracks.push({
        id: `lfm_${artist.toLowerCase()}_${title.toLowerCase()}`,
        t: title,
        a: artist,
        d: '--:--',
        album: typeof t.album === 'string' ? t.album : String(t.album?.['#text'] || ''),
        coverUrl,
        playedAt: dateText
          ? new Date(t.date?.uts ? Number(t.date.uts) * 1000 : dateText).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })
          : undefined,
      });
    }

    // Resolve missing covers in parallel
    await Promise.allSettled(
      tracks.slice(0, 25).map(async (tr) => {
        if (!tr.coverUrl) {
          const resolved = await resolveTrackCover(tr.a, tr.t, tr.album);
          if (resolved) tr.coverUrl = resolved;
        }
      })
    );

    return tracks;
  } catch (err) {
    log.warn('Failed to fetch Last.fm recent tracks', err);
    return [];
  }
}

/**
 * Fetch the user's top favorite artists directly from Last.fm
 */
export async function fetchLfmTopArtists(
  username: string,
  period = '1month',
  limit = 30
): Promise<Array<{ id: string; name: string; playcount: number; imageUrl?: string }>> {
  try {
    const data = await apiGet({
      method: 'user.gettopartists',
      user: username,
      period,
      limit: String(limit),
    });

    const rawArtists = data?.topartists?.artist;
    if (!rawArtists) return [];
    const list = Array.isArray(rawArtists) ? rawArtists : [rawArtists];

    const mapped = list
      .map((a: { name?: string; playcount?: string | number; image?: LastFmImage[] }, idx: number) => {
        const name = String(a.name || '').trim();
        const playcount = Number(a.playcount || 0);
        const imgs = Array.isArray(a.image) ? a.image : [];
        const rawImg = imgs.map((i: LastFmImage) => i && i['#text']).filter(Boolean).pop();
        const imageUrl = cleanLfmImageUrl(rawImg);

        return {
          id: `lfm_artist_${name.toLowerCase()}_${idx}`,
          name,
          playcount,
          imageUrl,
        };
      })
      .filter((a) => a.name.length > 0);

    // Resolve missing artist images in parallel
    await Promise.allSettled(
      mapped.map(async (art) => {
        if (!art.imageUrl) {
          const resolved = await resolveHighResArtistImage(art.name);
          if (resolved) art.imageUrl = resolved;
        }
      })
    );

    return mapped;
  } catch (err) {
    log.warn('Failed to fetch Last.fm top artists', err);
    return [];
  }
}

/**
 * Fetch the user's top tracks directly from Last.fm
 */
export async function fetchLfmTopTracks(
  username: string,
  period = '1month',
  limit = 30
): Promise<Track[]> {
  try {
    const data = await apiGet({
      method: 'user.gettoptracks',
      user: username,
      period,
      limit: String(limit),
    });

    const rawTracks = data?.toptracks?.track;
    if (!rawTracks) return [];
    const list = Array.isArray(rawTracks) ? rawTracks : [rawTracks];

    const mapped: Track[] = list
      .map((t: { name?: string; artist?: string | { name?: string; '#text'?: string }; playcount?: string | number; image?: LastFmImage[] }, idx: number) => {
        const title = String(t.name || '').trim();
        const artist = typeof t.artist === 'string'
          ? t.artist
          : String(t.artist?.name || t.artist?.['#text'] || '').trim();
        const playcount = Number(t.playcount || 0);
        const imgs = Array.isArray(t.image) ? t.image : [];
        const rawCover = imgs.map((i: LastFmImage) => i && i['#text']).filter(Boolean).pop();
        const coverUrl = cleanLfmImageUrl(rawCover);

        return {
          id: `lfm_top_${artist.toLowerCase()}_${title.toLowerCase()}_${idx}`,
          t: title,
          a: artist,
          d: '--:--',
          coverUrl,
          playedAt: playcount > 0 ? `${playcount.toLocaleString()} scrobbles` : undefined,
        };
      })
      .filter((t: Track) => t.t && t.a);

    // Resolve missing track covers in parallel
    await Promise.allSettled(
      mapped.map(async (tr) => {
        if (!tr.coverUrl) {
          const resolved = await resolveTrackCover(tr.a, tr.t);
          if (resolved) tr.coverUrl = resolved;
        }
      })
    );

    return mapped;
  } catch (err) {
    log.warn('Failed to fetch Last.fm top tracks', err);
    return [];
  }
}

/* ---------------------------------------------------------------------- */
/* Scrobbling / Now Playing                                                */
/* ---------------------------------------------------------------------- */

export async function updateLastfmNowPlaying(
  session: LastfmSession,
  track: { title: string; artist: string; album?: string; durationMs?: number }
): Promise<boolean> {
  try {
    const res = await apiSignedPost('track.updateNowPlaying', {
      artist: track.artist,
      track: track.title,
      album: track.album || '',
      duration: track.durationMs ? String(Math.max(30, Math.round(track.durationMs / 1000))) : '',
      sk: session.sessionKey,
    });
    if (res?.error) {
      log.warn('updateNowPlaying rejected by Last.fm', { code: res.error, message: res.message });
      return false;
    }
    return true;
  } catch (e) {
    log.warn('updateNowPlaying failed', e);
    return false;
  }
}

/**
 * Last.fm error codes worth retrying later: 11 service offline,
 * 16 temporarily unavailable, 29 rate limit exceeded. Session-auth codes
 * (LFM_AUTH_ERROR_CODES) are retried too: a re-login makes them succeed.
 */
const LFM_TRANSIENT_ERROR_CODES = [11, 16, 29, ...LFM_AUTH_ERROR_CODES];

/** Classify a Last.fm response/error for the pending-scrobble queue. */
export function classifyLastfmFailure(errorCode: number | undefined): SendOutcome {
  if (errorCode === undefined) return 'retry'; // network, timeout, HTTP 5xx, missing key
  return LFM_TRANSIENT_ERROR_CODES.includes(errorCode) ? 'retry' : 'drop';
}

/** Scrobble with a queue-friendly outcome: ok, retry later, or drop. */
export async function scrobbleLastfmTrackOutcome(
  session: LastfmSession,
  track: { title: string; artist: string; album?: string | null; durationMs?: number },
  timestampSec?: number
): Promise<SendOutcome> {
  try {
    const startTs = timestampSec || Math.floor((Date.now() - (track.durationMs || 180000) / 2) / 1000);
    const res = await apiSignedPost('track.scrobble', {
      artist: track.artist,
      track: track.title,
      album: track.album || '',
      duration: track.durationMs ? String(Math.max(30, Math.round(track.durationMs / 1000))) : '',
      timestamp: String(startTs),
      sk: session.sessionKey,
    });
    if (res?.error) {
      log.warn('scrobble rejected by Last.fm', { code: res.error, message: res.message });
      return classifyLastfmFailure(Number(res.error));
    }
    return 'ok';
  } catch (e) {
    log.warn('scrobble failed', e);
    return classifyLastfmFailure(e instanceof LastfmError ? e.code : undefined);
  }
}

export async function scrobbleLastfmTrack(
  session: LastfmSession,
  track: { title: string; artist: string; album?: string; durationMs?: number },
  timestampSec?: number
): Promise<boolean> {
  return (await scrobbleLastfmTrackOutcome(session, track, timestampSec)) === 'ok';
}

/* ---------------------------------------------------------------------- */
/* Session persistence (used by the player for scrobbling)                  */
/* ---------------------------------------------------------------------- */

export function setStoredLfmSession(session: LastfmSession | null): void {
  try {
    if (session) localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch (e) { log.warn('Could not persist Last.fm session', e); }
}

export function getStoredLfmSession(): LastfmSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.sessionKey && parsed?.username) return { sessionKey: parsed.sessionKey, username: parsed.username };
    }
    // Fallback to checking saved user profile
    const userRaw = localStorage.getItem('sadda_user_profile_v1');
    if (userRaw) {
      const u = JSON.parse(userRaw);
      if (u?.lastfmSessionKey && u?.lastfmUsername) {
        const fallbackSession: LastfmSession = { sessionKey: u.lastfmSessionKey, username: u.lastfmUsername };
        setStoredLfmSession(fallbackSession);
        return fallbackSession;
      }
    }
  } catch (e) { log.warn('Could not read Last.fm session', e); }
  return null;
}

export function clearStoredLfmSession(): void {
  setStoredLfmSession(null);
}