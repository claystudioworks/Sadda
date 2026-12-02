import { Track } from '../types';
import { TauriBackendService } from '../utils/tauriBackend';
import { getCatalogArtistBio } from './catalogService';
import { fetchLfmRecentTracks, fetchLfmTopArtists } from './lastfmService';
import { getPlayHistory } from './favoriteArtists';
import { isLegitArtist, extractRealArtistAndTitle } from '../utils/artistFilter';
import { createLogger } from '../utils/logger';
import { dataCache, CACHE_TTL } from '../utils/dataCache';
import { MIX_GRADIENTS } from '../utils/mixTones';

const log = createLogger('RecommendationEngine');

export interface RecommendedStation {
  id: string;
  title: string;
  subtitle: string;
  artistSeed: string;
  gradient: string;
  images: string[];
  tracks: Track[];
}

/**
 * Deterministic genre/artist palettes with calibrated saturation & lightness
 * so stations feel unified and never flicker randomly between reloads.
 */
export const GENRE_PALETTES: string[] = [...MIX_GRADIENTS];

export function getStationGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash << 5) - hash + seed.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % GENRE_PALETTES.length;
  return GENRE_PALETTES[index];
}

/**
 * 1. Weekly Listening-Ranked Seed Artist Selection.
 * Identifies the artists the user listened to most THIS WEEK (past 7 days)
 * to build authentic, highly relevant, and safe personalized stations.
 */
export function pickSeedArtists(
  recentlyPlayed: Track[],
  likedTracks: Track[],
  count: number = 6,
  weeklyLfmArtists: Array<{ name: string; imageUrl?: string }> = []
): Array<{ artist: string; cover?: string; trackId?: string; trackTitle?: string }> {
  const seeds: Array<{ artist: string; cover?: string; trackId?: string; trackTitle?: string }> = [];
  const seenArtists = new Set<string>();

  // Map to store latest track cover and details per artist
  const artistCoverMap = new Map<string, { cover?: string; trackId?: string; trackTitle?: string }>();

  // Index recent & liked tracks for quick metadata lookup
  for (const item of [...recentlyPlayed, ...likedTracks]) {
    const { artist } = extractRealArtistAndTitle(item.a, item.t);
    const norm = artist.toLowerCase();
    if (!artistCoverMap.has(norm) && (item.coverUrl || item.id)) {
      artistCoverMap.set(norm, {
        cover: item.coverUrl,
        trackId: item.id,
        trackTitle: item.t,
      });
    }
  }

  // --- Step A: Last.fm Weekly Top Artists (Past 7 days) ---
  for (const lfmArt of weeklyLfmArtists) {
    const { artist } = extractRealArtistAndTitle(lfmArt.name);
    const norm = artist.toLowerCase();
    if (isLegitArtist(artist) && !seenArtists.has(norm)) {
      seenArtists.add(norm);
      const meta = artistCoverMap.get(norm);
      seeds.push({
        artist,
        cover: lfmArt.imageUrl || meta?.cover || '',
        trackId: meta?.trackId,
        trackTitle: meta?.trackTitle,
      });
      if (seeds.length >= count) return seeds;
    }
  }

  // --- Step B: Local 7-Day Authentic Play History ---
  const weeklyPlays = getPlayHistory(7);
  if (weeklyPlays.length > 0) {
    const artistScores = new Map<string, { name: string; score: number; cover?: string; count: number }>();

    for (let i = 0; i < weeklyPlays.length; i++) {
      const play = weeklyPlays[i];
      const { artist } = extractRealArtistAndTitle(play.artist_name);
      if (!isLegitArtist(artist)) continue;
      const norm = artist.toLowerCase();

      const existing = artistScores.get(norm) || {
        name: artist,
        score: 0,
        cover: play.coverUrl,
        count: 0,
      };

      const isCounted = play.ms_played >= 30_000;
      const recencyMultiplier = Math.max(0.5, 1 - i / weeklyPlays.length);
      const playScore = (isCounted ? 4 : 1) * recencyMultiplier + Math.min(play.ms_played / 60_000, 5);

      existing.score += playScore;
      existing.count += 1;
      if (!existing.cover && play.coverUrl) existing.cover = play.coverUrl;

      artistScores.set(norm, existing);
    }

    // Sort by true weekly listening score descending
    const sortedWeekly = Array.from(artistScores.values()).sort((a, b) => b.score - a.score);

    for (const item of sortedWeekly) {
      const norm = item.name.toLowerCase();
      if (!seenArtists.has(norm)) {
        seenArtists.add(norm);
        const meta = artistCoverMap.get(norm);
        seeds.push({
          artist: item.name,
          cover: item.cover || meta?.cover || '',
          trackId: meta?.trackId,
          trackTitle: meta?.trackTitle,
        });
        if (seeds.length >= count) return seeds;
      }
    }
  }

  // --- Step C: 14-to-30 Day Extended Play History Fallback ---
  if (seeds.length < count) {
    const extendedPlays = getPlayHistory(30);
    const extendedMap = new Map<string, { name: string; count: number; cover?: string }>();

    for (const play of extendedPlays) {
      const { artist } = extractRealArtistAndTitle(play.artist_name);
      if (!isLegitArtist(artist)) continue;
      const norm = artist.toLowerCase();
      const existing = extendedMap.get(norm) || { name: artist, count: 0, cover: play.coverUrl };
      existing.count++;
      if (!existing.cover && play.coverUrl) existing.cover = play.coverUrl;
      extendedMap.set(norm, existing);
    }

    const sortedExtended = Array.from(extendedMap.values()).sort((a, b) => b.count - a.count);
    for (const item of sortedExtended) {
      const norm = item.name.toLowerCase();
      if (!seenArtists.has(norm)) {
        seenArtists.add(norm);
        const meta = artistCoverMap.get(norm);
        seeds.push({
          artist: item.name,
          cover: item.cover || meta?.cover || '',
          trackId: meta?.trackId,
          trackTitle: meta?.trackTitle,
        });
        if (seeds.length >= count) return seeds;
      }
    }
  }

  // --- Step D: Frequency-Ranked Recently Played & Liked Tracks ---
  if (seeds.length < count) {
    const freqMap = new Map<string, { artist: string; count: number; cover?: string; trackId?: string; trackTitle?: string }>();

    for (const item of [...recentlyPlayed, ...likedTracks]) {
      const { artist } = extractRealArtistAndTitle(item.a, item.t);
      if (!isLegitArtist(artist)) continue;
      const norm = artist.toLowerCase();
      const existing = freqMap.get(norm) || {
        artist,
        count: 0,
        cover: item.coverUrl,
        trackId: item.id,
        trackTitle: item.t,
      };
      existing.count += 1;
      if (!existing.cover && item.coverUrl) existing.cover = item.coverUrl;
      freqMap.set(norm, existing);
    }

    const sortedFreq = Array.from(freqMap.values()).sort((a, b) => b.count - a.count);
    for (const item of sortedFreq) {
      const norm = item.artist.toLowerCase();
      if (!seenArtists.has(norm)) {
        seenArtists.add(norm);
        seeds.push({
          artist: item.artist,
          cover: item.cover,
          trackId: item.trackId,
          trackTitle: item.trackTitle,
        });
        if (seeds.length >= count) break;
      }
    }
  }

  // --- Step E: Curated Fallback for Brand New Profiles ---
  if (seeds.length === 0) {
    const defaults = [
      { artist: 'Kendrick Lamar', cover: '' },
      { artist: 'The Weeknd', cover: '' },
      { artist: 'Daft Punk', cover: '' },
      { artist: 'Tame Impala', cover: '' },
      { artist: 'Fairuz', cover: '' },
      { artist: 'Tyler, The Creator', cover: '' },
    ];
    return defaults.slice(0, count);
  }

  return seeds;
}

/**
 * 2. Collaborative filtering signal: Co-listened / related artists
 */
export async function getCoListenedArtists(
  artistName: string
): Promise<Array<{ name: string; image?: string }>> {
  try {
    const details = await getCatalogArtistBio(artistName);
    if (details && details.similar && details.similar.length > 0) {
      return details.similar.map((s: { name: string; image?: string }) => ({ name: s.name, image: s.image }));
    }
  } catch (err) {
    log.debug('Failed to fetch co-listened artists via Catalog', { artist: artistName, err });
  }
  return [];
}

/**
 * 3. Content-based signal: Genre and track search similarity
 */
export async function getContentSimilarTracks(
  artistName: string,
  trackId?: string
): Promise<Track[]> {
  try {
    if (trackId) {
      const related = await TauriBackendService.getSoundCloudRelatedTracks(trackId);
      if (related && related.length > 0) return related;
    }
  } catch {}

  try {
    const searched = await TauriBackendService.searchSoundCloudTracks(artistName);
    if (searched && searched.length > 0) return searched;
  } catch {}

  return [];
}

/**
 * 4. Hybrid candidate merger:
 * Blends collaborative filtering + content similarity with seed tracks priority
 */
export function mergeCandidates(
  seedArtist: string,
  coListened: Array<{ name: string; image?: string }>,
  similarTracks: Track[],
  userKnownTracks: Track[] = []
): { adjacentArtists: string[]; images: string[]; tracks: Track[] } {
  const seenArtists = new Set<string>([seedArtist.toLowerCase()]);
  const adjacentArtists: string[] = [];
  const images: string[] = [];

  // 1. Collaborative artists first
  for (const item of coListened) {
    const { artist: name } = extractRealArtistAndTitle(item.name);
    if (isLegitArtist(name) && !seenArtists.has(name.toLowerCase())) {
      seenArtists.add(name.toLowerCase());
      adjacentArtists.push(name);
      if (item.image) images.push(item.image);
      if (adjacentArtists.length >= 3) break;
    }
  }

  // 2. Content-based artists from tracks
  for (const track of similarTracks) {
    const { artist } = extractRealArtistAndTitle(track.a, track.t);
    if (isLegitArtist(artist) && !seenArtists.has(artist.toLowerCase())) {
      seenArtists.add(artist.toLowerCase());
      adjacentArtists.push(artist);
      if (track.coverUrl && images.length < 3) images.push(track.coverUrl);
      if (adjacentArtists.length >= 4) break;
    }
  }

  // 3. Prioritize user's known favorite tracks by this artist at the front of the station playlist
  const seedArtistLower = seedArtist.toLowerCase();
  const userArtistTracks = userKnownTracks.filter((t) => {
    const { artist } = extractRealArtistAndTitle(t.a, t.t);
    return artist.toLowerCase() === seedArtistLower;
  });

  const trackKeys = new Set<string>();
  const combinedTracks: Track[] = [];

  for (const t of [...userArtistTracks, ...similarTracks]) {
    const key = `${t.t.trim().toLowerCase()}::${t.a.trim().toLowerCase()}`;
    if (!trackKeys.has(key)) {
      trackKeys.add(key);
      combinedTracks.push(t);
    }
    if (combinedTracks.length >= 30) break;
  }

  return {
    adjacentArtists,
    images: images.slice(0, 3),
    tracks: combinedTracks,
  };
}

/**
 * 5. Build station object
 */
export function buildStation(
  seed: { artist: string; cover?: string },
  merged: { adjacentArtists: string[]; images: string[]; tracks: Track[] },
  index: number
): RecommendedStation {
  const allImages: string[] = [];
  if (seed.cover) allImages.push(seed.cover);
  for (const img of merged.images) {
    if (!allImages.includes(img) && allImages.length < 3) {
      allImages.push(img);
    }
  }

  // Generate clear, trustworthy subtitle based on weekly listening
  let subtitle = '';
  if (merged.adjacentArtists.length > 0) {
    subtitle = `With ${merged.adjacentArtists.slice(0, 2).join(', ')} and more`;
  } else {
    subtitle = `Based on your top listening this week`;
  }

  return {
    id: `station_${seed.artist.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${index}`,
    title: `${seed.artist} Radio`,
    subtitle,
    artistSeed: seed.artist,
    gradient: getStationGradient(seed.artist),
    images: allImages,
    tracks: merged.tracks,
  };
}

/**
 * End-to-end station generation pipeline.
 * Generates recommended stations based on what the user listened to most this week.
 */
export async function generateRecommendedStations(
  recentlyPlayed: Track[],
  likedTracks: Track[],
  count: number = 6,
  lastfmUsername?: string | null
): Promise<RecommendedStation[]> {
  let weeklyLfmArtists: Array<{ name: string; imageUrl?: string }> = [];

  if (lastfmUsername?.trim()) {
    try {
      const lfmTop = await fetchLfmTopArtists(lastfmUsername.trim(), '7day', count * 2).catch(() => []);
      if (lfmTop && lfmTop.length > 0) {
        weeklyLfmArtists = lfmTop.map((a) => ({ name: a.name, imageUrl: a.imageUrl }));
      }
    } catch (err) {
      log.debug('Failed to fetch weekly Last.fm artists', err);
    }
  }

  const seedArtists = pickSeedArtists(recentlyPlayed, likedTracks, count, weeklyLfmArtists);
  const cacheKey = `rec_stations_weekly_${seedArtists.map((s) => s.artist.toLowerCase()).join(';')}_${count}`;

  return dataCache.fetchWithCache(
    cacheKey,
    async () => {
      const stations: RecommendedStation[] = [];
      const userKnownTracks = [...recentlyPlayed, ...likedTracks];

      for (let idx = 0; idx < seedArtists.length; idx++) {
        const seed = seedArtists[idx];

        // Fetch collaborative & content signals in parallel
        const [coListened, similarTracks] = await Promise.all([
          getCoListenedArtists(seed.artist),
          getContentSimilarTracks(seed.artist, seed.trackId),
        ]);

        const merged = mergeCandidates(seed.artist, coListened, similarTracks, userKnownTracks);
        const station = buildStation(seed, merged, idx);
        stations.push(station);
      }

      log.info('Generated weekly listening-based stations', { count: stations.length });
      return stations;
    },
    { ttlMs: CACHE_TTL.STATIONS }
  );
}
