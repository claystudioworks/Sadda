import { platformTrackId } from '../utils/trackIds';
import { Track } from '../types';
import { TauriBackendService, isTauriEnvironment } from '../utils/tauriBackend';
import { isSafeExternalUrl } from '../utils/urlSafety';
import { createLogger } from '../utils/logger';
import { formatDuration } from '../lib/format';
import { queryClient } from './queryClient';

const log = createLogger('YouTube');

export interface YouTubePlaylistData {
  title: string;
  description?: string;
  artwork_url?: string;
  user?: { username: string; avatar_url?: string };
  tracks: Track[];
}

export class YouTubeService {
  /**
   * Check if a string is a YouTube or YouTube Music URL
   */
  static isYouTubeUrl(url: string): boolean {
    if (!url || !isSafeExternalUrl(url)) return false;
    const trimmed = url.trim().toLowerCase();
    return (
      trimmed.includes('youtube.com/') ||
      trimmed.includes('youtu.be/') ||
      trimmed.includes('music.youtube.com/')
    );
  }

  /** Share native tracklists across catalog shelves. Empty results can be retried immediately. */
  static getCatalogPlaylistTracks(listId: string): Promise<Track[]> {
    return queryClient.fetchQuery({
      queryKey: ['youtube', 'catalog-playlist', listId, 'tracks'],
      queryFn: () => TauriBackendService.resolveYouTubePlaylist(`https://music.youtube.com/playlist?list=${encodeURIComponent(listId)}`),
      staleTime: ({ state }) => state.data?.length ? 5 * 60_000 : 0,
    });
  }

  static getCatalogPlaylist(listId: string): Promise<YouTubePlaylistData | null> {
    return queryClient.fetchQuery({
      queryKey: ['youtube', 'catalog-playlist', listId, 'details'],
      queryFn: () => YouTubeService.resolveLink(`https://music.youtube.com/playlist?list=${encodeURIComponent(listId)}`, listId),
      staleTime: ({ state }) => state.data?.tracks.length ? 5 * 60_000 : 0,
    });
  }

  /** Resolve imported links directly; only known catalog playlists share query results. */
  static resolveYouTubeLink(url: string): Promise<YouTubePlaylistData | null> {
    return YouTubeService.resolveLink(url);
  }

  private static async resolveLink(url: string, catalogListId?: string): Promise<YouTubePlaylistData | null> {
    const cleanUrl = url.trim();
    if (!cleanUrl || !isSafeExternalUrl(cleanUrl)) return null;

    log.info('Resolving YouTube link', cleanUrl);

    // 1. If running in Tauri Desktop environment, use native Rust YtMusicEngine
    if (isTauriEnvironment()) {
      try {
        const rawTracks = catalogListId
          ? await YouTubeService.getCatalogPlaylistTracks(catalogListId)
          : await TauriBackendService.resolveYouTubePlaylist(cleanUrl);
        if (rawTracks && rawTracks.length > 0) {
          const nowIso = new Date().toISOString();
          const tracks: Track[] = rawTracks.map((tr) => ({
            ...tr,
            // The Rust id is already `yt_<videoId>`. Appending idx/time broke the
            // exact-video lookup; duplicates in a list are told apart by position.
            id: tr.id,
            dateAdded: tr.dateAdded || nowIso,
          }));

          const first = tracks[0];
          const albumTitle =
            first.album && first.album !== 'YouTube' && first.album !== 'YouTube Track' && first.album !== 'YouTube Playlist'
              ? first.album
              : (tracks.length === 1 && first.t && !first.t.startsWith('YouTube Track') ? first.t : 'YouTube Playlist');
          const cover = first.coverUrl || '';

          log.info('Resolved YouTube via Tauri backend', albumTitle, `${tracks.length} tracks`);
          return {
            title: albumTitle,
            description: `YouTube Playlist with ${tracks.length} tracks`,
            artwork_url: cover,
            user: { username: first.a || 'YouTube Artist' },
            tracks
          };
        }
      } catch (err) {
        log.warn('Tauri YouTube resolution warning', err);
      }
    }

    // 2. Web fallback (Invidious / YouTube oEmbed)
    try {
      if (cleanUrl.includes('list=')) {
        const listId = cleanUrl.split('list=')[1]?.split('&')[0];
        if (listId) {
          const res = await fetch(`https://invidious.privacydev.net/api/v1/playlists/${listId}`);
          if (res.ok) {
            const data = await res.json();
            const nowIso = new Date().toISOString();
            const tracks: Track[] = (data.videos || []).map((v: { videoId?: string; title?: string; author?: string; lengthSeconds?: number | string; published?: number; videoThumbnails?: Array<{ quality?: string; url?: string }> }, idx: number) => {
              const lenSec = Number(v.lengthSeconds) || undefined;
              const bestThumb = (v.videoThumbnails && v.videoThumbnails.length > 0)
                ? (v.videoThumbnails.find((t: { quality?: string; url?: string }) => t.quality === 'maxresdefault' || t.quality === 'sddefault') || v.videoThumbnails[v.videoThumbnails.length - 1])?.url
                : `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`;

              return {
                id: platformTrackId('yt', v.videoId),
                t: v.title || `YouTube Track #${idx + 1}`,
                a: v.author || 'YouTube Artist',
                d: lenSec !== undefined ? formatDuration(lenSec) : undefined,
                album: undefined,
                durationSec: lenSec,
                coverUrl: bestThumb,
                dateAdded: v.published ? new Date(v.published * 1000).toISOString() : nowIso,
              };
            });

            log.info('Resolved YouTube playlist', data.title || 'YouTube Playlist', `${tracks.length} tracks`);
            return {
              title: data.title || 'YouTube Playlist',
              description: data.description || `YouTube Playlist with ${tracks.length} tracks`,
              artwork_url: data.playlistThumbnail || (tracks[0] && tracks[0].coverUrl),
              user: { username: data.author || 'YouTube' },
              tracks
            };
          }
          log.warn('Invidious playlist fetch failed, falling back to oEmbed', res.status);
        }
      }

      // Single track fallback via oEmbed
      const oembedRes = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`);
      if (oembedRes.ok) {
        const odata = await oembedRes.json();
        log.info('Resolved YouTube via oEmbed', odata.title || 'YouTube Video');
        return {
          title: odata.title || 'YouTube Video',
          description: 'Imported from YouTube',
          artwork_url: odata.thumbnail_url,
          user: { username: odata.author_name || 'YouTube Channel' },
          tracks: [{
            id: undefined,
            t: odata.title || 'YouTube Track',
            a: odata.author_name || 'YouTube Artist',
            d: undefined,
            album: undefined,
            coverUrl: odata.thumbnail_url
          }]
        };
      }
    } catch (err) {
      log.warn('Web YouTube resolution error', err);
    }

    return null;
  }
}
