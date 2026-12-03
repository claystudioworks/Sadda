/**
 * Behavioral / Statistical Aggregation — spec §3
 * Pure SQL + light scoring. Highest value, lowest complexity. Build first.
 *
 * Covers:
 *  3.1 Jump Back In   — recency-decayed contexts
 *  3.2 Top Mixes      — k-means on audio embedding
 *  3.3 Favourite Artists — decayed sum, 21-day half-life
 *  3.4 Recents        — deduplicated newest tracks
 */

import { Track } from '../../types';
import { isTauriEnvironment } from '../../utils/tauriBackend';
import { createLogger } from '../../utils/logger';
import { getPlayEvents, playEventsQuery, StoredPlayEvent } from './playEventsService';
import { getStoredAuthUserId } from '../../utils/playlistStorage';
import { accountQueryKey, queryClient } from '../queryClient';
import { recencyDecay, signalWeight } from './signalWeight';
import { extractRealArtistAndTitle, isLegitArtist, looksLikePlatformId } from '../../utils/artistFilter';
import { supabase } from '../supabaseClient';
import { getSessionUser } from '../saddaCloud';

const log = createLogger('Aggregation');

// ---------------------------------------------------------------------------
// 3.1 Jump Back In
// ---------------------------------------------------------------------------

export interface JumpBackInItem {
  contextId: string;
  contextType: string; // album | playlist | artist | radio
  lastPlayed: string;
  engagedPlays: number;
  score: number;
  // enriched for UI
  title?: string;
  coverUrl?: string;
  artist?: string;
}

/**
 * Score per spec: score = recency*0.7 + engagement*0.3
 *  recency = exp(-hours_since_last_play / 48)  half-life ~33h
 *  engagement = normalize(engaged_plays)  (cap 20)
 */
export function scoreJumpBackIn(hoursSince: number, engagedPlays: number): number {
  const recency = Math.exp(-Math.max(0, hoursSince) / 48);
  const engagement = Math.min(engagedPlays / 20, 1);
  return recency * 0.7 + engagement * 0.3;
}

export function getJumpBackIn(limit = 12): Promise<JumpBackInItem[]> {
  const account = getStoredAuthUserId() ?? 'local_user';
  return queryClient.fetchQuery({
    queryKey: accountQueryKey(account, 'play-events', 'jump-back-in', limit),
    queryFn: ({ signal }) => loadJumpBackIn(account, limit, signal), staleTime: 0,
  });
}

async function loadJumpBackIn(account: string, limit: number, signal: AbortSignal): Promise<JumpBackInItem[]> {
  // Tauri path — live SQL, always fast, never cached 6h (spec: can be real-time but shelf cache applies)
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const rows = await invoke<Array<{ context_id: string; context_type: string; last_played: string; engaged_plays: number; score: number }>>(
        'get_jump_back_in', { user_id: account, days: 30, limit }
      );
      if (rows && rows.length > 0) {
        return rows.map(r => ({
          contextId: r.context_id,
          contextType: r.context_type,
          lastPlayed: r.last_played,
          engagedPlays: r.engaged_plays,
          score: r.score,
        }));
      }
    } catch (e) { log.debug('get_jump_back_in tauri failed', e); }
  }

  // Fallback: compute from play events in JS
  signal.throwIfAborted();
  const events = await queryClient.fetchQuery(playEventsQuery(account, 30, 400));
  if (events.length === 0) return [];

  // group by context
  const byCtx = new Map<string, { type: string; id: string; last: number; lastIso: string; engaged: number }>();
  for (const e of events) {
    if (!e.context_type || !e.context_id) continue;
    const key = `${e.context_type}:::${e.context_id}`;
    const cur = byCtx.get(key);
    const t = new Date(e.started_at).getTime();
    if (!cur) {
      byCtx.set(key, { type: e.context_type, id: e.context_id, last: t, lastIso: e.started_at, engaged: e.skipped ? 0 : 1 });
    } else {
      if (t > cur.last) { cur.last = t; cur.lastIso = e.started_at; }
      if (!e.skipped) cur.engaged += 1;
    }
  }
  const now = Date.now();
  const items: JumpBackInItem[] = Array.from(byCtx.values()).map(c => {
    const hours = (now - c.last) / 3_600_000;
    return {
      contextId: c.id,
      contextType: c.type,
      lastPlayed: c.lastIso,
      engagedPlays: c.engaged,
      score: scoreJumpBackIn(hours, c.engaged),
    };
  });
  items.sort((a, b) => b.score - a.score);
  return items.slice(0, limit);
}

// ---------------------------------------------------------------------------
// 3.3 Favourite Artists
// ---------------------------------------------------------------------------

export interface FavouriteArtistItem {
  id: string;
  name: string;
  score: number;
  playCount: number;
  lastPlayed: string;
  imageUrl?: string;
}

export function getFavouriteArtists(limit = 20, days = 90): Promise<FavouriteArtistItem[]> {
  const account = getStoredAuthUserId() ?? 'local_user';
  return queryClient.fetchQuery({
    queryKey: accountQueryKey(account, 'play-events', 'favorite-artists', limit, days),
    queryFn: ({ signal }) => loadFavouriteArtists(account, limit, days, signal), staleTime: 0,
  });
}

async function loadFavouriteArtists(account: string, limit: number, days: number, signal: AbortSignal): Promise<FavouriteArtistItem[]> {
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const rows = await invoke<Array<{ artist_id: string; artist_name: string; score: number; play_count: number; last_played: string }>>(
        'get_favourite_artists_recs', { user_id: account, days, limit }
      );
      if (rows && rows.length > 0) {
        return rows.map(r => ({
          id: r.artist_id,
          name: r.artist_name || '',
          score: r.score,
          playCount: r.play_count,
          lastPlayed: r.last_played,
        }));
      }
    } catch (e) { log.debug('get_favourite_artists tauri failed', e); }
  }

  // Supabase view fallback (v_user_artist_scores)
  if (supabase) {
    try {
      // Perf F7: cached session (was getUser per call) + explicit columns.
      const user = await getSessionUser();
      if (user?.id === account) {
        const { data, error } = await supabase
          .from('v_user_artist_scores')
          .select('artist_key, artist_name, decayed_score, play_count, last_played_at')
          .eq('user_id', user.id)
          .order('decayed_score', { ascending: false })
          .limit(limit).abortSignal(signal);
        if (!error && data && data.length > 0) {
          return data.map((r: { artist_key?: string; artist_name?: string; decayed_score?: number | string; play_count?: number | string; last_played_at?: string }) => ({
            id: r.artist_key || '',
            name: r.artist_name || '',
            score: Number(r.decayed_score) || 0,
            playCount: Number(r.play_count) || 0,
            lastPlayed: r.last_played_at || '',
          }));
        }
      }
    } catch {}
  }

  // JS fallback — compute from play events with 21-day decay per spec
  signal.throwIfAborted();
  const events = await queryClient.fetchQuery(playEventsQuery(account, days, 800));
  if (events.length === 0) return [];
  const now = Date.now();
  const map = new Map<string, FavouriteArtistItem>();
  for (const e of events) {
    if (!e.artist_name || !isLegitArtist(e.artist_name)) continue;
    const key = e.artist_name.toLowerCase();
    const ageDays = (now - new Date(e.started_at).getTime()) / 86_400_000;
    const decay = Math.pow(0.5, Math.max(0, ageDays) / 21);
    const w = signalWeight({
      msPlayed: e.ms_played,
      durationMs: e.track_duration_ms,
      skipped: e.skipped,
      liked: e.liked,
    }) * decay;
    const cur = map.get(key);
    if (!cur) {
      map.set(key, { id: key, name: e.artist_name, score: w, playCount: 1, lastPlayed: e.started_at });
    } else {
      cur.score += w;
      cur.playCount += 1;
      if (e.started_at > cur.lastPlayed) cur.lastPlayed = e.started_at;
    }
  }
  const ranked = Array.from(map.values()).sort((a, b) => b.score - a.score);
  return ranked.slice(0, limit);
}

// ---------------------------------------------------------------------------
// 3.4 Recents
// ---------------------------------------------------------------------------

export function getRecents(limit = 20): Promise<StoredPlayEvent[]> {
  const account = getStoredAuthUserId() ?? 'local_user';
  return queryClient.fetchQuery({
    queryKey: accountQueryKey(account, 'play-events', 'recents', limit),
    queryFn: ({ signal }) => loadRecents(account, limit, signal), staleTime: 0,
  });
}

async function loadRecents(account: string, limit: number, signal: AbortSignal): Promise<StoredPlayEvent[]> {
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const rows = await invoke<StoredPlayEvent[]>('get_recents_recs', { user_id: account, limit });
      if (rows && rows.length > 0) return rows;
    } catch {}
  }
  signal.throwIfAborted();
  const events = await queryClient.fetchQuery(playEventsQuery(account, 90, limit * 5));
  const seen = new Set<string>();
  const out: StoredPlayEvent[] = [];
  for (const e of events) {
    if (!seen.has(e.track_id)) { seen.add(e.track_id); out.push(e); if (out.length >= limit) break; }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 3.2 Top Mixes — cluster-based playlist generator
// ---------------------------------------------------------------------------

export interface TopMix {
  id: string;
  title: string;
  genreTag?: string;
  tracks: Track[];
  coverUrl?: string;
  bgGradient?: string;
}

/** Genre → label lookup per spec §3.2 */
const GENRE_LABELS: Record<string, string> = {
  'new wave': 'New Wave Mix',
  'chill': 'Chill Mix',
  'ambient': 'Chill Mix',
  'lofi': 'Chill Mix',
  'hip hop': 'Hip-Hop Mix',
  'hip-hop': 'Hip-Hop Mix',
  'rap': 'Hip-Hop Mix',
  'electronic': 'Electronic Mix',
  'edm': 'Electronic Mix',
  'house': 'Electronic Mix',
  'techno': 'Electronic Mix',
  'rock': 'Rock Mix',
  'indie': 'Indie Mix',
  'r&b': 'R&B Mix',
  'rnb': 'R&B Mix',
  'soul': 'Soul Mix',
  'jazz': 'Jazz Mix',
  'classical': 'Classical Mix',
  'metal': 'Metal Mix',
  'pop': 'Pop Mix',
};

function genreToMixTitle(genre?: string, fallbackIndex?: number): string {
  if (!genre) return `Mix ${fallbackIndex ?? 1}`;
  const key = genre.trim().toLowerCase();
  if (GENRE_LABELS[key]) return GENRE_LABELS[key];
  // Title-case fallback
  const tc = genre.split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  return `${tc} Mix`;
}

// Canonical embedding shared with `contentBasedService.textEmbedding` and Rust
// `recommendation::text_embedding` (same FNV-ish + xorshift hash, L2-normed).
// Canonical track seed: `artist:::title:::album` (lowercased). Re-exported here
// so the k-means path and the CBF path can never diverge again.
// Canonical embedding shared with `contentBasedService.textEmbedding` and Rust
// `recommendation::text_embedding` (same FNV-ish + xorshift hash, L2-normed).
// Canonical track seed: `artist:::title:::album` (lowercased). Re-exported here
// so the k-means path and the CBF path can never diverge again. Both paths now
// use the canonical 128-dim embedding (was: 32-dim local copy).
export { textEmbedding, embeddingForTrack, trackSeed } from './contentBasedService';
import { textEmbedding } from '../../lib/math';
import { MIX_GRADIENTS } from '../../utils/mixTones';

function euclideanSq(a: number[], b: number[]): number {
  let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return s;
}

function kmeans(embeddings: number[][], k: number): number[] {
  const n = embeddings.length;
  if (n === 0 || k === 0) return [];
  k = Math.min(k, n);
  const dim = embeddings[0].length;
  // k-means++ish: first = 0, rest = farthest from existing centroids
  const centroids: number[][] = [embeddings[0].slice()];
  while (centroids.length < k) {
    let bestIdx = 0, bestDist = -1;
    for (let i = 0; i < n; i++) {
      if (centroids.some(c => c.every((v, d) => v === embeddings[i][d]))) continue;
      const dmin = Math.min(...centroids.map(c => euclideanSq(embeddings[i], c)));
      if (dmin > bestDist) { bestDist = dmin; bestIdx = i; }
    }
    centroids.push(embeddings[bestIdx].slice());
  }
  const assigns = new Array(n).fill(0);
  for (let iter = 0; iter < 18; iter++) {
    for (let i = 0; i < n; i++) {
      let best = 0, bestD = Infinity;
      for (let c = 0; c < k; c++) {
        const d = euclideanSq(embeddings[i], centroids[c]);
        if (d < bestD) { bestD = d; best = c; }
      }
      assigns[i] = best;
    }
    const sums = Array.from({ length: k }, () => new Array(dim).fill(0));
    const counts = new Array(k).fill(0);
    for (let i = 0; i < n; i++) {
      const a = assigns[i];
      for (let d = 0; d < dim; d++) sums[a][d] += embeddings[i][d];
      counts[a]++;
    }
    for (let c = 0; c < k; c++) if (counts[c] > 0) for (let d = 0; d < dim; d++) centroids[c][d] = sums[c][d] / counts[c];
  }
  return assigns;
}

/**
 * Generate Top Mixes per spec §3.2:
 *  1) take top 200 weighted tracks (signalWeight * recencyDecay) over 90d
 *  2) k-means on embedding, k=5..8
 *  3) dominant genre tag → auto-title
 *  4) fill each mix to ~50: cluster tracks + CF/CBF nearest centroid capped ~30% new
 *  5) cache daily (caller handles TTL)
 */
export async function generateTopMixes(opts?: {
  k?: number;
  allTracksPool?: Track[]; // extra candidates for fill-in
  likedTracks?: Track[];
  recentlyPlayed?: Track[];
}): Promise<TopMix[]> {
  const k = Math.min(Math.max(opts?.k ?? 5, 5), 8);
  const pool = opts?.allTracksPool || [];
  // 1) score user's top 200
  const events = await getPlayEvents(90, 800);
  // Build weighted track list
  const trackWeight = new Map<string, { track?: Track; title: string; artist: string; weight: number; genres: string[] }>();
  const now = Date.now();
  // Index known tracks for metadata enrichment
  const trackById = new Map<string, Track>();
  const trackByKey = new Map<string, Track>();
  for (const t of [...pool, ...(opts?.likedTracks || []), ...(opts?.recentlyPlayed || [])]) {
    if (t.id) trackById.set(t.id, t);
    const key = `${(t.a || '').trim().toLowerCase()}:::${(t.t || '').trim().toLowerCase()}`;
    trackByKey.set(key, t);
  }
  for (const e of events) {
    const ageDays = (now - new Date(e.started_at).getTime()) / 86_400_000;
    const decay = Math.pow(0.5, Math.max(0, ageDays) / 21);
    const w = signalWeight({ msPlayed: e.ms_played, durationMs: e.track_duration_ms, skipped: e.skipped, liked: e.liked }) * decay;
    const cur = trackWeight.get(e.track_id);
    if (!cur) {
      const eventKey = `${(e.artist_name || '').trim().toLowerCase()}:::${(e.track_title || '').trim().toLowerCase()}`;
      const refTrack = trackById.get(e.track_id) || trackByKey.get(eventKey);
      const title = refTrack?.t || e.track_title;
      const artist = refTrack?.a || e.artist_name;

      // Ignore play events that are just raw platform IDs with no resolved track metadata
      if (looksLikePlatformId(title) && !refTrack) {
        continue;
      }

      trackWeight.set(e.track_id, {
        track: refTrack,
        title: title || e.track_id,
        artist: artist || 'Unknown',
        weight: w,
        genres: (refTrack as unknown as { genreTags?: string[] })?.genreTags || [],
      });
    } else {
      cur.weight += w;
    }
  }

  const top = Array.from(trackWeight.entries())
    .filter(([_, v]) => {
      if (v.track && !looksLikePlatformId(v.track.t) && v.track.a && v.track.a !== 'Unknown' && !looksLikePlatformId(v.track.a)) {
        return true;
      }
      return v.title && !looksLikePlatformId(v.title) && v.artist && v.artist !== 'Unknown' && !looksLikePlatformId(v.artist);
    })
    .sort((a, b) => b[1].weight - a[1].weight)
    .slice(0, 200);

  if (top.length < 8) {
    // Cold start: synthesize from liked/recent so user sees mixes immediately
    const synth = [...(opts?.recentlyPlayed || []), ...(opts?.likedTracks || [])].slice(0, 40);
    for (const t of synth) {
      if (!t || looksLikePlatformId(t.t) || !t.a || t.a === 'Unknown' || looksLikePlatformId(t.a)) continue;
      const key = t.id || `${(t.a||'').toLowerCase()}:::${(t.t||'').toLowerCase()}`;
      if (!trackWeight.has(key)) {
        top.push([key, { track: t, title: t.t, artist: t.a, weight: 1, genres: [] }]);
      }
    }
    if (top.length < 3) return []; // still empty — caller shows empty state
  }
  const topIds = top.map(([id]) => id);
  const topGenres = top.map(([_, v]) => v.genres[0]?.toLowerCase() || undefined);
  const topEmbeddings = top.map(([id, v]) => {
    // Canonical seed (matches Rust `track_seed` + CBF `embeddingForTrack`):
    // artist:::title:::album; genre tags folded into the album slot when the
    // track ref is missing so mixes still separate by genre.
    const album = v.track?.album || v.genres.join(',');
    const seed = `${(v.artist || '').trim().toLowerCase()}:::${(v.title || '').trim().toLowerCase()}:::${(album || '').trim().toLowerCase()}`;
    return textEmbedding(seed);
  });

  // Candidate pool for fill-in: pool tracks not in top, scored by nearest centroid later
  const topSet = new Set(topIds);
  const candidates = pool.filter(t => {
    if (!t || looksLikePlatformId(t.t) || !t.a || t.a === 'Unknown' || looksLikePlatformId(t.a)) return false;
    const id = t.id || `${(t.a||'').toLowerCase()}:::${(t.t||'').toLowerCase()}`;
    return !topSet.has(id);
  }).slice(0, 400);
  const candidateIds = candidates.map(t => t.id || `${(t.a||'').toLowerCase()}:::${(t.t||'').toLowerCase()}`);
  const candidateEmbeddings = candidates.map(t => textEmbedding(`${(t.a||'').trim().toLowerCase()}:::${(t.t||'').trim().toLowerCase()}:::${(t.album || '').trim().toLowerCase()}`));

  // Try Rust k-means first for performance
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      // We call build_top_mixes_cmd which does kmeans+mix building in Rust
      const rustMixes = await invoke<Array<{ index: number; title: string; genre_tag?: string; track_ids: string[] }>>(
        'build_top_mixes_cmd',
        {
          track_ids: topIds,
          embeddings_json: topEmbeddings.map(e => JSON.stringify(e)),
          genre_tags: topGenres,
          candidate_pool: candidateIds,
          candidate_embeddings_json: candidateEmbeddings.map(e => JSON.stringify(e)),
          k,
        }
      );
      if (rustMixes && rustMixes.length > 0) {
        // Map back to Track objects
        const idToTrack = new Map<string, Track>();
        for (const cid of topIds) {
          const meta = trackWeight.get(cid);
          if (meta?.track && !looksLikePlatformId(meta.track.t) && meta.track.a && meta.track.a !== 'Unknown') {
            idToTrack.set(cid, meta.track);
          } else {
            // Only create a fallback track if we have real metadata (not a raw platform ID)
            const fallbackTitle = meta?.title;
            const fallbackArtist = meta?.artist;
            if (fallbackTitle && !looksLikePlatformId(fallbackTitle) && fallbackArtist && fallbackArtist !== 'Unknown' && !looksLikePlatformId(fallbackArtist)) {
              idToTrack.set(cid, { id: cid, t: fallbackTitle, a: fallbackArtist, d: meta?.track?.d || '--:--' } as Track);
            }
          }
        }
        for (const c of candidates) {
          const cid = c.id || `${(c.a||'').toLowerCase()}:::${(c.t||'').toLowerCase()}`;
          if (!looksLikePlatformId(c.t) && c.a && c.a !== 'Unknown' && !looksLikePlatformId(c.a)) {
            idToTrack.set(cid, c);
          }
        }
        return rustMixes
          .map((m, idx) => {
            const tracks = m.track_ids
              .map(id => idToTrack.get(id))
              .filter((t): t is Track => !!t && !looksLikePlatformId(t.t) && !!t.a && t.a !== 'Unknown' && !looksLikePlatformId(t.a));
            return {
              id: `top_mix_${m.index}`,
              title: m.title,
              genreTag: m.genre_tag,
              tracks,
              coverUrl: tracks[0]?.coverUrl,
              bgGradient: MIX_GRADIENTS[idx % MIX_GRADIENTS.length],
            };
          })
          .filter(m => m.tracks.length > 0);
      }
    } catch (e) { log.debug('Rust top mixes failed, using JS fallback', e); }
  }

  // JS fallback
  const assigns = kmeans(topEmbeddings, k);
  const clusters = new Map<number, number[]>();
  assigns.forEach((c, i) => { if (!clusters.has(c)) clusters.set(c, []); clusters.get(c)!.push(i); });
  const mixes: TopMix[] = [];
  let mixIdx = 0;
  for (const [c, indices] of clusters.entries()) {
    if (indices.length === 0) continue;
    // centroid
    const dim = topEmbeddings[0].length;
    const centroid = new Array(dim).fill(0);
    for (const idx of indices) for (let d = 0; d < dim; d++) centroid[d] += topEmbeddings[idx][d];
    for (let d = 0; d < dim; d++) centroid[d] /= indices.length;
    // dominant genre
    const counts = new Map<string, number>();
    for (const idx of indices) {
      const g = topGenres[idx];
      if (g) counts.set(g, (counts.get(g) || 0) + 1);
    }
    let dominant: string | undefined;
    let maxC = 0;
    for (const [g, c0] of counts) if (c0 > maxC) { maxC = c0; dominant = g; }
    const title = genreToMixTitle(dominant, mixIdx + 1);
    // Build track list — skip tracks with unresolved platform IDs as titles
    const mixTracks: Track[] = [];
    const seen = new Set<string>();
    for (const idx of indices) {
      const id = topIds[idx];
      if (seen.has(id)) continue;
      seen.add(id);
      const meta = trackWeight.get(id);
      if (meta?.track && !looksLikePlatformId(meta.track.t) && meta.track.a && meta.track.a !== 'Unknown' && !looksLikePlatformId(meta.track.a)) {
        mixTracks.push(meta.track);
      } else if (meta?.title && !looksLikePlatformId(meta.title) && meta?.artist && meta.artist !== 'Unknown' && !looksLikePlatformId(meta.artist)) {
        mixTracks.push({ id, t: meta.title, a: meta.artist, d: '--:--', coverUrl: undefined } as Track);
      }
    }
    // Fill to 50 with 30% new material nearest centroid
    const target = 50;
    const maxNew = Math.max(5, Math.round(target * 0.3));
    const fillCandidates: Array<{ id: string; track: Track; dist: number }> = [];
    for (let i = 0; i < candidates.length; i++) {
      const cid = candidateIds[i];
      if (seen.has(cid) || looksLikePlatformId(candidates[i].t) || !candidates[i].a || candidates[i].a === 'Unknown' || looksLikePlatformId(candidates[i].a)) continue;
      const dist = euclideanSq(centroid, candidateEmbeddings[i]);
      fillCandidates.push({ id: cid, track: candidates[i], dist });
    }
    fillCandidates.sort((a, b) => a.dist - b.dist);
    for (const fc of fillCandidates.slice(0, maxNew)) {
      if (mixTracks.length >= target) break;
      mixTracks.push(fc.track);
    }
    if (mixTracks.length > 0) {
      mixes.push({
        id: `top_mix_${c}`,
        title,
        genreTag: dominant,
        tracks: mixTracks,
        coverUrl: mixTracks[0]?.coverUrl,
        bgGradient: MIX_GRADIENTS[mixIdx % MIX_GRADIENTS.length],
      });
      mixIdx++;
    }
  }
  mixes.sort((a, b) => a.id.localeCompare(b.id));
  return mixes;
}
