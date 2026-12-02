import type { FuzzyCorrection, UnifiedSearchSectionedResponse } from '../../types';

/**
 * The Rust search engine serializes camelCase (`topResult`, `didYouMean`,
 * `normalizedQuery`, `correctedQuery`, `originalQuery`; see models.rs) while
 * the TS types and the web fallback use snake_case. Normalize at the IPC
 * boundary so every consumer sees one shape. Reading the camelCase fields
 * directly used to leave them `undefined`, so desktop users never saw the
 * top result or "Did you mean".
 */
type Raw = Record<string, unknown> | null | undefined;

export function normalizeFuzzyCorrection(raw: Raw): FuzzyCorrection | null {
  if (!raw || typeof raw !== 'object') return null;
  const corrected = (raw.corrected_query ?? raw.correctedQuery) as string | undefined;
  if (!corrected) return null;
  return {
    original_query: String(raw.original_query ?? raw.originalQuery ?? ''),
    corrected_query: corrected,
    similarity: Number(raw.similarity ?? 0),
    confidence: String(raw.confidence ?? ''),
  };
}

type Album = UnifiedSearchSectionedResponse['albums'][number];

/** Rust `SearchAlbum` renames cover_url/release_year/release_type/track_count. */
function normalizeAlbum(raw: Record<string, unknown>): Album {
  return {
    ...(raw as unknown as Album),
    cover_url: String(raw.cover_url ?? raw.coverUrl ?? ''),
    release_year: (raw.release_year ?? raw.releaseYear ?? undefined) as string | undefined,
    release_type: (raw.release_type ?? raw.type ?? undefined) as string | undefined,
    track_count: (raw.track_count ?? raw.trackCount ?? undefined) as number | undefined,
  };
}

/** Rust tags the top result `artist`/`album`/`track`/`playlist`; TS uses capitalized tags. */
function normalizeTopResult(raw: Raw): UnifiedSearchSectionedResponse['top_result'] {
  if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string') return null;
  const tag = raw.type.charAt(0).toUpperCase() + raw.type.slice(1).toLowerCase();
  if (!['Artist', 'Album', 'Track', 'Playlist'].includes(tag)) return null;
  const item = (raw.item || {}) as Record<string, unknown>;
  return {
    type: tag,
    item: tag === 'Album' ? normalizeAlbum(item) : item,
  } as UnifiedSearchSectionedResponse['top_result'];
}

export function normalizeSectionedResponse(raw: Raw): UnifiedSearchSectionedResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const albums = Array.isArray(raw.albums) ? (raw.albums as Record<string, unknown>[]).map(normalizeAlbum) : [];
  return {
    query: String(raw.query ?? ''),
    normalized_query: String(raw.normalized_query ?? raw.normalizedQuery ?? ''),
    top_result: normalizeTopResult((raw.top_result ?? raw.topResult) as Raw),
    artists: (raw.artists as UnifiedSearchSectionedResponse['artists']) || [],
    tracks: (raw.tracks as UnifiedSearchSectionedResponse['tracks']) || [],
    albums,
    did_you_mean: normalizeFuzzyCorrection((raw.did_you_mean ?? raw.didYouMean) as Raw),
  };
}
