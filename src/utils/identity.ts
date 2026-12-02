/**
 * Canonical identity keys — the single source of truth for "are these two
 * entities the same thing" across navigation dedup, cache keys and follow
 * state.
 *
 * Rule: a real platform ID, when present, IS the identity. Only when no ID
 * exists do we fall back to a clearly-marked, normalized name key.
 *
 * The `name:`-prefixed fallback is deliberately unstable: the moment a
 * same-named entity gains a real ID (Step-2 id propagation), it keyed
 * differently from the lookalike — no more same-name collisions. Callers
 * must compute keys fresh at each use, never persist `name:` keys as if
 * they were permanent.
 */
import { normalizeArabicText } from './artistResolver';
import { normalizeArtistString } from './artistFilter';
import { Track, ArtistTarget, AlbumTarget } from '../types';

/**
 * Stable key derived from a display name: Arabic diacritics unified,
 * accents stripped, punctuation removed, lowercased.
 */
export function normalizeIdentityName(name?: string | null): string {
  if (!name) return '';
  const arabic = normalizeArabicText(String(name));
  return arabic ? normalizeArtistString(arabic) : '';
}

/**
 * Artist identity key. `id` (when present) IS the identity; otherwise the
 * key is the normalized name with an explicit `name:` marker.
 */
export function getArtistKey(target?: ArtistTarget | string | null): string {
  if (!target) return '';
  const t: { id?: string; name?: string } = typeof target === 'string' ? { name: target } : target;
  const id = (t.id || '').trim();
  if (id) return `id:${id.toLowerCase()}`;
  const name = (t.name || '').trim();
  return name ? `name:${normalizeIdentityName(name)}` : '';
}

/**
 * Album identity key. `id` (when present) IS the identity; otherwise the key
 * is normalized artist:::album, scoped by release type when known (an EP and
 * an Album sharing a name must not collide).
 */
export function getAlbumKey(target?: AlbumTarget | null): string {
  if (!target) return '';
  const id = (target.id || '').trim();
  if (id) return `id:${id.toLowerCase()}`;
  const artist = normalizeIdentityName(target.artist);
  const album = normalizeIdentityName(target.album || target.name);
  if (!artist && !album) return '';
  const type = target.type ? `::${target.type.toLowerCase()}` : '';
  return album ? `album:${artist}:::${album}${type}` : `album:${artist}`;
}

/**
 * Track identity key for browsing/dedup purposes. Do NOT use this for
 * list multi-selection — that path needs positional disambiguation and keeps
 * its own index-aware key.
 */
export function getTrackEntityKey(track?: Pick<Track, 'id' | 't' | 'a'> | null): string {
  if (!track) return '';
  const id = (track.id || '').trim();
  if (id) return `id:${id.toLowerCase()}`;
  return `track:${normalizeIdentityName(track.a)}:::${normalizeIdentityName(track.t)}`;
}

// ── Track keys ─────────────────────────────────────────────────────────────
// Track identity used to be spelled inline in several shapes
// (`artist:::title`, `title__artist`, `title-artist`, `title_artist`), and
// some of those never matched the keys they were compared against. Each
// purpose below has one helper; use these instead of building keys inline.

type TrackIdentityFields = Pick<Track, 'id' | 't' | 'a'>;

/**
 * Normalized `artist:::title` (trimmed, lowercased). "Is this the same
 * song?" for in-memory player checks, regardless of id.
 */
export function trackNameKey(track: Pick<Track, 't' | 'a'>): string {
  return `${(track.a || '').trim().toLowerCase()}:::${(track.t || '').trim().toLowerCase()}`;
}

/**
 * In-memory player identity (shuffle history, MPRIS, in-flight downloads):
 * the track id when present, otherwise `trackNameKey`. Not persisted.
 */
export function playbackTrackKey(track: TrackIdentityFields): string {
  return track.id || trackNameKey(track);
}

/**
 * Track id used by the recommendation engine. It is stored with play
 * events, so the format must stay exactly as it was: the id, otherwise
 * `artist:::title` lowercased (and NOT trimmed).
 */
export function recommendationTrackId(track: TrackIdentityFields): string {
  return track.id || `${track.a}:::${track.t}`.toLowerCase();
}

/** The name key `useLibraryLikes` puts in `likedTrackIds` for every liked track. */
export function likedNameKey(track: Pick<Track, 't' | 'a'>): string {
  return `${(track.t || '').toLowerCase()} - ${(track.a || '').toLowerCase()}`;
}

/**
 * Whether a track is in the liked set. Matches `toggleLike`, which treats
 * the same title + artist as the same track. Call sites used to look up
 * `${t}-${a}` or `${t}_${a}`, keys the set never contains, so a liked
 * track without an id never showed a filled heart.
 */
export function isTrackLiked(
  likedTrackIds: ReadonlySet<string>,
  track?: TrackIdentityFields | null,
): boolean {
  if (!track) return false;
  if (track.id && likedTrackIds.has(track.id)) return true;
  return likedTrackIds.has(likedNameKey(track));
}

// ── Follow-state identity ──────────────────────────────────────────────────
// Legacy follow entries (pre-id-propagation) carry a bare display name inside
// the `id` slot. These helpers distinguish a real platform id from a name
// masquerading as one, so follow reads/writes key off identity and never
// collide same-named artists.

const REAL_ID_PREFIXES = ['sp_', 'dz_', 'sc:', 'sc_', 'yt_', 'ytm_', 'it_', 'lfm_'];

/** True when the string looks like a real platform id, not a bare display name. */
export function isRealArtistId(id?: string): boolean {
  if (!id) return false;
  const v = id.trim();
  if (!v) return false;
  if (REAL_ID_PREFIXES.some((p) => v.startsWith(p))) return true;
  if (/^UC[\w-]{10,}$/.test(v)) return true; // YouTube channel id
  if (/^https?:\/\//i.test(v)) return true;  // profile / uploader URL
  return false;
}

export type FollowMatch =
  | { kind: 'id'; index: number }
  | { kind: 'name'; index: number }
  | { kind: 'upgrade'; index: number }
  | { kind: 'none' };

/**
 * Identity-aware lookup of a follow entry:
 *  - both sides carry real ids      -> strict id equality only
 *  - neither side carries a real id -> normalized name equality only
 *  - incoming real id vs legacy name-keyed entry with equal name -> 'upgrade'
 *    (bind the real id in place instead of duplicating during migration)
 * A name-only incoming click NEVER attaches to a real-id entry of the same
 * name — that is precisely the same-name-different-artist hazard.
 */
export function matchFollowEntry(
  list: ReadonlyArray<{ id?: string; name?: string }>,
  artistId?: string,
  artistName?: string,
): FollowMatch {
  const incomingId = (artistId || '').trim();
  const incomingIsReal = isRealArtistId(incomingId);
  const incomingNorm = normalizeIdentityName(artistName);
  let upgradeIndex = -1;
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    const entryId = (entry.id || '').trim();
    const entryIsReal = isRealArtistId(entryId);
    if (incomingIsReal) {
      if (entryIsReal && entryId.toLowerCase() === incomingId.toLowerCase()) {
        return { kind: 'id', index: i };
      }
      // Legacy same-name entry: remember as upgrade candidate, keep scanning
      // in case a real-id entry for the true artist comes later in the list.
      if (!entryIsReal && incomingNorm && normalizeIdentityName(entry.name) === incomingNorm) {
        upgradeIndex = i;
      }
    } else if (!entryIsReal && incomingNorm && normalizeIdentityName(entry.name) === incomingNorm) {
      return { kind: 'name', index: i };
    }
  }
  if (incomingIsReal && upgradeIndex >= 0) {
    return { kind: 'upgrade', index: upgradeIndex };
  }
  return { kind: 'none' };
}
const YT_CHANNEL_RE = /^UC[\w-]{20,}$/;

/** Pulls a YouTube Music channel id (`UC…`) out of the id forms the app stores. */
export function extractYtChannelId(id?: string): string | null {
  if (!id) return null;
  const v = id.trim().replace(/^(ytm_art_|yt_art_|ytm_|yt_)/, '');
  return YT_CHANNEL_RE.test(v) ? v : null;
}
