import { Track } from '../types';

// ─── Source Detection ──────────────────────────────────────────────────────────

export type TrackSourceId =
  | 'soundcloud'
  | 'youtube'
  | 'deezer'
  | 'apple_music'
  | 'lastfm'
  | 'sadda';

export interface TrackSourceInfo {
  id: TrackSourceId;
  label: string;
  color: string;        // Primary brand color for badges
  bgColor: string;      // Subtle background for light badges
  icon: string;         // SF Symbol icon name
}

const SOURCE_MAP: Record<TrackSourceId, Omit<TrackSourceInfo, 'id'>> = {
  soundcloud: {
    label: 'SoundCloud',
    color: '#FF5500',
    bgColor: 'rgba(255, 85, 0, 0.12)',
    icon: 'waveform',
  },
  youtube: {
    label: 'YouTube Music',
    color: '#FF0000',
    bgColor: 'rgba(255, 0, 0, 0.10)',
    icon: 'play.rectangle.fill',
  },
  deezer: {
    label: 'Deezer',
    color: '#A238FF',
    bgColor: 'rgba(162, 56, 255, 0.12)',
    icon: 'headphones',
  },
  apple_music: {
    label: 'Apple Music',
    color: '#FC3C44',
    bgColor: 'rgba(252, 60, 68, 0.10)',
    icon: 'music.note',
  },
  lastfm: {
    label: 'Last.fm',
    color: '#D51007',
    bgColor: 'rgba(213, 16, 7, 0.10)',
    icon: 'chart.bar.fill',
  },
  sadda: {
    label: 'sadda',
    color: 'var(--accent-purple)',
    bgColor: 'var(--bg-hover)',
    icon: 'music.quarternote.3',
  },
};

/**
 * Determines the source platform of a track from its `id` prefix.
 */
export function getTrackSource(track: Track): TrackSourceInfo {
  const id = track.id || '';

  if (id.startsWith('sc_') || id.startsWith('soundcloud_')) {
    return { id: 'soundcloud', ...SOURCE_MAP.soundcloud };
  }
  if (id.startsWith('yt_') || id.startsWith('ytm_')) {
    return { id: 'youtube', ...SOURCE_MAP.youtube };
  }
  if (id.startsWith('dz_')) {
    return { id: 'deezer', ...SOURCE_MAP.deezer };
  }
  if (id.startsWith('it_') || id.startsWith('apple_')) {
    return { id: 'apple_music', ...SOURCE_MAP.apple_music };
  }
  if (id.startsWith('lfm_')) {
    return { id: 'lastfm', ...SOURCE_MAP.lastfm };
  }

  // Fallback heuristics from audioUrl or album metadata
  const audioUrl = (track.audioUrl || '').toLowerCase();
  const album = (track.album || '').toLowerCase();

  if (audioUrl.includes('soundcloud.com') || audioUrl.includes('sndcdn.com') || album === 'soundcloud single') {
    return { id: 'soundcloud', ...SOURCE_MAP.soundcloud };
  }
  if (audioUrl.includes('youtube.com') || audioUrl.includes('googlevideo.com') || album === 'youtube') {
    return { id: 'youtube', ...SOURCE_MAP.youtube };
  }

  return { id: 'sadda', ...SOURCE_MAP.sadda };
}

/**
 * Returns true if the track originates from SoundCloud.
 */
export function isSoundCloudTrack(track?: Track | null): boolean {
  if (!track) return false;
  const id = track.id || '';
  if (id.startsWith('sc_') || id.startsWith('soundcloud_')) return true;
  const audioUrl = (track.audioUrl || '').toLowerCase();
  const coverUrl = (track.coverUrl || '').toLowerCase();
  const album = (track.album || '').toLowerCase();
  if (
    audioUrl.includes('soundcloud.com') ||
    audioUrl.includes('sndcdn.com') ||
    coverUrl.includes('sndcdn.com') ||
    coverUrl.includes('soundcloud.com') ||
    album === 'soundcloud' ||
    album === 'soundcloud single' ||
    album === 'soundcloud playlist' ||
    album === 'soundcloud radio'
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true if the album name represents a genuine album (not a placeholder, single, or platform name).
 */
export function isRealAlbum(album?: string | null): boolean {
  if (!album) return false;
  const clean = album.trim().toLowerCase();
  if (
    !clean ||
    clean === '—' ||
    clean === '-' ||
    clean === 'single' ||
    clean === 'singles' ||
    clean === 'ep & singles' ||
    clean === 'soundcloud' ||
    clean === 'soundcloud single' ||
    clean === 'soundcloud playlist' ||
    clean === 'soundcloud radio' ||
    clean === 'youtube' ||
    clean === 'youtube music' ||
    clean === 'unknown album' ||
    clean === 'unknown'
  ) {
    return false;
  }
  return true;
}

/**
 * Returns true if the track belongs to a genuine album and is NOT a SoundCloud source track.
 */
export function isTrackFromRealAlbum(track?: Track | null): boolean {
  if (!track) return false;
  if (isSoundCloudTrack(track)) return false;
  if (!track.album) return false;
  if (!track.a || track.a === '—' || track.a === 'Unknown Artist') return false;
  return isRealAlbum(track.album);
}

/**
 * Returns true if the track is from SoundCloud and was NOT resolved to a canonical artist (i.e. is an indie uploader/creator).
 */
export function isSoundCloudUnresolvedCreator(track?: Track | null): boolean {
  if (!track) return false;
  if (!isSoundCloudTrack(track)) return false;
  const confidence = track.confidence || track.artistConfidence;
  if (confidence === 'high') {
    return false;
  }
  return true;
}

// ─── External URL Generation ───────────────────────────────────────────────────

/**
 * Extracts a raw numeric/string ID from a prefixed track ID.
 * e.g. "dz_12345" → "12345", "yt_abc123_456" → "abc123"
 */
function extractRawId(trackId: string, prefix: string): string {
  const stripped = trackId.replace(new RegExp(`^${prefix}`), '');
  // Take the first segment before any underscore-timestamp suffix
  // But be careful: YouTube IDs can contain hyphens and underscores
  // For dz_ and it_, the numeric ID is always the first segment
  return stripped.split('_')[0] || stripped;
}

/**
 * Generates the best external URL for a track on its source platform.
 * Returns a direct link when possible, falls back to a search URL.
 */
export function getTrackExternalUrl(track: Track): string {
  const source = getTrackSource(track);
  const title = encodeURIComponent((track.t || '').trim());
  const artist = encodeURIComponent((track.a || '').trim());
  const id = track.id || '';

  switch (source.id) {
    case 'soundcloud': {
      // Prefer the human-facing permalink captured from the SoundCloud API
      // (https://soundcloud.com/artist/track). The api.soundcloud.com JSON
      // endpoint is useless in a browser and must never be shown to users.
      if (track.externalUrl && track.externalUrl.includes('soundcloud.com/')
          && !track.externalUrl.includes('api.soundcloud.com') && !track.externalUrl.includes('api-v2.soundcloud.com')) {
        return track.externalUrl;
      }
      // Fallback for tracks resolved before externalUrl was tracked: send
      // users to a search instead of an unusable API endpoint.
      return `https://soundcloud.com/search?q=${artist}+${title}`;
    }

    case 'youtube': {
      // YouTube IDs look like yt_VIDEO_ID or yt_VIDEO_ID_timestamp
      const rawId = id.replace(/^yt_/, '').replace(/^ytm_/, '');
      // YouTube video IDs are 11 chars, may contain letters, numbers, hyphens, underscores
      const videoId = rawId.match(/^([a-zA-Z0-9_-]{11})/)?.[1];
      if (videoId) {
        return `https://music.youtube.com/watch?v=${videoId}`;
      }
      return `https://music.youtube.com/search?q=${artist}+${title}`;
    }

    case 'deezer': {
      const rawId = extractRawId(id, 'dz_');
      if (rawId && /^\d+$/.test(rawId)) {
        return `https://www.deezer.com/track/${rawId}`;
      }
      return `https://www.deezer.com/search/${artist}%20${title}`;
    }

    case 'apple_music': {
      const appleId = extractRawId(id, 'apple_');
      if (id.startsWith('apple_') && appleId && /^\d+$/.test(appleId)) {
        return `https://music.apple.com/song/${appleId}`;
      }
      // iTunes IDs look like it_TRACK_ID or it_TRACK_ID_index
      const rawId = extractRawId(id, 'it_');
      if (rawId && /^\d+$/.test(rawId)) {
        // iTunes lookup URL that redirects to Apple Music
        return `https://music.apple.com/search?term=${artist}+${title}`;
      }
      return `https://music.apple.com/search?term=${artist}+${title}`;
    }

    case 'lastfm': {
      const artistName = (track.a || '').trim();
      const trackName = (track.t || '').trim();
      return `https://www.last.fm/music/${encodeURIComponent(artistName)}/_/${encodeURIComponent(trackName)}`;
    }

    default: {
      if (id.startsWith('sp_') || id.startsWith('spotify_')) {
        const rawId = id.replace(/^sp_/, '').replace(/^spotify_/, '').split('_')[0];
        if (rawId && /^[a-zA-Z0-9]{22}$/.test(rawId)) {
          return `https://open.spotify.com/track/${rawId}`;
        }
      }
      return `https://music.youtube.com/search?q=${artist}+${title}`;
    }
  }
}

/**
 * Generates an external URL for a SoundCloud uploader / creator profile.
 */
export function getSoundCloudUploaderUrl(target: Track | string): string {
  if (typeof target === 'object' && target !== null) {
    if (target.uploaderUrl) return target.uploaderUrl;
    const name = target.uploaderName || target.a;
    if (name) {
      const clean = name.trim();
      if (/^[a-zA-Z0-9_-]+$/.test(clean)) {
        return `https://soundcloud.com/${clean}`;
      }
      return `https://soundcloud.com/search/people?q=${encodeURIComponent(clean)}`;
    }
    return 'https://soundcloud.com';
  }

  const clean = (target || '').trim();
  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    return clean;
  }
  if (/^[a-zA-Z0-9_-]+$/.test(clean)) {
    return `https://soundcloud.com/${clean}`;
  }
  if (clean) {
    return `https://soundcloud.com/search/people?q=${encodeURIComponent(clean)}`;
  }
  return 'https://soundcloud.com';
}

/**
 * Returns a compact label suitable for small badges (max ~12 chars).
 */
export function getSourceBadgeLabel(track: Track): string {
  const source = getTrackSource(track);
  switch (source.id) {
    case 'soundcloud': return 'SoundCloud';
    case 'youtube':    return 'YouTube';
    case 'deezer':     return 'Deezer';
    case 'apple_music': return 'Apple Music';
    case 'lastfm':     return 'Last.fm';
    default:           return 'sadda';
  }
}

/**
 * Checks if a given audio URL is a 30-second marketing preview clip
 * (e.g. Deezer CDN, iTunes preview, Spotify 30s snippet) rather than a full track stream.
 */
export function isAudioPreviewUrl(url?: string | null): boolean {
  if (!url || typeof url !== 'string' || !url.trim()) return false;
  const u = url.toLowerCase();
  return (
    u.includes('dzcdn.net') ||
    u.includes('deezer.com') ||
    u.includes('cdns-preview') ||
    u.includes('audio-ssl.itunes.apple.com') ||
    u.includes('itunes.apple.com') ||
    u.includes('p.scdn.co') ||
    u.includes('/preview/') ||
    u.includes('preview-') ||
    u.includes('.preview.') ||
    u.includes('-preview.')
  );
}
