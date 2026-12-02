/**
 * One rule for "is this string a real album name?".
 *
 * Unknown album = `undefined`. Never store a placeholder ("Single",
 * "YouTube", "SoundCloud Radio"), a genre, the containing playlist's title,
 * or subtitle noise (a year, a duration, a view count) in `Track.album`:
 * downstream code opens album pages and runs lookups by this string, so a
 * fake value turns into a wrong album page.
 */

/** Exact (case-insensitive) values that are never a real album. */
const PLACEHOLDER_ALBUMS = new Set([
  'single',
  'singles',
  'youtube',
  'youtube music',
  'youtube playlist',
  'soundcloud',
  'soundcloud single',
  'soundcloud radio',
  'soundcloud playlist',
  'radio',
  'trending',
  'unknown',
  'unknown album',
  'sadda',
  'podcast',
]);

/** Subtitle fragments that sit where an album would (YT Music "•" runs). */
const NOISE_PATTERNS: RegExp[] = [
  /^(19|20)\d{2}$/, // release year
  /^\d{1,2}(:\d{2}){1,2}$/, // duration 3:42 / 1:02:33
  /^[\d.,]+\s*[kmb]?\s*(views?|plays?|songs?|tracks?|subscribers?|likes?)$/i,
];

export interface AlbumNameContext {
  /** Track genre — some sources (SoundCloud) used to hand it out as the album. */
  genre?: string | null;
  /** Title of the playlist the track was imported from. */
  playlistTitle?: string | null;
  /** True when that playlist is the album itself (album link import). */
  playlistIsAlbum?: boolean;
  /** Accepted for call-site symmetry; a self-titled single is a real album. */
  trackTitle?: string | null;
}

const lc = (v?: string | null) => (v || '').trim().toLowerCase();

export function cleanAlbumName(raw?: string | null, ctx: AlbumNameContext = {}): string | undefined {
  const value = (raw || '').trim();
  if (!value) return undefined;
  const lower = value.toLowerCase();
  if (PLACEHOLDER_ALBUMS.has(lower)) return undefined;
  if (NOISE_PATTERNS.some((re) => re.test(value))) return undefined;
  if (ctx.genre && lower === lc(ctx.genre)) return undefined;
  if (!ctx.playlistIsAlbum && ctx.playlistTitle && lower === lc(ctx.playlistTitle)) return undefined;
  return value;
}

export function isPlaceholderAlbum(raw?: string | null, ctx?: AlbumNameContext): boolean {
  return cleanAlbumName(raw, ctx) === undefined;
}
