import { platformTrackId } from '../../utils/trackIds';
import { cleanAlbumName } from '../../utils/albumName';
import { Track } from '../../types';
import { createLogger } from '../../utils/logger';

const log = createLogger('iTunes');

export interface ITunesTrackResult {
  trackId: number;
  trackName: string;
  artistName: string;
  collectionName?: string;
  artworkUrl100?: string;
  trackTimeMillis?: number;
  previewUrl?: string;
  primaryGenreName?: string;
}

export class ITunesMetadataPlugin {
  static async searchTracks(query: string, limit = 50): Promise<Track[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    log.info('iTunes search', trimmed, limit);

    // Resolve YouTube and YouTube Music URLs directly via oEmbed
    if (trimmed.includes('youtube.com') || trimmed.includes('youtu.be')) {
      try {
        let videoId = '';
        if (trimmed.includes('v=')) {
          videoId = trimmed.split('v=')[1]?.split('&')[0] || '';
        } else if (trimmed.includes('youtu.be/')) {
          videoId = trimmed.split('youtu.be/')[1]?.split('?')[0] || '';
        } else if (trimmed.includes('/watch/')) {
          videoId = trimmed.split('/watch/')[1]?.split('?')[0] || '';
        }

        if (videoId) {
          const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
          const res = await fetch(oembedUrl);
          if (res.ok) {
            const data = await res.json();
            log.debug('YouTube oEmbed shortcut used', videoId);
            return [{
              id: `yt_${videoId}`,
              t: data.title || 'YouTube Track',
              a: data.author_name || 'YouTube Artist',
              album: undefined,
              d: '--:--',
              durationSec: undefined,
              coverUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
              audioUrl: undefined,
              coverColor: 'var(--accent-purple)'
            }];
          }
        }
      } catch (err) {
        log.warn('Failed to resolve YouTube URL via oEmbed:', err);
      }
    }

    try {
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=${limit}`;
      const response = await fetch(url);
      if (!response.ok) {
        log.warn('iTunes API returned non-ok status', response.status);
        return [];
      }

      const data = await response.json();
      if (!data.results || data.results.length === 0) {
        log.warn('iTunes API returned zero results', trimmed);
        return [];
      }

      return data.results.map((item: ITunesTrackResult) => {
        const coverUrl = item.artworkUrl100
          ? item.artworkUrl100.replace('100x100bb', '600x600bb')
          : undefined;

        // Unknown duration stays unknown (types.ts: never fabricate).
        const durationSec = item.trackTimeMillis ? Math.floor(item.trackTimeMillis / 1000) : undefined;
        const durationStr = durationSec !== undefined
          ? `${Math.floor(durationSec / 60)}:${String(durationSec % 60).padStart(2, '0')}`
          : undefined;

        return {
          id: platformTrackId('it', item.trackId),
          t: item.trackName,
          a: item.artistName,
          album: cleanAlbumName(item.collectionName),
          d: durationStr,
          durationSec: durationSec,
          coverUrl: coverUrl,
          audioUrl: undefined, // Force backend to resolve full stream (SoundCloud/Piped) instead of 30s preview
          coverColor: 'var(--accent-purple)'
        };
      });
    } catch (err) {
      log.warn('iTunes Metadata search error', err);
      return [];
    }
  }
}
