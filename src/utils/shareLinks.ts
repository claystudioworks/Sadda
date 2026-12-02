import type { AlbumContextData, ArtistContextData } from '../types';
import { YTMusicService } from '../services/ytMusicService';
import { getSoundCloudUploaderUrl } from './trackSource';
import { extractYtChannelId } from './identity';

/**
 * Real, shareable platform links for artists and albums.
 *
 * Copy-link used to hand out `music.youtube.com/search?q=...`, which is a
 * search, not the artist. These helpers prefer the platform's own page:
 * YouTube Music channel ids (UC...) come from the artist entry itself or the
 * existing unofficial YT Music resolver (`YTMusicService.resolveArtist`).
 * A search URL is only the last-resort fallback.
 */

export { extractYtChannelId };

export function ytMusicChannelUrl(channelId: string): string {
  return `https://music.youtube.com/channel/${channelId}`;
}

function isSoundCloudArtist(artist: ArtistContextData): boolean {
  return Boolean(
    artist.isSoundCloud ||
      artist.id?.startsWith('sc_') ||
      artist.id?.startsWith('sc:') ||
      artist.name.startsWith('sc:'),
  );
}

/** SoundCloud creator page: URL / permalink when we have one, else people search. */
function soundCloudArtistUrl(artist: ArtistContextData): string {
  // `sc_user_<n>` / `sc_<n>` carry numeric API ids, which are not page URLs.
  const id = (artist.id || '').replace(/^sc(_user_|[_:])/, '').trim();
  if (/^https?:\/\//i.test(id)) return id;
  // A non-numeric id is the creator permalink (soundcloud.com/<permalink>).
  if (id && !/^\d+$/.test(id) && /^[a-zA-Z0-9_-]+$/.test(id)) {
    return `https://soundcloud.com/${id}`;
  }
  return getSoundCloudUploaderUrl(artist.name.replace(/^sc:/, ''));
}

/**
 * Best shareable link for an artist. Resolves the YT Music channel id by name
 * when the entry doesn't carry one; falls back to a search only if that fails.
 */
export async function getArtistShareUrl(artist: ArtistContextData): Promise<string> {
  if (isSoundCloudArtist(artist)) return soundCloudArtistUrl(artist);
  if (artist.id && /^https?:\/\//i.test(artist.id)) return artist.id;

  const direct = extractYtChannelId(artist.id);
  if (direct) return ytMusicChannelUrl(direct);

  const name = artist.name.trim();
  try {
    const resolved = await YTMusicService.resolveArtist(name);
    const resolvedId = extractYtChannelId(resolved?.artistId);
    if (resolvedId) return ytMusicChannelUrl(resolvedId);
  } catch {
    // fall through to search
  }
  return `https://music.youtube.com/search?q=${encodeURIComponent(name)}`;
}

/** Album link: the YT Music album page when its browse/playlist id is known. */
export function getAlbumShareUrl(album: AlbumContextData): string {
  const id = (album.id || '').trim().replace(/^(ytm_alb_|yt_alb_|ytm_|yt_)/, '');
  if (/^MPREb_[\w-]+$/.test(id)) return `https://music.youtube.com/browse/${id}`;
  if (/^OLAK5uy_[\w-]+$/.test(id)) return `https://music.youtube.com/playlist?list=${id}`;
  if (/^https?:\/\//i.test(id)) return id;
  return `https://music.youtube.com/search?q=${encodeURIComponent(`${album.artist} ${album.name}`)}`;
}
