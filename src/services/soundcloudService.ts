import { platformTrackId } from '../utils/trackIds';
import { Track } from '../types';
import { TauriBackendService, isTauriEnvironment } from '../utils/tauriBackend';
import { isSafeExternalUrl } from '../utils/urlSafety';
import { createLogger } from '../utils/logger';
import { resolveSoundCloudMetadata } from '../utils/artistResolver';
import { formatDuration } from '../lib/format';

const log = createLogger('SoundCloud');

// SECURITY: no hardcoded fallback — a `VITE_` value is inlined into the shipped
// bundle, so a built-in default is public. Supply VITE_SOUNDCLOUD_CLIENT_ID.
const SOUNDCLOUD_CLIENT_ID = (import.meta.env.VITE_SOUNDCLOUD_CLIENT_ID || '').trim();

export interface SoundCloudPlaylistData {
  title: string;
  description?: string;
  artwork_url?: string;
  user?: { username: string; avatar_url?: string };
  tracks: Track[];
}

/** Raw SoundCloud track-list item (widget API, user uploads, nested wrappers). */
export interface SCRawListItem {
  id?: number | string;
  title?: string;
  t?: string;
  a?: string;
  artist?: string;
  duration?: number;
  durationSec?: number;
  genre?: string;
  artwork_url?: string;
  coverUrl?: string;
  created_at?: string;
  dateAdded?: string;
  bpm?: number;
  user?: { id?: number | string; username?: string; avatar_url?: string; permalink_url?: string };
  track?: SCRawListItem;
}
export interface SCWidgetJson {
  id?: number | string;
  kind?: string;
  title?: string;
  description?: string;
  duration?: number;
  artwork_url?: string;
  permalink_url?: string;
  created_at?: string;
  user?: { id?: number | string; username?: string; avatar_url?: string; permalink_url?: string };
  tracks?: SCWidgetJson[];
}

function cleanTitle(str?: string): string {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#x27;/g, "'")
    .trim();
}

export class SoundCloudService {
  /**
   * Check if a string is a SoundCloud URL (track or playlist)
   */
  static isSoundCloudUrl(url: string): boolean {
    if (!url || !isSafeExternalUrl(url)) return false;
    const trimmed = url.trim().toLowerCase();
    return trimmed.includes('soundcloud.com/') || trimmed.includes('on.soundcloud.com/');
  }

  /**
   * Resolve a SoundCloud URL (Playlist or Track link) into structured Track list & Playlist metadata
   */
  static async resolveSoundCloudLink(url: string): Promise<SoundCloudPlaylistData | null> {
    const cleanUrl = url.trim();
    if (!cleanUrl || !isSafeExternalUrl(cleanUrl)) return null;

    log.info('Resolving SoundCloud link', cleanUrl);

    // 1. If running in Tauri Desktop environment, try native soundcloud-rs backend
    if (isTauriEnvironment()) {
      try {
        const scTracks = await TauriBackendService.searchSoundCloudTracks(cleanUrl);
        if (scTracks && scTracks.length > 0) {
          // Derive playlist title from resolved tracks (album field set by Rust backend)
          const first = scTracks[0];
          const rawAlbum = first.album || '';
          const playlistTitle = (rawAlbum && rawAlbum !== 'SoundCloud')
            ? cleanTitle(rawAlbum)
            : 'SoundCloud Playlist';
          const cover = first.coverUrl || '';

          return {
            title: playlistTitle,
            description: `SoundCloud Playlist with ${scTracks.length} tracks`,
            artwork_url: cover,
            user: { username: first.a || 'SoundCloud Artist' },
            // The Rust resolver carries the playlist title in `album`; it is
            // not the tracks' album, so it must not stay on them.
            tracks: scTracks.map(t => ({
              ...t,
              album: undefined
            }))
          };
        }
      } catch (err) {
        log.warn('Tauri SoundCloud resolution warning', err);
      }
    }

    // 2. High-speed Web / Public Widget API resolution with batch track hydration
    try {
      const resolveUrl = `https://api-widget.soundcloud.com/resolve?url=${encodeURIComponent(cleanUrl)}&client_id=${SOUNDCLOUD_CLIENT_ID}`;
      
      let data: SCWidgetJson | null = null;

      try {
        const res = await fetch(resolveUrl);
        if (res.ok) data = await res.json();
      } catch (e) {
        log.warn('Widget resolve API failed', resolveUrl, e);
        try {
          const proxyRes = await fetch(`https://api.allorigins.win/raw?url=${encodeURIComponent(resolveUrl)}`);
          if (proxyRes.ok) data = await proxyRes.json();
        } catch (e2) {
          log.warn('Allorigins proxy failed', resolveUrl, e);
        }
      }

      if (!data) {
        log.warn('Resolve API returned nothing, falling back to oEmbed');
        // Fallback to oEmbed
        try {
          const oembedRes = await fetch(`https://soundcloud.com/oembed?url=${encodeURIComponent(cleanUrl)}&format=json`);
          if (oembedRes.ok) {
            const odata = await oembedRes.json();
            let rawTitle = cleanTitle(odata.title || 'SoundCloud Playlist');
            if (odata.author_name && rawTitle.endsWith(` by ${odata.author_name}`)) {
              rawTitle = rawTitle.slice(0, rawTitle.length - (` by ${odata.author_name}`).length).trim();
            }
            log.info('Resolved via oEmbed', rawTitle);
            return {
              title: rawTitle || 'SoundCloud Playlist',
              description: odata.description || 'Imported from SoundCloud',
              artwork_url: odata.thumbnail_url,
              user: { username: odata.author_name || 'SoundCloud' },
              tracks: [{
                id: undefined,
                t: odata.title || 'SoundCloud Track',
                a: odata.author_name || 'SoundCloud Artist',
                d: undefined,
                album: undefined,
                coverUrl: odata.thumbnail_url
              }]
            };
          }
        } catch (e3) {
          log.warn('oEmbed fallback failed', cleanUrl, e3);
        }
      }

      if (!data) return null;

      // Handle Playlist / Set
      if (data.kind === 'playlist' || Array.isArray(data.tracks)) {
        let rawTracks: SCWidgetJson[] = data.tracks || [];
        const playlistTitle = cleanTitle(data.title) || 'SoundCloud Playlist';

        // Check if tracks array contains unhydrated stubs (missing title)
        const stubIds: Array<string | number> = rawTracks
          .filter((t: SCWidgetJson) => t && t.id && !t.title)
          .map((t: SCWidgetJson) => t.id)
          .filter((id): id is string | number => id !== undefined);

        if (stubIds.length > 0) {
          // Batch fetch full metadata for all tracks in ONE single network request!
          try {
            const batchUrl = `https://api-widget.soundcloud.com/tracks?ids=${stubIds.slice(0, 100).join(',')}&client_id=${SOUNDCLOUD_CLIENT_ID}`;
            let hydratedData: SCWidgetJson[] = [];
            
            try {
              const bRes = await fetch(batchUrl);
              if (bRes.ok) hydratedData = await bRes.json();
            } catch (e) {
              log.warn('Batch hydration primary fetch failed', e);
              const proxyRes = await fetch(`https://api.allorigins.win/raw?url=${encodeURIComponent(batchUrl)}`);
              if (proxyRes.ok) hydratedData = await proxyRes.json();
            }

            if (Array.isArray(hydratedData) && hydratedData.length > 0) {
              const hydratedMap = new Map(hydratedData.map((t: SCWidgetJson) => [t.id, t]));
              rawTracks = rawTracks.map((t: SCWidgetJson) => {
                if (t.id && hydratedMap.has(t.id)) {
                  return hydratedMap.get(t.id) ?? t;
                }
                return t;
              });
            }
          } catch (e) {
            log.warn('Batch track hydration warning', e);
          }
        }

        const validTracks: Track[] = rawTracks
          .filter((t: SCWidgetJson) => t && (t.title || t.id))
          .map((t: SCRawListItem, idx: number) => {
            const sec = t.duration ? Math.round(t.duration / 1000) : undefined;
            const cover = (t.artwork_url || data.artwork_url || t.user?.avatar_url || '').replace('-large', '-t500x500');
            const rawTitle = t.title || '';
            const rawUploader = t.user?.username || t.artist || data.user?.username || 'SoundCloud Artist';
            const resolved = resolveSoundCloudMetadata(rawTitle, rawUploader);
            const dateAdded = t.created_at || data.created_at || new Date().toISOString();
            
            return {
              id: platformTrackId('sc', t.id),
              t: resolved.title || `SoundCloud Track #${idx + 1}`,
              a: resolved.artist,
              d: sec !== undefined ? formatDuration(sec) : undefined,
              album: undefined,
              durationSec: sec,
              coverUrl: cover,
              dateAdded,
              artistConfidence: resolved.confidence,
              canonicalArtist: resolved.confidence === 'high' ? resolved.artist : undefined,
              uploaderName: rawUploader,
              uploaderUrl: t.user?.permalink_url || data.user?.permalink_url,
            };
          });

        const playlistCover = (data.artwork_url || (validTracks[0] && validTracks[0].coverUrl) || '').replace('-large', '-t500x500');

        log.info('Resolved SoundCloud playlist', playlistTitle, `${validTracks.length} tracks`);
        return {
          title: playlistTitle,
          description: data.description || `SoundCloud Playlist with ${validTracks.length} tracks`,
          artwork_url: playlistCover,
          user: { username: data.user?.username || 'SoundCloud', avatar_url: data.user?.avatar_url },
          tracks: validTracks
        };
      }

      // Handle Single Track
      if (data.kind === 'track' || data.title) {
        const sec = data.duration ? Math.round(data.duration / 1000) : undefined;
        const rawTitle = data.title || 'SoundCloud Track';
        const rawUploader = data.user?.username || 'SoundCloud Artist';
        const resolved = resolveSoundCloudMetadata(rawTitle, rawUploader);

        const singleTrack: Track = {
          id: platformTrackId('sc', data.id),
          t: resolved.title,
          a: resolved.artist,
          d: sec !== undefined ? formatDuration(sec) : undefined,
          album: undefined,
          durationSec: sec,
          coverUrl: (data.artwork_url || data.user?.avatar_url || '').replace('-large', '-t500x500'),
          dateAdded: data.created_at || new Date().toISOString(),
          artistConfidence: resolved.confidence,
          canonicalArtist: resolved.confidence === 'high' ? resolved.artist : undefined,
          uploaderName: rawUploader,
          uploaderUrl: data.user?.permalink_url,
        };

        log.info('Resolved SoundCloud single track', singleTrack.t);
        return {
          title: data.title || 'SoundCloud Track',
          description: data.description,
          artwork_url: singleTrack.coverUrl,
          user: { username: data.user?.username || 'SoundCloud', avatar_url: data.user?.avatar_url },
          tracks: [singleTrack]
        };
      }
    } catch (err) {
      log.warn('SoundCloud link resolution error', err);
    }

    return null;
  }

  private static async fetchJson(url: string): Promise<any | null> {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) {
      log.warn('Direct fetch failed, trying proxy for', url, e);
    }
    try {
      const proxyRes = await fetch(`https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`);
      if (proxyRes.ok) return await proxyRes.json();
    } catch (e) {
      log.warn('Proxy fetch failed for', url, e);
    }
    return null;
  }

  /**
   * Browser fallback for getSoundCloudTrackDetails: fetches track JSON + the full
   * waveform file straight from SoundCloud. Returns the same shape as the Rust
   * backend response: { track, comments, waveform, related }.
   */
  static async getTrackDetailsWeb(identifier: string): Promise<any | null> {
    const rawId = String(identifier || '').replace(/^sc_/, '');
    if (!rawId) return null;

    const track = await SoundCloudService.fetchJson(
      `https://api-widget.soundcloud.com/tracks/${encodeURIComponent(rawId)}?client_id=${SOUNDCLOUD_CLIENT_ID}`
    );
    if (!track || track.kind === 'playlist') return null;

    const [waveformRes, commentsRes, relatedRes] = await Promise.allSettled([
      track.waveform_url
        ? SoundCloudService.fetchJson(`${track.waveform_url}?client_id=${SOUNDCLOUD_CLIENT_ID}`)
        : Promise.resolve(null),
      SoundCloudService.fetchJson(
        `https://api-widget.soundcloud.com/tracks/${encodeURIComponent(rawId)}/comments?client_id=${SOUNDCLOUD_CLIENT_ID}&limit=100`
      ),
      SoundCloudService.fetchJson(
        `https://api-widget.soundcloud.com/tracks/${encodeURIComponent(rawId)}/related?client_id=${SOUNDCLOUD_CLIENT_ID}&limit=20`
      ),
    ]);

    return {
      track,
      comments: commentsRes.status === 'fulfilled' ? commentsRes.value : null,
      waveform: waveformRes.status === 'fulfilled' ? waveformRes.value : null,
      related: relatedRes.status === 'fulfilled' ? relatedRes.value : null,
    };
  }

  /**
   * Helper to map raw SoundCloud track JSON objects to App Track objects
   */
  static parseRawTracks(rawList?: SCRawListItem[]): Track[] {
    if (!Array.isArray(rawList)) return [];

    return rawList
      .filter((item) => item && (item.title || item.t || item.track?.title))
      .map((item) => {
        const t = item.track || item;
        const trackId = platformTrackId('sc', t.id);
        const rawTitle = t.title || t.t || 'Untitled Track';
        const rawUploader = t.user?.username || t.a || 'SoundCloud Artist';
        const resolved = resolveSoundCloudMetadata(rawTitle, rawUploader);

        const durationMs = t.duration || (t.durationSec ? t.durationSec * 1000 : undefined);
        const sec = durationMs ? Math.round(durationMs / 1000) : undefined;
        const cover = (t.artwork_url || t.user?.avatar_url || t.coverUrl || '').replace('-large', '-t500x500');

        return {
          id: trackId,
          t: resolved.title || rawTitle,
          a: resolved.artist || rawUploader,
          d: sec !== undefined ? formatDuration(sec) : undefined,
          // SoundCloud has no albums; `t.genre` used to be stored here.
          album: undefined,
          durationSec: sec,
          coverUrl: cover,
          dateAdded: t.created_at || t.dateAdded,
          bpm: t.bpm,
          artistConfidence: resolved.confidence,
          canonicalArtist: resolved.confidence === 'high' ? resolved.artist : undefined,
          uploaderName: rawUploader,
          uploaderUrl: t.user?.permalink_url,
        };
      });
  }

  /**
   * Resolves the full SoundCloud user/uploader page (profile, uploads, popular, likes, reposts, playlists)
   */
  static async getFullUserPage(identifier: string): Promise<any | null> {
    const rawClean = String(identifier || '').trim();
    if (!rawClean) return null;

    // Normalize identifier: strip sc: or sc_user_ prefixes if present
    let cleanId = rawClean.replace(/^sc:/, '').replace(/^sc_user_/, '').trim();
    if (cleanId.startsWith('http://') || cleanId.startsWith('https://')) {
      try {
        const parsed = new URL(cleanId);
        const pathSegments = parsed.pathname.split('/').filter(Boolean);
        if (pathSegments.length > 0) {
          cleanId = pathSegments[0]; // SoundCloud username / permalink
        }
      } catch { }
    }

    if (isTauriEnvironment()) {
      try {
        const data = await TauriBackendService.getSoundCloudFullUserPage(cleanId);
        if (data && data.user) {
          const user = data.user;
          const userTracks = SoundCloudService.parseRawTracks(data.tracks?.collection || data.tracks);
          const topTracks = SoundCloudService.parseRawTracks(data.top_tracks?.collection || data.top_tracks);
          const likedTracks = SoundCloudService.parseRawTracks(data.likes?.collection || data.likes);
          const repostTracks = SoundCloudService.parseRawTracks(data.reposts?.collection || data.reposts);

          const rawPlaylists = data.playlists?.collection || (Array.isArray(data.playlists) ? data.playlists : []);
          const playlists = rawPlaylists.map((p: { id?: number | string; title?: string; track_count?: number; tracks?: unknown[]; artwork_url?: string }) => ({
            id: `sc_pl_${p.id}`,
            title: p.title || 'SoundCloud Playlist',
            subtitle: `${p.track_count || (p.tracks && p.tracks.length) || 0} tracks`,
            coverUrl: (p.artwork_url || user.avatar_url || '').replace('-large', '-t500x500'),
          }));

          const rawRelated = data.related_artists?.collection || (Array.isArray(data.related_artists) ? data.related_artists : []);
          const similarArtists = rawRelated.map((u: { id?: number | string; username?: string; avatar_url?: string; followers_count?: number }, idx: number) => ({
            id: `sc_user_${u.id || idx}`,
            name: u.username || 'Creator',
            image: (u.avatar_url || '').replace('-large', '-t500x500'),
            listeners: u.followers_count ? `${u.followers_count.toLocaleString()} followers` : 'SoundCloud Creator',
          }));

          const headerImg = (user.visuals?.visuals?.[0]?.visual_url || user.avatar_url || '').replace('-large', '-t500x500');
          const avatarImg = (user.avatar_url || '').replace('-large', '-t500x500');

          return {
            name: user.username || cleanId,
            fullName: user.full_name,
            location: [user.city, user.country_code].filter(Boolean).join(', '),
            bio: user.description || '',
            monthlyListeners: user.followers_count ? `${user.followers_count.toLocaleString()} followers` : 'SoundCloud Creator',
            playcount: user.track_count ? `${user.track_count} tracks uploaded` : '',
            verified: Boolean(user.verified),
            isSoundCloudUser: true,
            followersCount: user.followers_count,
            followingCount: user.followings_count,
            tracksCount: user.track_count || userTracks.length,
            likesCount: user.likes_count || likedTracks.length,
            repostsCount: user.reposts_count || repostTracks.length,
            headerImage: headerImg,
            avatarImage: avatarImg,
            tags: ['SoundCloud'],
            popularTracks: topTracks.length > 0 ? topTracks : userTracks,
            userTracks,
            likedTracks,
            repostTracks,
            discography: {
              all: [],
              popular: [],
              albums: [],
              singles: [],
            },
            artistPlaylists: playlists,
            similarArtists,
            appearsOn: [],
            discoveredOn: [],
          };
        }
      } catch (err) {
        log.warn('Tauri getSoundCloudFullUserPage error:', err);
      }
    }

    // Web / Browser mode resolution fallback via SoundCloud Widget API
    try {
      const resolveUrl = `https://api-widget.soundcloud.com/resolve?url=https://soundcloud.com/${encodeURIComponent(cleanId)}&client_id=${SOUNDCLOUD_CLIENT_ID}`;
      const userData = await SoundCloudService.fetchJson(resolveUrl);
      if (userData && (userData.kind === 'user' || userData.id)) {
        const userId = userData.id;
        const tracksUrl = `https://api-widget.soundcloud.com/users/${userId}/tracks?client_id=${SOUNDCLOUD_CLIENT_ID}&limit=50`;
        const rawTracks = await SoundCloudService.fetchJson(tracksUrl);
        const parsedTracks = SoundCloudService.parseRawTracks(Array.isArray(rawTracks) ? rawTracks : rawTracks?.collection || []);

        const headerImg = (userData.avatar_url || '').replace('-large', '-t500x500');
        const avatarImg = (userData.avatar_url || '').replace('-large', '-t500x500');

        return {
          name: userData.username || cleanId,
          fullName: userData.full_name,
          location: [userData.city, userData.country].filter(Boolean).join(', '),
          bio: userData.description || '',
          monthlyListeners: userData.followers_count ? `${userData.followers_count.toLocaleString()} followers` : 'SoundCloud Creator',
          playcount: userData.track_count ? `${userData.track_count} tracks uploaded` : '',
          verified: Boolean(userData.verified),
          isSoundCloudUser: true,
          followersCount: userData.followers_count,
          followingCount: userData.followings_count,
          tracksCount: userData.track_count || parsedTracks.length,
          likesCount: userData.likes_count || 0,
          repostsCount: 0,
          headerImage: headerImg,
          avatarImage: avatarImg,
          tags: ['SoundCloud'],
          popularTracks: parsedTracks,
          userTracks: parsedTracks,
          likedTracks: [],
          repostTracks: [],
          discography: {
            all: [],
            popular: [],
            albums: [],
            singles: [],
          },
          artistPlaylists: [],
          similarArtists: [],
          appearsOn: [],
          discoveredOn: [],
        };
      }
    } catch (webErr) {
      log.warn('Web getSoundCloudFullUserPage error:', webErr);
    }

    return null;
  }
}
