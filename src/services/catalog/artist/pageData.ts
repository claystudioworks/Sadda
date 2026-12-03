import type { ArtistPageData } from '../../../types';
import { normalizeArabicText } from '../../../utils/artistResolver';

export function emptyArtistPage(name: string): ArtistPageData {
  return {
    name, bio: '', monthlyListeners: '', playcount: '', verified: false,
    headerImage: '', avatarImage: '', tags: [], popularTracks: [],
    discography: { all: [], popular: [], albums: [], singles: [] },
    artistPlaylists: [], similarArtists: [], appearsOn: [], discoveredOn: [],
  };
}

/** Guard name-based lookups against unrelated artists; cross-script names are not directly comparable. */
export function artistIdentityMatches(requested: string, returned: string): boolean {
  const normalize = (s: string) => normalizeArabicText(s)
    .replace(/\b(the|el|al|ad|an|bin|bint)\b/g, ' ')
    .replace(/[^a-z0-9\u0600-\u06FF ]/g, '').replace(/\s+/g, ' ').trim();
  const a = normalize(requested);
  const b = normalize(returned);
  if (!a || !b || a.includes(b) || b.includes(a)) return true;
  const arabic = /[\u0600-\u06FF]/;
  if (arabic.test(a) !== arabic.test(b)) return true;

  const left = new Set(a.split(' '));
  const right = new Set(b.split(' '));
  let shared = 0;
  for (const token of left) if (right.has(token)) shared++;
  return shared / Math.max(left.size, right.size) >= 0.5;
}
