/**
 * Shared YouTube Music id-shape helpers.
 *
 * Cards from YTM home shelves are sometimes mislabelled (a playlist card
 * typed as `album`), so routing must look at the ID, not just the shelf:
 * playlist-style ids go to the playlist/mix path, never to `openAlbumPage`.
 */

/** Playlist-style browse prefixes (InnerTube). */
const PLAYLIST_ID_RE = /^(VL|PL|RDCLAK|RDAMPL|RDEM|UU|LL|LM)/;

/**
 * `OLAK5uy…` is an album's audio playlist: it lists the album's tracks but
 * the card is still an album, so it routes to the album page.
 */
const ALBUM_PLAYLIST_ID_RE = /^OLAK5uy/;

function bareListId(id: string | null | undefined): string {
  const t = (id || '').trim();
  const listMatch = t.match(/[?&]list=([^&#]+)/);
  return listMatch ? listMatch[1] : t;
}

/**
 * True when `id` is a YouTube playlist id that should open as a playlist
 * (not an album). Album ids (`MPREb_…`, bare `OLAK…`) and album audio
 * playlists (`OLAK5uy…`) return false.
 * Accepts full `music.youtube.com/playlist?list=…` URLs too.
 */
export function isYtmPlaylistId(id: string | null | undefined): boolean {
  const raw = bareListId(id);
  return raw.length > 0 && PLAYLIST_ID_RE.test(raw);
}

/**
 * True when `id` can be fetched as a playlist tracklist: real playlists plus
 * album audio playlists (`OLAK5uy…`).
 */
export function isYtmListId(id: string | null | undefined): boolean {
  const raw = bareListId(id);
  return raw.length > 0 && (PLAYLIST_ID_RE.test(raw) || ALBUM_PLAYLIST_ID_RE.test(raw));
}

/** Strip a leading `VL` browse prefix to get the bare playlist id. */
export function stripVlPrefix(id: string): string {
  return (id || '').replace(/^VL/, '');
}
