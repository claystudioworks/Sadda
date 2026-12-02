import { Track, CanonicalTrackEntity, FusedTrack } from '../types';
import { normalizeArabicText } from './artistResolver';
import { formatDurationSec } from '../lib/format';

function isLowQualityImage(url?: string | null): boolean {
  if (!url) return true;
  const lower = url.toLowerCase();
  return (
    lower.includes('hqdefault.jpg') ||
    lower.includes('default.jpg') ||
    lower.includes('unsplash') ||
    lower.includes('placeholder')
  );
}

/**
 * Merges and deduplicates a stream of resolved canonical tracks across all platforms.
 * Deduplication key is calculated AFTER canonical identity resolution:
 * `${normalized_canonical_artist}:::${normalized_canonical_title}`
 */
export function fuseAndDeduplicateTracks(
  tracks: Array<CanonicalTrackEntity | Track>
): FusedTrack[] {
  const mergedMap = new Map<string, FusedTrack>();

  for (const raw of tracks) {
    const canonicalArtist =
      ('canonical_artist' in raw && raw.canonical_artist)
        ? raw.canonical_artist
        : ('canonicalArtist' in raw && raw.canonicalArtist)
        ? raw.canonicalArtist
        : ('a' in raw ? raw.a : raw.artist) || 'Unknown Artist';

    const canonicalTitle =
      ('canonical_title' in raw && raw.canonical_title)
        ? raw.canonical_title
        : ('canonicalTitle' in raw && raw.canonicalTitle)
        ? raw.canonicalTitle
        : ('t' in raw ? raw.t : raw.title) || 'Untitled Track';

    const rawConfidence =
      ('artist_confidence' in raw && typeof raw.artist_confidence === 'number')
        ? raw.artist_confidence
        : ('artistConfidence' in raw && typeof raw.artistConfidence === 'number')
        ? raw.artistConfidence
        : raw.confidence === 'high'
        ? 1.0
        : raw.confidence === 'medium'
        ? 0.85
        : 0.35;

    const coverUrl = ('cover_url' in raw ? (raw as CanonicalTrackEntity).cover_url : (raw as Track).coverUrl) || undefined;
    const audioUrl = ('audio_url' in raw ? (raw as CanonicalTrackEntity).audio_url : (raw as Track).audioUrl) || undefined;
    const durationSec = ('duration_sec' in raw ? (raw as CanonicalTrackEntity).duration_sec : (raw as Track).durationSec) || undefined;
    const album = raw.album || undefined;
    const platform =
      ('source_platform' in raw && raw.source_platform)
        ? raw.source_platform
        : raw.id?.startsWith('dz_')
        ? 'deezer'
        : raw.id?.startsWith('it_')
        ? 'itunes'
        : raw.id?.startsWith('soundcloud_') || raw.id?.startsWith('sc_')
        ? 'soundcloud'
        : raw.id?.startsWith('bandcamp_')
        ? 'bandcamp'
        : raw.id?.startsWith('sp_')
        ? 'spotify'
        : 'youtube';

    // No id → no id. A random one made the same song a new track on every search.
    const trackId = raw.id;

    const normArtist = normalizeArabicText(canonicalArtist);
    const normTitle = normalizeArabicText(canonicalTitle);
    const fusionKey = `${normArtist}:::${normTitle}`;

    if (!mergedMap.has(fusionKey)) {
      const initialFused: FusedTrack = {
        id: trackId,
        t: canonicalTitle,
        a: canonicalArtist,
        d: 'd' in raw && raw.d ? raw.d : formatDurationSec(durationSec),
        album,
        durationSec,
        coverUrl,
        audioUrl,
        lyrics: 'lyrics' in raw ? raw.lyrics : undefined,
        canonicalArtist,
        canonicalTitle,
        artistConfidence: rawConfidence,
        confidenceScore: rawConfidence,
        confidence: rawConfidence >= 0.9 ? 'high' : rawConfidence >= 0.7 ? 'medium' : 'unresolved',
        artistSource: 'artist_source' in raw && (raw.artist_source === 'static_table' || raw.artist_source === 'verified_platform' || raw.artist_source === 'title_delimiter' || raw.artist_source === 'uploader_fallback') ? raw.artist_source : undefined,
        sourcePlatform: platform,
        sourceStreams: [{ platform, audio_url: audioUrl, audioUrl, id: trackId }],
        available_streams: [{ platform, audio_url: audioUrl, audioUrl, id: trackId }]
      };
      mergedMap.set(fusionKey, initialFused);
      continue;
    }

    const existing = mergedMap.get(fusionKey)!;

    // 1. Upgrade artist identity if this incoming source has higher confidence
    if (rawConfidence > (existing.artistConfidence as number)) {
      existing.a = canonicalArtist;
      existing.canonicalArtist = canonicalArtist;
      existing.artistConfidence = rawConfidence;
      existing.confidenceScore = rawConfidence;
      existing.confidence = rawConfidence >= 0.9 ? 'high' : rawConfidence >= 0.7 ? 'medium' : 'unresolved';
      if ('artist_source' in raw && raw.artist_source) {
        const src = raw.artist_source;
        if (src === 'static_table' || src === 'verified_platform' || src === 'title_delimiter' || src === 'uploader_fallback') existing.artistSource = src;
      }
    }

    // 2. Upgrade cover artwork: replace low-quality / missing covers with high-res covers
    if (isLowQualityImage(existing.coverUrl) && !isLowQualityImage(coverUrl)) {
      existing.coverUrl = coverUrl;
    } else if (!existing.coverUrl && coverUrl) {
      existing.coverUrl = coverUrl;
    }

    // 3. Keep audio stream options for multi-source fallback playback
    if (!existing.sourceStreams.some(s => s.platform === platform && (s.audio_url === audioUrl || s.audioUrl === audioUrl))) {
      existing.sourceStreams.push({ platform, audio_url: audioUrl, audioUrl, id: trackId });
      existing.available_streams = existing.sourceStreams;
    }

    // 4. Fill missing audioUrl if existing doesn't have a direct stream
    if (!existing.audioUrl && audioUrl) {
      existing.audioUrl = audioUrl;
    }

    // 5. Fill missing duration
    if (!existing.durationSec && durationSec) {
      existing.durationSec = durationSec;
      existing.d = formatDurationSec(durationSec);
    }

    // 6. Fill missing album
    if (!existing.album && album) {
      existing.album = album;
    }

    // 7. Fill missing lyrics
    if (!existing.lyrics && 'lyrics' in raw && raw.lyrics) {
      existing.lyrics = raw.lyrics;
    }
  }

  return Array.from(mergedMap.values());
}

/**
 * Jaro-Winkler distance calculation in TypeScript for client-side fuzzy ranking.
 */
export function jaroWinklerSimilarity(s1: string, s2: string): number {
  if (s1 === s2) return 1.0;
  if (!s1 || !s2) return 0.0;

  const len1 = s1.length;
  const len2 = s2.length;
  const matchDistance = Math.floor(Math.max(len1, len2) / 2) - 1;

  const s1Matches = new Array(len1).fill(false);
  const s2Matches = new Array(len2).fill(false);

  let matches = 0;
  for (let i = 0; i < len1; i++) {
    const start = Math.max(0, i - matchDistance);
    const end = Math.min(i + matchDistance + 1, len2);
    for (let j = start; j < end; j++) {
      if (!s2Matches[j] && s1[i] === s2[j]) {
        s1Matches[i] = true;
        s2Matches[j] = true;
        matches++;
        break;
      }
    }
  }

  if (matches === 0) return 0.0;

  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < len1; i++) {
    if (s1Matches[i]) {
      while (!s2Matches[k]) k++;
      if (s1[i] !== s2[k]) transpositions++;
      k++;
    }
  }

  const jaro =
    (matches / len1 + matches / len2 + (matches - transpositions / 2) / matches) / 3.0;

  // Prefix bonus
  let prefix = 0;
  for (let i = 0; i < Math.min(4, Math.min(len1, len2)); i++) {
    if (s1[i] === s2[i]) prefix++;
    else break;
  }

  return jaro + prefix * 0.1 * (1.0 - jaro);
}

/**
 * Token-based relevance scoring: computes query token coverage, token-level
 * edit distance, and sequence alignment.
 */
export function calculateTokenRelevance(
  query: string,
  targetTitle: string,
  targetArtist?: string
): number {
  const normQ = normalizeArabicText(query).toLowerCase().trim();
  const qTokens = normQ.split(/\s+/).filter(Boolean);
  if (!qTokens.length) return 0.0;

  const normTitle = normalizeArabicText(targetTitle).toLowerCase().trim();
  const titleTokens = normTitle.split(/\s+/).filter(Boolean);

  const normArtist = targetArtist ? normalizeArabicText(targetArtist).toLowerCase().trim() : '';
  const artistTokens = normArtist.split(/\s+/).filter(Boolean);

  if (normTitle === normQ || normArtist === normQ) return 1.0;
  if (`${normArtist} ${normTitle}` === normQ || `${normTitle} ${normArtist}` === normQ) return 1.0;

  let totalSim = 0.0;

  for (const qTok of qTokens) {
    let best = 0.0;
    for (const tTok of titleTokens) {
      if (tTok === qTok) {
        best = Math.max(best, 1.0);
      } else if (tTok.startsWith(qTok) || qTok.startsWith(tTok)) {
        best = Math.max(best, 0.85);
      } else {
        const sim = jaroWinklerSimilarity(qTok, tTok);
        if (sim >= 0.8) best = Math.max(best, sim);
      }
    }

    for (const aTok of artistTokens) {
      if (aTok === qTok) {
        best = Math.max(best, 1.0);
      } else if (aTok.startsWith(qTok) || qTok.startsWith(aTok)) {
        best = Math.max(best, 0.85);
      } else {
        const sim = jaroWinklerSimilarity(qTok, aTok);
        if (sim >= 0.8) best = Math.max(best, sim);
      }
    }

    totalSim += best;
  }

  const coverage = totalSim / qTokens.length;
  const coverageFactor = coverage < 0.6 ? coverage * 0.5 : coverage < 0.99 ? coverage * 0.85 : 1.0;

  let bonus = 0.0;
  if (normTitle.startsWith(normQ) || normArtist.startsWith(normQ)) {
    bonus += 0.15;
  } else if (normTitle.includes(normQ) || normArtist.includes(normQ)) {
    bonus += 0.1;
  }

  return Math.min(1.0, Math.max(0.0, coverageFactor * 0.75 + bonus));
}

/**
 * Composite scoring formula:
 * Score = (0.45 * text_relevance) + (0.25 * popularity) + (0.15 * exact_match_boost) + (0.10 * type_priority) + (0.05 * source_trust)
 */
export function computeCompositeScore(
  textRel: number,
  popularity: number,
  exactBoost: number,
  typePriority: number,
  sourceTrust: number
): number {
  const score =
    0.45 * textRel +
    0.25 * popularity +
    0.15 * exactBoost +
    0.1 * typePriority +
    0.05 * sourceTrust;

  return Math.min(100, Math.max(0, score * 100));
}

/**
 * Platform trust weight calculation
 */
export function calculateSourceTrust(platform?: string, artistConfidence: number = 0.85): number {
  const p = (platform || 'youtube').toLowerCase();
  if (p.startsWith('sp') || p.includes('spotify') || p.includes('apple')) return 1.0;
  if (p.includes('deezer') || p.includes('itunes') || p.includes('dz_') || p.includes('it_')) return 0.9;
  if (p.includes('local')) return 0.8;
  if (p.includes('yt') || p.includes('youtube')) return 0.75;
  if (p.includes('soundcloud') || p.includes('sc_')) return artistConfidence >= 0.85 ? 0.85 : 0.5;
  return 0.7;
}

/**
 * Scores and ranks a collection of fused tracks by composite relevance.
 */
export function scoreAndRankTracks(query: string, tracks: FusedTrack[]): FusedTrack[] {
  const normQ = normalizeArabicText(query).toLowerCase().trim();

  return tracks
    .map(track => {
      const textRel = calculateTokenRelevance(query, track.t, track.a);
      const pop = track.popularity !== undefined ? track.popularity / 100.0 : 0.45;
      const exact =
        normalizeArabicText(track.t).toLowerCase() === normQ ||
        normalizeArabicText(track.a).toLowerCase() === normQ
          ? 1.0
          : normalizeArabicText(track.t).toLowerCase().startsWith(normQ) ||
            normalizeArabicText(track.a).toLowerCase().startsWith(normQ)
          ? 0.6
          : 0.0;
      const typePriority = 0.7;
      const trust = calculateSourceTrust(track.sourcePlatform, track.confidenceScore);

      const score = computeCompositeScore(textRel, pop, exact, typePriority, trust);
      return {
        ...track,
        relevanceScore: score,
        relevance_score: score
      };
    })
    .sort((a, b) => (b.relevanceScore || 0) - (a.relevanceScore || 0));
}
