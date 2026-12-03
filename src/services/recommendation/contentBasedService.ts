/**
 * Content-Based Filtering — spec §4
 * "This track/artist is sonically/contextually similar to what you like"
 *
 * Two embedding origins:
 *  A) Audio-derived (CLAP/MERT/Essentia) — best, layered in after volume grows
 *  B) Metadata / co-occurrence (MVP, zero audio processing) — spec Option B, ship first
 *
 * This module implements Option B fully and the serving side of Option A so
 * either embedding source can be swapped without changing callers.
 */

import { Track } from '../../types';
import { createLogger } from '../../utils/logger';
import { isTauriEnvironment, TauriBackendService } from '../../utils/tauriBackend';
import { getCatalogArtistBio } from '../catalogService';
import { supabase, isCloudConfigured } from '../supabaseClient';
import { extractRealArtistAndTitle, isLegitArtist, looksLikePlatformId } from '../../utils/artistFilter';
import { getPlayEvents } from './playEventsService';
import { recommendationTrackId } from '../../utils/identity';
import { isSoundCloudTrack } from '../../utils/trackSource';
import { getStoredAuthUserId } from '../../utils/playlistStorage';
import { accountQueryKey, fetchTransientQuery, queryClient } from '../queryClient';

const log = createLogger('CBF');

// Canonical embeddings/cosine live in lib/math.ts (dim 128, matches Rust
// `text_embedding(_, 128)`); re-exported here for existing imports.
export { textEmbedding, cosineSim, cosineDistance, EMB_DIM } from '../../lib/math';
import { textEmbedding, EMB_DIM, cosineDistance } from '../../lib/math';

/** Canonical track seed: `artist:::title:::album` (lowercased, trimmed). Mirrors Rust `track_seed`. */
export function trackSeed(artist: string, title: string, album?: string): string {
  return `${(artist || '').trim().toLowerCase()}:::${(title || '').trim().toLowerCase()}:::${(album || '').trim().toLowerCase()}`;
}

/** Canonical artist seed: `name:::genres.join(',')` (lowercased, trimmed). Mirrors Rust `artist_seed`. */
export function artistSeed(name: string, genreTags?: string[]): string {
  return `${(name || '').trim().toLowerCase()}:::${(genreTags || []).join(',').toLowerCase()}`;
}

export function embeddingForTrack(track: Track): number[] {
  // If track has explicit audio features, fold them in (energy/valence/danceability etc)
  // For now we just use text — audio feature layer will blend in later via weighted vector
  return textEmbedding(trackSeed(track.a, track.t, track.album), EMB_DIM);
}

export function embeddingForArtist(name: string, genreTags?: string[]): number[] {
  return textEmbedding(artistSeed(name, genreTags), EMB_DIM);
}

// ---------------------------------------------------------------------------
// Similarity search — pgvector-style, but works without pgvector
// ---------------------------------------------------------------------------

/**
 * Retrieve top-50 nearest tracks to a seed embedding.
 * Tries Supabase pgvector ORDER BY embedding <=> seed (if column populated),
 * otherwise falls back to in-memory scan over a supplied candidate pool.
 */
export async function nearestTracks(
  seedEmbedding: number[],
  candidatePool: Track[],
  limit = 50,
  excludeIds?: Set<string>
): Promise<Array<{ track: Track; distance: number; score: number }>> {
  // Attempt Supabase pgvector if available and embeddings populated
  if (isCloudConfigured()) {
    try {
      // pgvector RPC would be ideal; we attempt a raw query if the extension exists
      // Fallback gracefully — not every deployment has vectors populated
      const { data, error } = await fetchTransientQuery(
        accountQueryKey(getStoredAuthUserId() ?? 'local', 'recommendations', 'embedding'),
        async signal => supabase.rpc('match_tracks_by_embedding' as unknown as string, {
          query_embedding: seedEmbedding,
          match_threshold: -1,
          match_count: limit,
        } as unknown as Record<string, unknown>).abortSignal(signal),
      );
      if (!error && Array.isArray(data) && data.length > 0) {
        return data.map((row: { id: string; distance: number }) => {
          const t = candidatePool.find(c => recommendationTrackId(c) === row.id);
          if (!t) return null;
          return { track: t, distance: row.distance, score: 1 - row.distance };
        }).filter(Boolean) as Array<{ track: Track; distance: number; score: number }>;
      }
    } catch {}
  }
  // In-memory scan — works everywhere, and is fast for pools < 5k
  const scored = candidatePool
    .filter(t => {
      const id = recommendationTrackId(t);
      return !excludeIds?.has(id);
    })
    .map(track => {
      const emb = embeddingForTrack(track);
      const d = cosineDistance(seedEmbedding, emb);
      return { track, distance: d, score: 1 - d };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit);
  return scored;
}

export async function nearestArtists(
  seedName: string,
  candidatePool: Array<{ id: string; name: string; genreTags?: string[]; imageUrl?: string }>,
  limit = 30,
  excludeNames?: Set<string>
): Promise<Array<{ id: string; name: string; imageUrl?: string; distance: number }>> {
  const seedEmb = embeddingForArtist(seedName);
  // Check precomputed related_artist_ids cache in artists_meta
  if (supabase) {
    try {
      const norm = seedName.trim().toLowerCase();
      const relatedIds = await queryClient.fetchQuery({
        queryKey: ['catalog', 'related-artist-ids', norm],
        queryFn: async ({ signal }) => {
          const { data, error } = await supabase.from('artists_meta')
            .select('related_artist_ids').eq('id', norm).abortSignal(signal).maybeSingle();
          if (error) throw error;
          return data?.related_artist_ids ?? [];
        },
      });
      if (Array.isArray(relatedIds) && relatedIds.length > 0) {
        // Resolve those IDs to names/images from candidatePool or artists_meta
        const related: Array<{ id: string; name: string; imageUrl?: string; distance: number }> = [];
        for (let i = 0; i < Math.min(limit, relatedIds.length); i++) {
          const rid = relatedIds[i];
          if (typeof rid !== 'string') continue;
          const found = candidatePool.find(c => c.id === rid || c.name.toLowerCase() === rid.toLowerCase());
          if (found && !excludeNames?.has(found.name.toLowerCase())) {
            related.push({ id: found.id, name: found.name, imageUrl: found.imageUrl, distance: i * 0.03 });
          }
        }
        if (related.length > 0) return related;
      }
    } catch {}
  }
  // Brute-force fallback
  const scored = candidatePool
    .filter(c => !excludeNames?.has(c.name.toLowerCase()) && c.name.toLowerCase() !== seedName.toLowerCase())
    .map(c => {
      const emb = embeddingForArtist(c.name, c.genreTags);
      return { ...c, distance: cosineDistance(seedEmb, emb) };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit);
  return scored;
}

// ---------------------------------------------------------------------------
// §4.3 More Like [Artist]
// ---------------------------------------------------------------------------

export interface MoreLikeResult {
  seedArtist: string;
  candidates: Array<{ id: string; name: string; imageUrl?: string; topTracks?: Track[] }>;
}

/**
 * More Like [Artist]:
 *  1) seed = user's top artist (by decayed weight)
 *  2) candidates = related_artist_ids[seed] (or embedding scan fallback)
 *  3) filter out artists user already follows / has >5 plays of
 *  4) pull top 1-2 tracks per candidate by global popularity / genre affinity
 */
export async function getMoreLikeArtist(
  seedArtist: string,
  candidatePool: Array<{ id: string; name: string; genreTags?: string[]; imageUrl?: string }>,
  allTracks: Track[],
  userPlaysByArtist?: Map<string, number>,
  followedArtists?: Set<string>
): Promise<MoreLikeResult> {
  const exclude = new Set<string>();
  if (followedArtists) for (const a of followedArtists) exclude.add(a.toLowerCase());
  if (userPlaysByArtist) {
    for (const [artist, count] of userPlaysByArtist) if (count > 5) exclude.add(artist.toLowerCase());
  }
  // Also exclude the seed itself
  exclude.add(seedArtist.toLowerCase());

  const related = await nearestArtists(seedArtist, candidatePool, 30, exclude);
  // For each candidate, pull top tracks
  const candidatesWithTracks = related.slice(0, 12).map(r => {
    const artistTracks = allTracks.filter(t => {
      const { artist } = extractRealArtistAndTitle(t.a, t.t);
      return artist.toLowerCase() === r.name.toLowerCase();
    });
    // Rank by simple popularity heuristic: presence of cover, duration, id
    const topTracks = artistTracks
      .sort((a, b) => {
        const sa = (a.coverUrl ? 1 : 0) + (a.durationSec || 0) / 1000;
        const sb = (b.coverUrl ? 1 : 0) + (b.durationSec || 0) / 1000;
        return sb - sa;
      })
      .slice(0, 2);
    return { id: r.id, name: r.name, imageUrl: r.imageUrl, topTracks };
  });

  return { seedArtist, candidates: candidatesWithTracks };
}

/**
 * Generate the "With X, Y, Z" subtitle from top 3 most-similar artists to seed.
 */
export async function stationSubtitle(seedArtist: string, candidatePool: Array<{ id: string; name: string; genreTags?: string[] }>): Promise<string> {
  try {
    const related = await nearestArtists(seedArtist, candidatePool, 3);
    if (related.length === 0) return `Based on ${seedArtist}`;
    if (related.length === 1) return `With ${related[0].name} and more`;
    if (related.length === 2) return `With ${related[0].name}, ${related[1].name} and more`;
    return `With ${related.slice(0, 3).map(r => r.name).join(', ')} and more`;
  } catch { return `Based on ${seedArtist}`; }
}

// ---------------------------------------------------------------------------
// §4.5 Albums Featuring Songs You Like
// ---------------------------------------------------------------------------

export interface AlbumsFeaturingResult {
  albumId: string;
  title: string;
  artist: string;
  coverUrl?: string;
  likedTrackCount: number;
}

/**
 * Which albums contain tracks the user explicitly liked, not already in library.
 * Mirrors the sanitization guards added for Top Mixes (platform-ID & Unknown filtering)
 * plus composite album:::artist keying to avoid cross-artist collisions.
 */
export async function getAlbumsFeaturingLikes(
  likedTracks: Track[],
  libraryAlbumIds?: Set<string>,
  allAlbums?: Array<{ id: string; title: string; artist: string; coverUrl?: string; trackIds?: string[] }>
): Promise<AlbumsFeaturingResult[]> {
  if (likedTracks.length === 0) return [];

  // Blocklist for placeholder album names that should never become a card
  const INVALID_ALBUMS = new Set([
    'single', 'ep', 'various artists', 'various', 'compilation',
    'soundcloud', 'soundcloud single', 'spotify', 'spotify single',
    'youtube', 'youtube single', 'apple music', 'tidal', 'deezer',
    'unknown album', 'unknown', ''
  ]);

  const sanitizeAlbum = (raw?: string): string | null => {
    const v = (raw || '').trim();
    if (!v) return null;
    const lower = v.toLowerCase();
    if (INVALID_ALBUMS.has(lower)) return null;
    if (looksLikePlatformId(v)) return null;
    // Raw platform-ID style album strings (sp_alb_..., sc_..., yt_..., dz_...)
    if (/^(sc_|sp_|yt_|dz_|sp_alb_)/i.test(v)) return null;
    if (v.length < 2 || v.length > 120) return null;
    return v;
  };

  // Group liked tracks by composite album:::artist key
  const byAlbum = new Map<string, { title: string; artist: string; coverUrl?: string; count: number; albumId: string }>();
  for (const t of likedTracks) {
    if (!t) continue;
    // Sanitize track inputs — same guards as Top Mixes: dummy IDs & Unknown artist poison clusters
    if (looksLikePlatformId(t.t)) continue;
    if (!t.a || t.a.trim() === 'Unknown' || !isLegitArtist(t.a)) continue;
    // SoundCloud has no albums: whatever sits in `album` there (genre tags like
    // "Electronic", "Free Download", the uploader) would become a fake album card.
    if (isSoundCloudTrack(t)) continue;
    const albumKey = sanitizeAlbum(t.album);
    if (!albumKey) continue;
    const compositeKey = `${t.a.trim().toLowerCase()}:::${albumKey.toLowerCase()}`;
    if (libraryAlbumIds?.has(compositeKey)) continue;
    // Also check legacy single-key set (caller may still send title-only keys)
    if (libraryAlbumIds?.has(albumKey.toLowerCase())) continue;
    const cur = byAlbum.get(compositeKey);
    if (!cur) byAlbum.set(compositeKey, { title: albumKey, artist: t.a.trim(), coverUrl: t.coverUrl, count: 1, albumId: compositeKey });
    else {
      cur.count += 1;
      if (!cur.coverUrl && t.coverUrl) cur.coverUrl = t.coverUrl;
    }
  }

  // Graceful fallback: if sanitization removed everything (e.g. streaming-heavy user with no album tags),
  // return empty instead of rendering broken "Single by Unknown" cards — UI shows "Like songs..." empty state.
  if (byAlbum.size === 0) return [];

  let items: AlbumsFeaturingResult[] = Array.from(byAlbum.values()).map(v => ({
    albumId: v.albumId,
    title: v.title,
    artist: v.artist,
    coverUrl: v.coverUrl,
    likedTrackCount: v.count,
  }));
  items.sort((a, b) => b.likedTrackCount - a.likedTrackCount);
  // Enrich missing cover art from full catalog via composite key, fallback to title-only key for legacy callers
  if (allAlbums && allAlbums.length > 0) {
    const compositeMap = new Map(allAlbums.map(a => [`${a.artist.trim().toLowerCase()}:::${a.title.trim().toLowerCase()}`, a]));
    const titleOnlyMap = new Map(allAlbums.map(a => [a.title.toLowerCase(), a]));
    items = items.map(it => {
      if (it.coverUrl) return it;
      const compKey = `${it.artist.trim().toLowerCase()}:::${it.title.trim().toLowerCase()}`;
      const meta = compositeMap.get(compKey) || titleOnlyMap.get(it.title.toLowerCase());
      if (meta?.coverUrl) it.coverUrl = meta.coverUrl;
      // Prefer canonical album ID if catalog has one
      if (meta?.id && meta.id !== it.title.toLowerCase()) {
        // keep composite as fallback, but prefer real browseId if looks like one
        if (/^(MPRE|OLAK|tidal_|sp_alb_)/i.test(meta.id)) it.albumId = meta.id;
      }
      return it;
    });
  }
  return items.slice(0, 20);
}
