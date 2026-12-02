import { Track } from '../types';

/**
 * Utility to filter and sanitize real music artists vs. generic SoundCloud / YouTube
 * uploaders, bot accounts, leak channels, aggregator channels, and platform placeholders (Spotify, YouTube Music, etc.).
 */

// Patterns indicating a platform placeholder, generic uploader, aggregator, or bot channel rather than a real artist
const UPLOADER_BLACKLIST_PATTERNS = [
  /^user-\d+/i,
  /^(spotify|spotify\s*artist|spotify\s*music|spotify\s*playlist|spotify\s*album)$/i,
  /^(youtube|youtube\s*music|yt\s*music|unknown\s*artist|various\s*artists)$/i,
  /^(soundcloud|soundcloud\s*artist|soundcloud\s*uploader|soundcloud\s*verified|soundcloud\s*music)$/i,
  /^(bandcamp|apple\s*music|deezer|tidal|audiomack)$/i,
  /\b(official\s+audio|official\s+video|official\s+channel|official\s+page)\b/i,
  /\b(records|recordings|recording\s+co|entertainment|media\s+group|music\s+group)\b/i,
  /\b(uploads?|re-?uploads?|reposts?|archives?|vault|leaks?|unreleased)\b/i,
  /\b(nightcore|slowed(\s*\+?\s*reverb)?|bass\s*boost(ed)?|8d\s*audio|lo-?fi\s*beats|sped\s*up)\b/i,
  /\b(lyrics?\s*video|lyric\s*channel|audio\s*library|hq\s*audios?|soundtracks?)\b/i,
  /\b(daily\s*music|trap\s*nation|chill\s*nation|house\s*music|electronic\s*hub)\b/i,
  /\b(vevo|topic|promo|promotions?)\b/i,
];

/**
 * Test whether a given name is a legitimate musical artist rather than a platform placeholder or uploader
 */
export function isLegitArtist(rawName?: string): boolean {
  if (!rawName) return false;
  const name = rawName.trim();
  if (name.length < 2 || name.length > 50) return false;

  // Must contain at least one Unicode letter (supports Arabic, English, etc.)
  if (!/\p{L}/u.test(name)) return false;

  for (const pattern of UPLOADER_BLACKLIST_PATTERNS) {
    if (pattern.test(name)) {
      return false;
    }
  }

  return true;
}

import { resolveSoundCloudMetadata } from './artistResolver';

/**
 * Safely splits a combined artist string into individual artist names.
 * Correctly handles Arabic conjunctions (requires surrounding whitespace for ' و ')
 * and Arabic comma ('،') without breaking Arabic names containing 'و' (e.g. فيروز, مروان, عمرو).
 */
export function splitArtistNames(rawArtist?: string): string[] {
  if (!rawArtist || typeof rawArtist !== 'string') return [];
  const trimmed = rawArtist.trim();
  if (!trimmed) return [];

  return trimmed
    .split(/(?:,\s*|،\s*|\s*&\s*|\s*\/\s*|\s+و\s+|\s+(?:feat\.?|ft\.?|and|with|vs\.?|x)\s+)/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Extract clean real artist and track title using the canonical artist resolver.
 */
export function extractRealArtistAndTitle(
  rawArtist: string = '',
  rawTitle: string = ''
): { artist: string; title: string } {
  const resolved = resolveSoundCloudMetadata(rawTitle, rawArtist);
  return {
    artist: resolved.artist || rawArtist || 'Unknown Artist',
    title: resolved.title || rawTitle || 'Untitled Track'
  };
}

/**
 * Sanitize all metadata of a Track so platform names like "Spotify", "YouTube Music",
 * "SoundCloud" never appear in artist or album fields.
 */
export function cleanTrackMetadata(track: Track): Track {
  if (!track) return track;
  const { artist, title } = extractRealArtistAndTitle(track.a, track.t);

  // Clean album field: remove platform placeholders and invalid album strings
  let cleanAlbum = track.album?.trim();
  if (cleanAlbum) {
    const lowerAlbum = cleanAlbum.toLowerCase();
    if (
      lowerAlbum === 'spotify' ||
      lowerAlbum === 'spotify playlist' ||
      lowerAlbum === 'spotify album' ||
      lowerAlbum === 'youtube' ||
      lowerAlbum === 'youtube music' ||
      lowerAlbum === 'soundcloud' ||
      lowerAlbum === 'bandcamp' ||
      lowerAlbum === 'apple music' ||
      lowerAlbum === 'various artists' ||
      lowerAlbum.startsWith('http://') ||
      lowerAlbum.startsWith('https://') ||
      lowerAlbum.startsWith('spotify:')
    ) {
      cleanAlbum = undefined;
    }
  }

  return {
    ...track,
    t: title || track.t,
    a: artist || 'Unknown Artist',
    album: cleanAlbum,
  };
}

/**
 * Normalizes artist string for comparison (strips accents, punctuation, lowercase).
 */
export function normalizeArtistString(str?: string): string {
  if (!str) return '';
  return str
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s\-_.'`]/g, '');
}

/**
 * Checks if a candidate artist name strictly matches the target artist as the primary or featured artist.
 */
export function isArtistStrictMatch(candidateArtist?: string, targetArtist?: string): boolean {
  if (!candidateArtist || !targetArtist) return false;
  const cNorm = normalizeArtistString(candidateArtist);
  const tNorm = normalizeArtistString(targetArtist);
  if (!cNorm || !tNorm) return false;
  if (cNorm === tNorm || cNorm.includes(tNorm) || tNorm.includes(cNorm)) return true;

  // Split on delimiters (commas, &, feat, ft, with, x, vs, and, و)
  const parts = splitArtistNames(candidateArtist)
    .map(p => normalizeArtistString(p))
    .filter(Boolean);

  return parts.some(p => p === tNorm || p.includes(tNorm) || tNorm.includes(p));
}

/**
 * Checks if an album genuinely belongs to the artist rather than being a tribute, karaoke,
 * cover compilation, or another artist's album with the target artist mentioned in title.
 */
export function isLegitArtistAlbum(albumTitle?: string, albumArtist?: string, targetArtist?: string): boolean {
  if (!albumTitle || !targetArtist) return false;
  if (!isArtistStrictMatch(albumArtist, targetArtist)) return false;

  const titleLc = albumTitle.toLowerCase();
  const cNorm = normalizeArtistString(albumArtist);
  const tNorm = normalizeArtistString(targetArtist);

  // Reject third-party tribute / rearranged / karaoke / cover compilations
  if (
    titleLc.includes('tribute to') ||
    titleLc.includes('tribute') ||
    titleLc.includes('rearranged') ||
    titleLc.includes('karaoke') ||
    titleLc.includes('instrumental version') ||
    titleLc.includes('cover versions')
  ) {
    if (cNorm !== tNorm) return false;
  }

  return true;
}

/**
 * Detects whether a string is a raw platform identifier (e.g. sc_139264066,
 * sp_0nL71ZAhZdoMvtGPNs8oHH) rather than a human-readable title or artist name.
 * Used to prevent displaying internal IDs in mix titles and descriptions.
 */
export function looksLikePlatformId(s?: string): boolean {
  if (!s) return true;
  const trimmed = s.trim();
  if (!trimmed) return true;
  return /^(sc_\d+|sp_[a-zA-Z0-9]{10,}|yt_[a-zA-Z0-9_-]{8,}|dz_\d+)$/.test(trimmed);
}
