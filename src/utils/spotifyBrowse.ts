import { hasBackendCode } from './backend/errors';
import type { DailyMixData, Track, UserProfile } from '../types';
import { queryOptions } from '@tanstack/react-query';
import { accountQueryKey, queryClient } from '../services/queryClient';
import {
  fetchSpotifyPlaylistDetails,
  spotifySonoraPlaylistDetail,
  spotifySonoraPlaylistTracks,
  type SpotifyPublicPlaylist,
} from './backend/spotify';

type SpotifyBrowseTarget = { kind: 'user' | 'playlist'; id: string };

export function parseSpotifyBrowseLink(input: string): SpotifyBrowseTarget | null {
  const direct = /^spotify:(user|playlist):([^/?#]+)$/i.exec(input.trim());
  let kind = direct?.[1]?.toLowerCase();
  let rawId = direct?.[2];
  try {
    if (!direct) {
      const url = new URL(input.trim());
      if (url.origin !== 'https://open.spotify.com') return null;
      const match = /^\/(?:intl-[a-z-]+\/)?(user|playlist)\/([^/]+)\/?$/i.exec(url.pathname);
      kind = match?.[1]?.toLowerCase();
      rawId = match?.[2];
    }
    if (!rawId) return null;
    const id = decodeURIComponent(rawId);
    if (kind === 'playlist') return /^[a-z0-9]{22}$/i.test(id) ? { kind, id } : null;
    if (kind !== 'user' || id === '.' || id === '..' || id.startsWith('spotify:') || !/^[^/\\\s\p{Cc}]{1,256}$/u.test(id)) return null;
    return { kind, id };
  } catch {
    return null;
  }
}

type SpotifyAccount = Pick<UserProfile, 'id' | 'spotifyUsername' | 'spotifyConnected'>;

export function spotifyPlaylistQuery(user: SpotifyAccount, id: string) {
  return queryOptions({
    queryKey: accountQueryKey(user.id, 'spotify', user.spotifyConnected ? user.spotifyUsername : null, 'playlist', id),
    queryFn: () => fetchSpotifyPlaylist(id),
  });
}

async function fetchSpotifyPlaylist(id: string) {
  let detail: Awaited<ReturnType<typeof spotifySonoraPlaylistDetail>> | null = null;
  let tracks: Track[] = [];
  try {
    detail = await spotifySonoraPlaylistDetail(id);
    tracks = detail?.tracks ?? [];
  } catch (error) {
    if (!hasBackendCode(error, 'auth')) {
      tracks = await spotifySonoraPlaylistTracks(id).catch(() => []);
    }
  }
  if (!tracks.length && !detail?.title) {
    const fallback = await fetchSpotifyPlaylistDetails(`https://open.spotify.com/playlist/${id}`);
    if (fallback?.tracks.length) {
      detail = fallback;
      tracks = fallback.tracks;
    }
  }
  if (!detail?.title && !tracks.length) throw new Error('Spotify playlist unavailable');
  return { detail, tracks };
}

export function spotifyPlaylistMix(
  { detail, tracks }: Awaited<ReturnType<typeof fetchSpotifyPlaylist>>,
  playlist: Pick<SpotifyPublicPlaylist, 'id'> & Partial<SpotifyPublicPlaylist>,
  artistSeed = 'Spotify',
): DailyMixData {
  return {
    id: `spotify_playlist_${playlist.id}`,
    title: detail?.title || playlist.title || 'Spotify playlist',
    artistSeed,
    coverUrl: detail?.coverUrl || playlist.coverUrl || undefined,
    description: 'Spotify',
    bgGradient: '',
    tracks,
  };
}

export async function loadSpotifyPlaylist(
  user: SpotifyAccount,
  playlist: Pick<SpotifyPublicPlaylist, 'id'> & Partial<SpotifyPublicPlaylist>,
  artistSeed?: string,
): Promise<DailyMixData> {
  return spotifyPlaylistMix(await queryClient.fetchQuery(spotifyPlaylistQuery(user, playlist.id)), playlist, artistSeed);
}
