import { Track } from '../types';
import { TauriBackendService, isTauriEnvironment } from '../utils/tauriBackend';
import { resolveHighResArtistImage } from './catalogService';
import { fetchLfmTopArtists, fetchLfmRecentTracks } from './lastfmService';
import { isLegitArtist, extractRealArtistAndTitle } from '../utils/artistFilter';
import { createLogger } from '../utils/logger';
import { localStorageLru } from '../lib/lruCache';
import { signalWeight as computeSignalWeight, recencyDecay } from './recommendation/signalWeight';

const log = createLogger('FavoriteArtists');

// Shares the same bounded namespace as the generic resolver (catalogService),
// so avatar results written here are read there and vice versa.
const artistImageLru = localStorageLru('sadda_artist_img_', { max: 300, ttlMs: 90 * 24 * 60 * 60 * 1000 });

/**
 * Spec alignment:
 *  - signal_weight (§2.3): completion + like + playlist + follow + repeat bonuses
 *  - recency_decay (§3.3): 0.5^(days/21)  21-day half-life for favourite artists
 *  - previously used 30-day half-life; now corrected to 21 per spec
 */

export interface PlayEvent {
  artist_id: string;
  artist_name: string;
  played_at: string | number | Date;
  ms_played: number;
  track_duration_ms?: number;
  coverUrl?: string;
}

export interface FavoriteArtist {
  id: string;
  name: string;
  imageUrl?: string;
  type: 'Artist';
  playCount: number;
  score: number;
}

import { getPlayEventsStorageKey, getStoredAuthUserId } from '../utils/playlistStorage';

const PLAY_HISTORY_STORAGE_KEY = 'sadda_play_events_v1';

/** Resolve the history key for the current account (falls back to the caller's override). */
function resolveHistoryKey(userId?: string | null): string {
  const id = (userId ?? getStoredAuthUserId()) || null;
  return getPlayEventsStorageKey(id);
}

/**
 * One-time move of the legacy global history into the owner's scoped store so
 * pre-existing users keep their data and the next account never sees it.
 */
function migrateLegacyHistoryOnce(scopedKey: string): void {
  try {
    if (scopedKey === PLAY_HISTORY_STORAGE_KEY) return;
    if (localStorage.getItem(scopedKey) !== null) return;
    const legacyRaw = localStorage.getItem(PLAY_HISTORY_STORAGE_KEY);
    if (!legacyRaw) return;
    localStorage.setItem(scopedKey, legacyRaw);
  } catch { /* best-effort */ }
  try {
    localStorage.removeItem(PLAY_HISTORY_STORAGE_KEY);
  } catch { /* best-effort */ }
}

/**
 * Record a play event with listening duration into local history
 */
export function recordPlayEvent(
  track: Track,
  msPlayed: number,
  trackDurationMs?: number,
  userId?: string | null
): void {
  if (!track) return;
  const { artist: artistName } = extractRealArtistAndTitle(track.a, track.t);
  if (!isLegitArtist(artistName)) {
    return;
  }
  // History is per-account: never write to the shared global key when signed in.
  const historyKey = resolveHistoryKey(userId);
  // Dual write: legacy localStorage for immediate compat + new granular events via recommendation layer
  try {
    migrateLegacyHistoryOnce(historyKey);
    const raw = localStorage.getItem(historyKey);
    const events: PlayEvent[] = raw ? JSON.parse(raw) : [];
    const newEvent: PlayEvent = {
      artist_id: artistName.toLowerCase(),
      artist_name: artistName,
      played_at: new Date().toISOString(),
      ms_played: msPlayed,
      track_duration_ms: trackDurationMs || 210_000,
      coverUrl: track.coverUrl,
    };
    const updated = [newEvent, ...events].slice(0, 300);
    localStorage.setItem(historyKey, JSON.stringify(updated));
  } catch (err) {
    log.debug('Failed to record play event (legacy)', { err });
  }
  // The granular event (SQLite + Supabase) is written by the caller
  // (PlaybackContext) with its playlist/album context. Writing it here too
  // counted every play twice.
}

/**
 * Retrieve play history events for the current account (defaults to 90 days lookback)
 */
export function getPlayHistory(lookbackDays: number = 90, userId?: string | null): PlayEvent[] {
  try {
    const historyKey = resolveHistoryKey(userId);
    migrateLegacyHistoryOnce(historyKey);
    const raw = localStorage.getItem(historyKey);
    if (!raw) return [];
    const events: PlayEvent[] = JSON.parse(raw);
    const cutoff = Date.now() - lookbackDays * 86_400_000;
    return events.filter(
      (e) => isLegitArtist(e.artist_name) && new Date(e.played_at).getTime() >= cutoff
    );
  } catch {
    return [];
  }
}

/**
 * A single play only counts as "real" if the user heard enough
 * of the track (30s threshold, matching Spotify stream counts)
 */
export function isCountedListen(play: PlayEvent, minMs: number = 30_000): boolean {
  return play.ms_played >= minMs;
}

/**
 * Score every artist by blending total plays, exponential recency decay,
 * and completion rate.
 */
export function scoreArtists(
  plays: PlayEvent[],
  { halfLifeDays = 21 }: { halfLifeDays?: number } = {}
): Map<string, { artistName: string; coverUrl?: string; totalPlays: number; countedPlays: number; weightedScore: number; finalScore: number }> {
  const now = Date.now();
  const perArtist = new Map<
    string,
    { artistName: string; coverUrl?: string; totalPlays: number; countedPlays: number; weightedScore: number; finalScore: number }
  >();

  for (const play of plays) {
    if (!isLegitArtist(play.artist_name)) continue;
    const key = (play.artist_id || play.artist_name.toLowerCase()).toLowerCase();
    const entry = perArtist.get(key) || {
      artistName: play.artist_name,
      coverUrl: play.coverUrl,
      totalPlays: 0,
      countedPlays: 0,
      weightedScore: 0,
      finalScore: 0,
    };
    entry.totalPlays += 1;
    if (play.coverUrl && !entry.coverUrl) entry.coverUrl = play.coverUrl;
    // Spec-faithful: use signalWeight * recencyDecay (21-day half-life) even for counted filter
    // Previously simply counted 30s threshold; now matches spec §3.3 decayed_weight formula
    const dur = play.track_duration_ms || 210_000;
    const pct = dur > 0 ? play.ms_played / dur : 0;
    const skipped = play.ms_played < 30_000 && pct < 0.5;
    const sig = computeSignalWeight({ msPlayed: play.ms_played, durationMs: dur, skipped });
    // Only positive signal contributes to favourite-artists ranking; skips actively hurt but we clamp at 0 to avoid negative artist scores dominating
    if (sig > 0) {
      const ageDays = (now - new Date(play.played_at).getTime()) / 86_400_000;
      const recencyWeight = recencyDecay(ageDays, halfLifeDays);
      entry.weightedScore += sig * recencyWeight;
      entry.countedPlays += isCountedListen(play) ? 1 : 0;
    }
    perArtist.set(key, entry);
  }
  // Fold completion rate still as quality multiplier (§3.3 commentary)
  for (const entry of perArtist.values()) {
    const completionRate = entry.totalPlays ? entry.countedPlays / entry.totalPlays : 0;
    entry.finalScore = entry.weightedScore * (0.5 + 0.5 * completionRate);
  }
  return perArtist;
}

/**
 * Build play events from recentlyPlayed & liked tracks if detailed events are scarce
 */
function buildSyntheticEventsFromTracks(
  recentlyPlayed: Track[],
  likedTracks: Track[]
): PlayEvent[] {
  const synthetic: PlayEvent[] = [];
  const now = Date.now();

  recentlyPlayed.forEach((t, idx) => {
    const { artist } = extractRealArtistAndTitle(t.a, t.t);
    if (!isLegitArtist(artist)) return;
    synthetic.push({
      artist_id: artist.toLowerCase(),
      artist_name: artist,
      // Stagger simulated timestamps over the last 14 days
      played_at: new Date(now - idx * 4 * 3_600_000).toISOString(),
      ms_played: 180_000,
      coverUrl: t.coverUrl,
    });
  });

  likedTracks.forEach((t, idx) => {
    const { artist } = extractRealArtistAndTitle(t.a, t.t);
    if (!isLegitArtist(artist)) return;
    synthetic.push({
      artist_id: artist.toLowerCase(),
      artist_name: artist,
      played_at: new Date(now - (idx + 10) * 8 * 3_600_000).toISOString(),
      ms_played: 180_000,
      coverUrl: t.coverUrl,
    });
  });

  return synthetic;
}

/**
 * Public Entry Point: Return the user's top favorite artists, ranked & ready for shelf.
 * Automatically synchronizes with Last.fm when a username is connected!
 */
export async function getFavoriteArtists({
  recentlyPlayed = [],
  likedTracks = [],
  lastfmUsername,
  count = 6,
}: {
  recentlyPlayed?: Track[];
  likedTracks?: Track[];
  lastfmUsername?: string | null;
  count?: number;
} = {}): Promise<FavoriteArtist[]> {
  let plays = getPlayHistory(90);

  // 1. If Last.fm username is connected, fetch authentic top artists from Last.fm
  if (lastfmUsername?.trim()) {
    try {
      const cleanUser = lastfmUsername.trim();
      const [lfmTop, lfmRecent] = await Promise.all([
        fetchLfmTopArtists(cleanUser, '1month', count * 2).catch(() => []),
        fetchLfmRecentTracks(cleanUser, 40).catch(() => []),
      ]);

      const now = Date.now();
      const lfmEvents: PlayEvent[] = [];

      // Convert Last.fm top artists into high-weight events
      lfmTop.forEach((artist, idx) => {
        const cleanName = artist.name.trim();
        if (!isLegitArtist(cleanName)) return;

        // Weight top artists according to their actual Last.fm playcount
        const playWeight = Math.max(2, Math.min(artist.playcount, 50));
        for (let p = 0; p < playWeight; p++) {
          lfmEvents.push({
            artist_id: cleanName.toLowerCase(),
            artist_name: cleanName,
            played_at: new Date(now - (idx * 2 + p * 0.5) * 86_400_000).toISOString(),
            ms_played: 180_000,
            coverUrl: artist.imageUrl,
          });
        }
      });

      // Also ingest recent scrobbles
      lfmRecent.forEach((tr, idx) => {
        const { artist } = extractRealArtistAndTitle(tr.a, tr.t);
        if (!isLegitArtist(artist)) return;
        lfmEvents.push({
          artist_id: artist.toLowerCase(),
          artist_name: artist,
          played_at: new Date(now - idx * 3_600_000).toISOString(),
          ms_played: 180_000,
          coverUrl: tr.coverUrl,
        });
      });

      if (lfmEvents.length > 0) {
        plays = [...lfmEvents, ...plays];
      }
    } catch (err) {
      log.warn('Could not sync favorite artists from Last.fm', err);
    }
  }

  // 2. If local & Last.fm play events are still empty, synthesize from recentlyPlayed & liked tracks
  if (plays.length === 0 && (recentlyPlayed.length > 0 || likedTracks.length > 0)) {
    plays = buildSyntheticEventsFromTracks(recentlyPlayed, likedTracks);
  }

  const scored = scoreArtists(plays);

  const rankedEntries = [...scored.entries()]
    .sort((a, b) => b[1].finalScore - a[1].finalScore)
    .slice(0, count);

  // Fallback defaults if user has no listening history yet
  if (rankedEntries.length === 0) {
    const defaults = [
      { name: 'Kendrick Lamar' },
      { name: 'The Weeknd' },
      { name: 'Daft Punk' },
      { name: 'Tame Impala' },
      { name: 'Fairuz' },
      { name: 'Tyler, The Creator' },
    ];

    const resolvedDefaults = await Promise.all(
      defaults.slice(0, count).map(async (d, i) => {
        let imageUrl = '';
        try {
          imageUrl = await resolveHighResArtistImage(d.name);
        } catch { }
        return {
          id: `fav_default_${i}`,
          name: d.name,
          imageUrl,
          type: 'Artist' as const,
          playCount: 10 - i,
          score: 10 - i,
        };
      })
    );

    return resolvedDefaults;
  }

  // Resolve high-res artist avatars in parallel.
  // Priority mirrors the artist main page so a tile ALWAYS shows the same
  // picture you see when you open the artist:
  //   1. Official Spotify profile avatar (fetch_spotify_artist)
  //   2. Multi-source resolver (Discogs → Deezer → iTunes → Wikipedia → Last.fm)
  //   3. Last resort: cover art from the artist's played tracks
  const resolved = await Promise.all(
    rankedEntries.map(async ([id, entry]) => {
      let imageUrl = '';

      // 1) Same pipeline as the artist page
      try {
        if (isTauriEnvironment()) {
          const sp = await TauriBackendService.fetchSpotifyArtist(entry.artistName);
          if (sp?.avatarImage) {
            imageUrl = sp.avatarImage;
            // Share the result with the generic resolver's cache
            try { artistImageLru.set(entry.artistName.toLowerCase(), imageUrl); } catch { }
          }
        }
      } catch { }

      // 2) Multi-source fallback
      if (!imageUrl) {
        try {
          const resolvedImg = await resolveHighResArtistImage(entry.artistName);
          if (resolvedImg) imageUrl = resolvedImg;
        } catch { }
      }

      // 3) Track cover art as absolute last resort
      if (!imageUrl) imageUrl = entry.coverUrl || '';

      return {
        id,
        name: entry.artistName,
        imageUrl,
        type: 'Artist' as const,
        playCount: entry.totalPlays,
        score: entry.finalScore,
      };
    })
  );

  return resolved;
}
