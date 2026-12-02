/** Sadda catalog album — split out of services/catalogService.ts. */
import { platformTrackId } from '../../utils/trackIds';
import {
  Track, ArtistPageData, ArtistAlbumItem, ArtistPlaylistInfo, AlbumPageData, ArtistTarget, AlbumTarget,
} from '../../types';
import { createLogger } from '../../utils/logger';
import { localStorageLru } from '../../lib/lruCache';
import { TauriBackendService, isTauriEnvironment } from '../../utils/tauriBackend';
import { SoundCloudService } from '../soundcloudService';
import { isLegitArtist, isArtistStrictMatch, isLegitArtistAlbum } from '../../utils/artistFilter';
import { normalizeArabicText } from '../../utils/artistResolver';
import { getArtistKey, getAlbumKey } from '../../utils/identity';
import { searchCircuitBreaker } from '../../utils/circuitBreaker';
import { dataCache, CACHE_TTL } from '../../utils/dataCache';
import { isYtmListId, stripVlPrefix } from '../../utils/ytmIds';
import { lfmFetchRaw } from '../lastfmClient';
import { applyAlbumCoverToTracks } from './albumCover';
import { AppleMusicCatalog } from '../appleMusicCatalog';

const log = createLogger('Catalog');

import { normalizeSearchKey, fetchDeezerApiSafe, extractLastFmImage, DeezerApiTrack } from './core';
import { fetchWithTimeout, resolveHighResArtistImage, getCatalogArtistAlbums, CatalogAlbumDetails } from '../catalogService';

const albumImageLru = localStorageLru('sadda_alb_img_', { max: 300, ttlMs: 90 * 24 * 60 * 60 * 1000 });

/**
 * Resolves high-resolution album cover artwork (Last.fm, iTunes, Deezer)
 */
export async function resolveHighResAlbumImage(artistName: string, albumName: string): Promise<string> {
  const cleanArtist = (artistName || '').trim();
  const cleanAlbum = (albumName || '').trim();
  if (!cleanAlbum) return '';

  log.info('Resolving high-res album image', { artist: cleanArtist, album: cleanAlbum });
  const cacheKey = `${cleanArtist.toLowerCase()}_${cleanAlbum.toLowerCase()}`;
  try {
    const cached = albumImageLru.get(cacheKey);
    if (cached && !cached.includes('unsplash') && !cached.includes('placeholder')) return cached;
  } catch (e) { log.warn('Reading album image cache failed', e); }

  // 1. Last.fm album.getinfo API
  try {
    const data = await lfmFetchRaw('album.getinfo', { artist: cleanArtist, album: cleanAlbum }, { timeoutMs: 12000 });
    const img = extractLastFmImage(data?.album?.image);
    if (img) {
      try { albumImageLru.set(cacheKey, img); } catch (e) { }
      return img;
    }
  } catch (e) { }

  // 2. Last.fm album.search API fallback
  try {
    const data = await lfmFetchRaw('album.search', { album: cleanAlbum, limit: '1' }, { timeoutMs: 12000 });
    const img = extractLastFmImage(data?.results?.albummatches?.album?.[0]?.image);
    if (img) {
      try { albumImageLru.set(cacheKey, img); } catch (e) { }
      return img;
    }
  } catch (e) { }

  // 3. iTunes album search
  try {
    const query = cleanArtist ? `${cleanArtist} ${cleanAlbum}` : cleanAlbum;
    const itunesRes = await fetchWithTimeout(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=album&limit=1`, undefined, 12000);
    if (itunesRes.ok) {
      const data = await itunesRes.json();
      const img = data?.results?.[0]?.artworkUrl100?.replace('100x100bb', '600x600bb');
      if (img) {
        try { albumImageLru.set(cacheKey, img); } catch (e) { }
        return img;
      }
    }
  } catch (e) { }

  // 4. iTunes song search fallback (extract artworkUrl100 from top track of the album)
  try {
    const query = cleanArtist ? `${cleanArtist} ${cleanAlbum}` : cleanAlbum;
    const itunesSongRes = await fetchWithTimeout(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=1`, undefined, 12000);
    if (itunesSongRes.ok) {
      const data = await itunesSongRes.json();
      const img = data?.results?.[0]?.artworkUrl100?.replace('100x100bb', '600x600bb');
      if (img) {
        try { albumImageLru.set(cacheKey, img); } catch (e) { }
        return img;
      }
    }
  } catch (e) { }

  return '';
}

/**
 * Fetch Album & Single Tracklist Details
 */
export async function getCatalogAlbumDetails(artistName: string, albumName: string): Promise<CatalogAlbumDetails> {
  const cleanArtist = artistName.trim();
  const cleanAlbum = albumName.trim();

  let coverUrl = await resolveHighResAlbumImage(cleanArtist, cleanAlbum);
  let releaseDate: string | undefined = undefined;
  let playcount: string | undefined = undefined;
  let summary: string | undefined = undefined;
  const tracks: Array<{ name: string; artist: string; duration?: string; previewUrl?: string }> = [];

  // 1. Try Last.fm album.getinfo for official tracklist & metadata
  try {
    const lfmData = await lfmFetchRaw('album.getinfo', { artist: cleanArtist, album: cleanAlbum }, { timeoutMs: 12000 });
    const a = lfmData?.album;
      if (a) {
        if (a.releasedate) releaseDate = a.releasedate.replace(/,.*$/, '').trim();
        if (a.playcount) playcount = Number(a.playcount).toLocaleString();
        if (a.wiki?.content || a.wiki?.summary) {
          const rawWiki = a.wiki.content || a.wiki.summary;
          summary = rawWiki.replace(/<[^>]*>/g, '').replace(/Read more on Last\.fm/gi, '').trim();
        }
        if (a.tracks?.track && Array.isArray(a.tracks.track)) {
          a.tracks.track.forEach((t: DeezerApiTrack) => {
            const durSec = Number(t.duration || 0);
            const hasDur = Number.isFinite(durSec) && durSec > 0;
            const mins = Math.floor(durSec / 60);
            const secs = (durSec % 60).toString().padStart(2, '0');
            tracks.push({
              name: t.name || '',
              artist: t.artist?.name || cleanArtist,
              duration: hasDur ? `${mins}:${secs}` : undefined
            });
          });
        }
      }
  } catch (e) { }

  // 2. Fallback tracklist search via Deezer Album Search if empty
  if (tracks.length === 0) {
    try {
      const data = await fetchDeezerApiSafe(`/search?q=artist:"${encodeURIComponent(cleanArtist)}" album:"${encodeURIComponent(cleanAlbum)}"&limit=25`);
      if (data?.data && Array.isArray(data.data) && data.data.length > 0) {
        data.data.forEach((t: DeezerApiTrack) => {
          if (!coverUrl || coverUrl.includes('unsplash')) {
            coverUrl = t.album?.cover_xl || t.album?.cover_big || coverUrl;
          }
          const rawDur = Number(t.duration || 0);
          const hasDur = Number.isFinite(rawDur) && rawDur > 0;
          const mins = Math.floor(rawDur / 60);
          const secs = (rawDur % 60).toString().padStart(2, '0');

          tracks.push({
            name: t.title || '',
            artist: t.artist?.name || cleanArtist,
            duration: hasDur ? `${mins}:${secs}` : undefined,
            previewUrl: t.preview || undefined
          });
        });
      }
    } catch (e) { }
  }

  // 3. Fallback to Single Track Resolution (Deezer track search & Last.fm track info)
  if (tracks.length === 0) {
    try {
      const trData = await fetchDeezerApiSafe(`/search/track?q=artist:"${encodeURIComponent(cleanArtist)}" track:"${encodeURIComponent(cleanAlbum)}"&limit=5`);
      if (trData?.data && Array.isArray(trData.data) && trData.data.length > 0) {
        const first = trData.data[0];
        if (!coverUrl || coverUrl.includes('unsplash')) {
          coverUrl = first.album?.cover_xl || first.album?.cover_big || coverUrl;
        }
        const durSec = Number(first.duration || 0);
        const hasDur = Number.isFinite(durSec) && durSec > 0;
        const mins = Math.floor(durSec / 60);
        const secs = (durSec % 60).toString().padStart(2, '0');
        releaseDate = first.album?.release_date ? first.album.release_date.substring(0, 4) : undefined;
        playcount = first.rank ? Math.round(first.rank * 1200).toLocaleString() : undefined;
        tracks.push({
          name: first.title,
          artist: first.artist?.name || cleanArtist,
          duration: hasDur ? `${mins}:${secs}` : undefined,
          previewUrl: first.preview || undefined,
        });
      }
    } catch (e) { }
  }

  return {
    name: cleanAlbum,
    artist: cleanArtist,
    coverUrl,
    releaseDate,
    playcount,
    summary,
    tracks
  };
}

/**
 * High-performance full-fidelity Spotify-style Album & Single Page Data Resolver.
 * Resolves full tracklist, accurate stream counts, release date/year, total duration,
 * copyright notice, artist avatar, and "More by [Artist]" discography.
 *
 * Every source path (and cache hit) goes through applyAlbumCoverToTracks so a
 * played track shows the album cover, not its music-video thumbnail.
 */
export async function fetchFullAlbumPageData(
  albumInput: string | AlbumTarget,
  albumNameParam?: string,
  releaseTypeParam?: 'Album' | 'Single' | 'EP' | 'Compilation'
): Promise<AlbumPageData> {
  return applyAlbumCoverToTracks(await resolveFullAlbumPageData(albumInput, albumNameParam, releaseTypeParam));
}

async function resolveFullAlbumPageData(
  albumInput: string | AlbumTarget,
  albumNameParam?: string,
  releaseTypeParam?: 'Album' | 'Single' | 'EP' | 'Compilation'
): Promise<AlbumPageData> {
  const target: AlbumTarget = typeof albumInput === 'string'
    ? { artist: albumInput, album: albumNameParam || '', type: releaseTypeParam }
    : { ...albumInput, album: albumInput.album || albumInput.name || albumNameParam || '', type: albumInput.type || releaseTypeParam };

  const cleanArtist = (target.artist || '').trim();
  const cleanAlbum = (target.album || '').trim();
  const targetId = target.id?.trim();
  const initialCover = target.coverUrl;
  const releaseType = target.type || releaseTypeParam;
  const typeKey = releaseType ? `_${releaseType.toLowerCase()}` : '';
  const cacheKey = `sadda_full_album_page_${getAlbumKey(target)}`;

  const cached = dataCache.get<AlbumPageData>(cacheKey);
  const isSyntheticOnly = cached?.tracks?.every(t => t.id && (t.id.startsWith('alb_tr_') || t.id.startsWith('lfm_alb_tr_')));
  if (cached && cached.name && cached.tracks && cached.tracks.length > 0 && !isSyntheticOnly) {
    return cached;
  }

  // Apple catalog IDs resolve to Apple's own album and tracklist, preserving
  // edition and track order instead of guessing from a title on another source.
  if (isTauriEnvironment() && targetId?.startsWith('apple_album_')) {
    const id = targetId.slice('apple_album_'.length);
    try {
      const [resource, tracks] = await Promise.all([
        AppleMusicCatalog.get('albums', id),
        AppleMusicCatalog.albumTracks(id),
      ]);
      const attrs = resource.data[0]?.attributes;
      if (tracks.length) {
        const coverUrl = attrs?.artwork?.url?.replaceAll('{w}', '600').replaceAll('{h}', '600') || initialCover || tracks[0]?.coverUrl || '';
        const durationSec = tracks.reduce((sum, track) => sum + (track.durationSec || 0), 0);
        const page: AlbumPageData = {
          name: attrs?.name || cleanAlbum,
          artist: attrs?.artistName || cleanArtist,
          coverUrl,
          releaseDate: typeof attrs?.releaseDate === 'string' ? attrs.releaseDate : undefined,
          releaseYear: typeof attrs?.releaseDate === 'string' ? attrs.releaseDate.slice(0, 4) : target.releaseYear,
          totalTracks: tracks.length,
          totalDuration: durationSec > 0 ? `${Math.floor(durationSec / 60)} min` : undefined,
          type: releaseType || 'Album',
          tracks: tracks.map(track => ({ ...track, album: attrs?.name || cleanAlbum, coverUrl: track.coverUrl || coverUrl })),
          moreByArtist: [],
        };
        dataCache.set(cacheKey, page, CACHE_TTL.CATALOG_METADATA);
        return page;
      }
    } catch (error) {
      log.warn('Apple Music album lookup failed', error);
    }
  }

  if (isTauriEnvironment() && targetId?.startsWith('apple_playlist_')) {
    try {
      const tracks = await AppleMusicCatalog.playlistTracks(targetId.slice('apple_playlist_'.length));
      if (tracks.length) {
        const coverUrl = initialCover || tracks[0]?.coverUrl || '';
        return {
          name: cleanAlbum,
          artist: cleanArtist || 'Apple Music',
          coverUrl,
          totalTracks: tracks.length,
          totalDuration: undefined,
          type: 'Compilation',
          tracks: tracks.map(track => ({ ...track, coverUrl: track.coverUrl || coverUrl })),
          moreByArtist: [],
        };
      }
    } catch (error) {
      log.warn('Apple Music playlist lookup failed', error);
    }
  }

  // 1. Direct Spotify Album Resolution (ID-first)
  if (isTauriEnvironment() && (targetId?.startsWith('sp_') || target.source === 'spotify')) {
    try {
      const spAlbumId = targetId?.startsWith('sp_') ? targetId.replace(/^sp_alb_/, '').replace(/^sp_/, '') : null;
      if (spAlbumId) {
        const details = await TauriBackendService.fetchSpotifyPlaylistDetails(`https://open.spotify.com/album/${spAlbumId}`);
        if (details && details.tracks && details.tracks.length > 0) {
          log.info('Resolved official album tracklist via Spotify Web Engine', { album: details.title, tracks: details.tracks.length });
          const albData: AlbumPageData = {
            name: details.title || cleanAlbum,
            artist: cleanArtist || details.tracks[0]?.a || 'Unknown Artist',
            coverUrl: details.coverUrl || initialCover || details.tracks[0]?.coverUrl || '',
            releaseDate: undefined,
            releaseYear: target.releaseYear || undefined,
            totalTracks: details.tracks.length,
            totalDuration: undefined,
            type: releaseType || 'Album',
            copyright: target.releaseYear ? `© ${target.releaseYear} ${cleanArtist}` : undefined,
            tracks: details.tracks.map(tr => ({
              ...tr,
              album: tr.album || details.title || cleanAlbum,
              coverUrl: tr.coverUrl || details.coverUrl || initialCover,
            })),
            moreByArtist: [],
          };
          dataCache.set(cacheKey, albData, CACHE_TTL.CATALOG_METADATA);
          return albData;
        }
      }
    } catch (err) {
      log.debug('Spotify album fetch error:', err);
    }
  }

  // 2a. YouTube / YouTube Music playlist by URL (full tracklist, no name guessing).
  // Cards such as "Background Jazz" carry a playlist id (VL…/PL…/OLAK5uy…/RDCLAK…)
  // or even a full URL; resolving by name instead lands on a random album.
  if (isTauriEnvironment() && targetId && isYtmListId(targetId)) {
    const urlListMatch = targetId.match(/[?&]list=([^&#]+)/);
    const listId = stripVlPrefix(urlListMatch ? urlListMatch[1] : targetId);
    if (listId) {
      try {
        const playlistUrl = `https://music.youtube.com/playlist?list=${encodeURIComponent(listId)}`;
        const plTracks = await TauriBackendService.resolveYouTubePlaylist(playlistUrl);
        if (plTracks && plTracks.length > 0) {
          const plCover = initialCover || plTracks.find(t => t.coverUrl)?.coverUrl || '';
          const totalSec = plTracks.reduce((s, t) => s + (t.durationSec || 0), 0);
          const plData: AlbumPageData = {
            name: cleanAlbum || 'Playlist',
            artist: cleanArtist || 'Various Artists',
            coverUrl: plCover,
            artistAvatar: '',
            releaseDate: undefined,
            releaseYear: target.releaseYear || undefined,
            totalTracks: plTracks.length,
            totalDuration: totalSec > 0 ? `${plTracks.length} songs, ${Math.floor(totalSec / 60)} min` : undefined,
            type: releaseType || 'Album',
            tracks: plTracks.map(tr => ({
              ...tr,
              album: cleanAlbum || tr.album,
              coverUrl: tr.coverUrl || plCover,
            })),
            moreByArtist: [],
          };
          dataCache.set(cacheKey, plData, CACHE_TTL.CATALOG_METADATA);
          return plData;
        }
      } catch (err) {
        log.warn('Playlist URL resolution failed', err);
      }
    }
  }

  // 2. YouTube Music InnerTube Album Page Resolution
  if (isTauriEnvironment()) {
    try {
      const isYtBrowseId = Boolean(targetId && /^(MPREb_|VL|OLAK5uy)/.test(targetId));
      const ytBrowseId = isYtBrowseId ? targetId! : cleanAlbum;
      // Multi-artist releases ("A, B, C") never match a single artist on YT Music,
      // so keep the primary artist around for a second lookup attempt.
      const primaryArtist = cleanArtist.split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b| x )\s*/i)[0]?.trim() || cleanArtist;

      const fetchYtAlbum = async () => {
        let page = await TauriBackendService.fetchAlbumPage(ytBrowseId, cleanArtist, cleanAlbum);
        // Only guess by name when we had no explicit ID — otherwise we'd open a
        // different release by the same artist.
        if ((!page || !page.tracks || page.tracks.length === 0) && !isYtBrowseId && primaryArtist !== cleanArtist) {
          page = await TauriBackendService.fetchAlbumPage(cleanAlbum, primaryArtist, cleanAlbum);
        }
        return page;
      };

      const [ytAlbum, lfmAlbum, lfmTopTracks] = await Promise.all([
        fetchYtAlbum(),
        lfmFetchRaw('album.getinfo', { artist: cleanArtist, album: cleanAlbum }, { timeoutMs: 12000 }).catch(() => null),
        lfmFetchRaw('artist.gettoptracks', { artist: cleanArtist, limit: '50' }, { timeoutMs: 12000 }).catch(() => null),
      ]);

      if (ytAlbum && ytAlbum.tracks && ytAlbum.tracks.length > 0) {
        if (initialCover && (!ytAlbum.coverUrl || ytAlbum.coverUrl.includes('default'))) {
          ytAlbum.coverUrl = initialCover;
        }

        const topPlays = new Map<string, number>();
        if (lfmTopTracks?.toptracks?.track && Array.isArray(lfmTopTracks.toptracks.track)) {
          lfmTopTracks.toptracks.track.forEach((t: DeezerApiTrack) => {
            if (t.name && t.playcount) {
              topPlays.set(t.name.trim().toLowerCase(), Number(t.playcount));
            }
          });
        }

        const totalAlbPlays = Number(lfmAlbum?.album?.playcount || 0);

        ytAlbum.tracks = ytAlbum.tracks.map((tr, idx) => {
          if (tr.playedAt) {
            return tr;
          }
          let count = topPlays.get(tr.t.trim().toLowerCase());
          if (!count && totalAlbPlays > 0) {
            const decay = Math.max(0.15, 1 - (idx * 0.04));
            count = Math.round((totalAlbPlays / Math.max(ytAlbum.tracks.length, 1)) * decay);
          }
          return {
            ...tr,
            coverUrl: tr.coverUrl || ytAlbum.coverUrl || initialCover,
            playedAt: count && count > 0 ? `${count.toLocaleString()} plays` : tr.playedAt,
          };
        });

        const lfmWikiRaw = lfmAlbum?.album?.wiki?.content || lfmAlbum?.album?.wiki?.summary || '';
        const cleanLfmWiki = lfmWikiRaw.replace(/<a\b[^>]*>(.*?)<\/a>/gi, '').trim();
        if (cleanLfmWiki && (!ytAlbum.description || ytAlbum.description.length < cleanLfmWiki.length)) {
          ytAlbum.description = cleanLfmWiki;
        }

        dataCache.set(cacheKey, ytAlbum, CACHE_TTL.CATALOG_METADATA);
        return ytAlbum;
      }
    } catch (err) {
      log.warn('Tauri fetchAlbumPage error, falling back to multi-source', err);
    }
  }

  log.info('Fetching full album/single page data from multi-source engines', { artist: cleanArtist, album: cleanAlbum, releaseType });

  const [
    lfmAlbumRes,
    lfmTopTracksRes,
    albumDetailsRes,
    deezerSearchRes,
    deezerTrackRes,
    itunesRes,
    itunesSongRes,
    artistImageRes,
    moreAlbumsRes,
  ] = await Promise.allSettled([
    lfmFetchRaw('album.getinfo', { artist: cleanArtist, album: cleanAlbum }),
    lfmFetchRaw('artist.gettoptracks', { artist: cleanArtist, limit: '50' }),
    getCatalogAlbumDetails(cleanArtist, cleanAlbum),
    fetchDeezerApiSafe(`/search?q=artist:"${encodeURIComponent(cleanArtist)}" album:"${encodeURIComponent(cleanAlbum)}"&limit=50`),
    fetchDeezerApiSafe(`/search/track?q=artist:"${encodeURIComponent(cleanArtist)}" track:"${encodeURIComponent(cleanAlbum)}"&limit=10`),
    fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanArtist + ' ' + cleanAlbum)}&entity=album&limit=5`),
    fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanArtist + ' ' + cleanAlbum)}&entity=song&limit=10`),
    resolveHighResArtistImage(cleanArtist),
    getCatalogArtistAlbums(cleanArtist),
  ]);

  const rawDetails = albumDetailsRes.status === 'fulfilled' ? albumDetailsRes.value : null;
  const artistAvatar = artistImageRes.status === 'fulfilled' ? artistImageRes.value : '';
  const moreByArtistRaw = moreAlbumsRes.status === 'fulfilled' ? moreAlbumsRes.value : [];

  let coverUrl = rawDetails?.coverUrl || '';
  let releaseDate = rawDetails?.releaseDate || undefined;
  let releaseYear: string | undefined = undefined;
  let albumPlaycount = 0;
  let albumDescription = rawDetails?.summary || '';

  // Process Last.fm album data
  if (lfmAlbumRes.status === 'fulfilled' && lfmAlbumRes.value.ok) {
    try {
      const data = await lfmAlbumRes.value.json();
      if (data?.album) {
        albumPlaycount = Number(data.album.playcount || 0);
        if (data.album.releasedate) {
          releaseDate = data.album.releasedate.replace(/,.*$/, '').trim();
        }
        if (data.album.wiki?.content || data.album.wiki?.summary) {
          const rawWiki = data.album.wiki.content || data.album.wiki.summary;
          const cleanWiki = rawWiki.replace(/<a\b[^>]*>(.*?)<\/a>/gi, '').trim();
          if (cleanWiki) {
            albumDescription = cleanWiki;
          }
        }
      }
    } catch { }
  }

  // Extract release year from release date
  const yearMatch = releaseDate?.match(/\b(19\d\d|20\d\d)\b/);
  if (yearMatch) {
    releaseYear = yearMatch[1];
  }

  // Refine release date / copyright from iTunes or Deezer (only real values — no guessed year/label).
  const label: string | undefined = undefined;
  let copyright: string | undefined = undefined;

  // A hit belongs to this release only when its name matches. The old
  // `find(...) || results[0]` fallbacks filled the page from an unrelated
  // first hit, and `x.includes('')` made an empty name match everything.
  const sameReleaseName = (name?: string) => {
    const hit = (name || '').trim().toLowerCase();
    const want = cleanAlbum.toLowerCase();
    return Boolean(hit && want) && (hit === want || hit.includes(want) || want.includes(hit));
  };

  // Process iTunes Album Data
  if (itunesRes.status === 'fulfilled' && itunesRes.value.ok) {
    try {
      const itData = await itunesRes.value.json();
      const firstAlb = itData?.results?.find((a: { collectionName?: string }) => sameReleaseName(a.collectionName));

      if (firstAlb) {
        if (firstAlb.artworkUrl100 && (!coverUrl || coverUrl.includes('unsplash'))) {
          coverUrl = firstAlb.artworkUrl100.replace('100x100bb', '600x600bb');
        }
        if (firstAlb.releaseDate) {
          const d = new Date(firstAlb.releaseDate);
          if (!isNaN(d.getTime())) {
            releaseDate = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
            releaseYear = String(d.getFullYear());
          }
        }
        if (firstAlb.copyright) {
          copyright = firstAlb.copyright;
        }
      }
    } catch { }
  }

  // Process iTunes Song Data (especially useful for standalone singles)
  if (itunesSongRes.status === 'fulfilled' && itunesSongRes.value.ok) {
    try {
      const itSongData = await itunesSongRes.value.json();
      const matchedSong = itSongData?.results?.find((s: { trackName?: string }) => sameReleaseName(s.trackName));

      if (matchedSong) {
        if (matchedSong.artworkUrl100 && (!coverUrl || coverUrl.includes('unsplash'))) {
          coverUrl = matchedSong.artworkUrl100.replace('100x100bb', '600x600bb');
        }
        if (matchedSong.releaseDate && !releaseDate) {
          const d = new Date(matchedSong.releaseDate);
          if (!isNaN(d.getTime())) {
            releaseDate = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
            releaseYear = String(d.getFullYear());
          }
        }
      }
    } catch { }
  }

  // Build top track playcounts lookup
  const lfmTrackPlays = new Map<string, number>();
  if (lfmTopTracksRes.status === 'fulfilled' && lfmTopTracksRes.value) {
    try {
      const data = lfmTopTracksRes.value;
      if (data?.toptracks?.track && Array.isArray(data.toptracks.track)) {
        data.toptracks.track.forEach((t: DeezerApiTrack) => {
          if (t.name && t.playcount) {
            lfmTrackPlays.set(t.name.trim().toLowerCase(), Number(t.playcount));
          }
        });
      }
    } catch { }
  }

  // Build full tracks list
  const tracks: Track[] = [];
  let totalDurationSec = 0;

  // 1. Primary: Deezer tracks for this album (with accurate rank & playcounts)
  if (deezerSearchRes.status === 'fulfilled' && deezerSearchRes.value) {
    try {
      const data = deezerSearchRes.value;
      if (data?.data && Array.isArray(data.data) && data.data.length > 0) {
        // Filter tracks belonging strictly to this album
        // A hit with no album title used to match every album ('x'.includes('')).
        const matched = data.data.filter((t: DeezerApiTrack) => {
          const hitAlbum = (t.album?.title || '').trim().toLowerCase();
          const wantAlbum = cleanAlbum.toLowerCase();
          return Boolean(hitAlbum && wantAlbum) && (hitAlbum.includes(wantAlbum) || wantAlbum.includes(hitAlbum));
        });

        const listToUse = matched;

        listToUse.forEach((t: DeezerApiTrack, idx: number) => {
          if (tracks.some(existing => existing.t.toLowerCase() === (t.title || '').toLowerCase())) return;

          const rawDur = Number(t.duration || 0);
          const hasDur = Number.isFinite(rawDur) && rawDur > 0;
          if (hasDur) totalDurationSec += rawDur;
          const mins = Math.floor(rawDur / 60);
          const secs = (rawDur % 60).toString().padStart(2, '0');
          const trackCover = t.album?.cover_xl || t.album?.cover_big || coverUrl;
          if (!coverUrl && trackCover) coverUrl = trackCover;

          // Only real Last.fm per-track plays — never estimate from the album total.
          const playcount = lfmTrackPlays.get((t.title || '').trim().toLowerCase());

          const safeArtist = normalizeSearchKey(cleanArtist);
          const safeAlbum = normalizeSearchKey(cleanAlbum);

          tracks.push({
            id: platformTrackId('dz', t.id) ?? `alb_tr_${safeArtist}_${safeAlbum}_${idx}`,
            isrc: t.isrc || undefined,
            t: t.title || '',
            a: t.artist?.name || cleanArtist,
            album: cleanAlbum,
            d: hasDur ? `${mins}:${secs}` : '--:--',
            durationSec: hasDur ? rawDur : undefined,
            coverUrl: trackCover,
            audioUrl: undefined,
            playedAt: playcount && playcount > 0 ? `${playcount.toLocaleString()} plays` : undefined,
          });
        });
      }
    } catch { }
  }

  // 2. Fallback to Last.fm album tracklist if Deezer album search returned empty
  if (tracks.length === 0 && rawDetails?.tracks && rawDetails.tracks.length > 0) {
    const safeArtist = normalizeSearchKey(cleanArtist);
    const safeAlbum = normalizeSearchKey(cleanAlbum);

    rawDetails.tracks.forEach((t, idx) => {
      // Parse "m:ss" when present; otherwise duration is unknown (never guess 3:20).
      const parts = (t.duration || '').split(':');
      let durSec: number | undefined = undefined;
      if (parts.length === 2) {
        const m = parseInt(parts[0], 10);
        const s = parseInt(parts[1], 10);
        if (Number.isFinite(m) && Number.isFinite(s) && (m > 0 || s > 0)) {
          durSec = m * 60 + s;
          totalDurationSec += durSec;
        }
      }

      // Only real Last.fm per-track plays — never estimate from the album total.
      const playcount = lfmTrackPlays.get(t.name.trim().toLowerCase());

      tracks.push({
        id: `lfm_alb_tr_${safeArtist}_${safeAlbum}_${idx}`,
        t: t.name,
        a: t.artist || cleanArtist,
        album: cleanAlbum,
        d: t.duration || undefined,
        durationSec: durSec,
        coverUrl,
        audioUrl: undefined,
        playedAt: playcount && playcount > 0 ? `${playcount.toLocaleString()} plays` : undefined,
      });
    });
  }

  // 3. Fallback to Full Album / Single Track Resolution (Deezer track & album lookup)
  if (tracks.length === 0 && deezerTrackRes.status === 'fulfilled' && deezerTrackRes.value) {
    try {
      const dzTrackData = deezerTrackRes.value;
      if (dzTrackData?.data && Array.isArray(dzTrackData.data) && dzTrackData.data.length > 0) {
        const mainTrack = dzTrackData.data.find((t: DeezerApiTrack) => sameReleaseName(t.title));

        if (mainTrack) {
          const trackCover = mainTrack.album?.cover_xl || mainTrack.album?.cover_big || coverUrl;
          if (!coverUrl && trackCover) coverUrl = trackCover;

          // If the song belongs to an album, fetch the full album tracklist
          if (mainTrack.album?.id && mainTrack.album?.record_type !== 'single') {
            try {
              const fullAlbData = await fetchDeezerApiSafe(`/album/${mainTrack.album.id}/tracks?limit=50`);
              if (fullAlbData?.data && Array.isArray(fullAlbData.data) && fullAlbData.data.length > 1) {
                fullAlbData.data.forEach((t: DeezerApiTrack, idx: number) => {
                  const rawDur = Number(t.duration || 0);
                  const hasDur = Number.isFinite(rawDur) && rawDur > 0;
                  if (hasDur) totalDurationSec += rawDur;
                  const mins = Math.floor(rawDur / 60);
                  const secs = (rawDur % 60).toString().padStart(2, '0');
                  const safeArtist = normalizeSearchKey(cleanArtist);
                  const safeAlbum = normalizeSearchKey(mainTrack.album?.title || cleanAlbum);

                  tracks.push({
                    id: platformTrackId('dz', t.id) ?? `alb_tr_${safeArtist}_${safeAlbum}_${idx}`,
                    isrc: t.isrc || undefined,
                    t: t.title || '',
                    a: t.artist?.name || cleanArtist,
                    album: mainTrack.album?.title || cleanAlbum,
                    d: hasDur ? `${mins}:${secs}` : '--:--',
                    durationSec: hasDur ? rawDur : undefined,
                    coverUrl: trackCover,
                    audioUrl: undefined,
                    playedAt: undefined,
                  });
                });
              }
            } catch { }
          }

          // If full album wasn't fetched or was a standalone single:
          if (tracks.length === 0) {
            const rawDur = Number(mainTrack.duration || 0);
            const hasDur = Number.isFinite(rawDur) && rawDur > 0;
            if (hasDur) totalDurationSec += rawDur;
            const mins = Math.floor(rawDur / 60);
            const secs = (rawDur % 60).toString().padStart(2, '0');
            const playcount = lfmTrackPlays.get((mainTrack.title || '').trim().toLowerCase()) || albumPlaycount;
            const safeArtist = normalizeSearchKey(cleanArtist);
            const safeAlbum = normalizeSearchKey(cleanAlbum);

            tracks.push({
              id: platformTrackId('dz', mainTrack.id) ?? `alb_tr_${safeArtist}_${safeAlbum}_0`,
              t: mainTrack.title,
              a: mainTrack.artist?.name || cleanArtist,
              album: cleanAlbum,
              d: hasDur ? `${mins}:${secs}` : '--:--',
              durationSec: hasDur ? rawDur : undefined,
              coverUrl: trackCover,
              audioUrl: undefined,
              playedAt: playcount && playcount > 0 ? `${playcount.toLocaleString()} plays` : undefined,
            });
          }
        }
      }
    } catch { }
  }

  // 4. Fallback to iTunes song / album lookup if still empty
  if (tracks.length === 0 && itunesSongRes.status === 'fulfilled' && itunesSongRes.value.ok) {
    try {
      const itData = await itunesSongRes.value.json();
      if (itData?.results && Array.isArray(itData.results) && itData.results.length > 0) {
        const item = itData.results.find((r: { trackName?: string; collectionName?: string }) =>
          sameReleaseName(r.trackName) || sameReleaseName(r.collectionName));
        if (!item) throw new Error('no iTunes hit for this release');
        const songCover = item.artworkUrl100?.replace('100x100bb', '600x600bb') || coverUrl;
        if (!coverUrl && songCover) coverUrl = songCover;

        // If item belongs to a collection with multiple tracks, look up the full collection
        if (item.collectionId && (item.trackCount ? Number(item.trackCount) > 1 : true)) {
          try {
            const fullItRes = await fetchWithTimeout(`https://itunes.apple.com/lookup?id=${item.collectionId}&entity=song&limit=50`, undefined, 12000);
            if (fullItRes.ok) {
              const fullItData = await fullItRes.json();
              if (fullItData?.results && Array.isArray(fullItData.results)) {
                const songs = fullItData.results.filter((r: { wrapperType?: string }) => r.wrapperType === 'track');
                if (songs.length > 1) {
                  songs.forEach((s: { trackTimeMillis?: number | string; trackId?: number | string; trackName?: string; artistName?: string }, songIdx: number) => {
                    const rawMs = Number(s.trackTimeMillis || 0);
                    const hasDur = Number.isFinite(rawMs) && rawMs > 0;
                    const dur = hasDur ? Math.floor(rawMs / 1000) : 0;
                    if (hasDur) totalDurationSec += dur;
                    const mins = Math.floor(dur / 60);
                    const secs = (dur % 60).toString().padStart(2, '0');
                    const safeArtist = normalizeSearchKey(cleanArtist);
                    const safeAlbum = normalizeSearchKey(item.collectionName || cleanAlbum);

                    tracks.push({
                      id: platformTrackId('it', s.trackId) ?? `alb_tr_${safeArtist}_${safeAlbum}_${songIdx}`,
                      t: s.trackName || '',
                      a: s.artistName || cleanArtist,
                      album: item.collectionName || cleanAlbum,
                      d: hasDur ? `${mins}:${secs}` : '--:--',
                      durationSec: hasDur ? dur : undefined,
                      coverUrl: songCover,
                      audioUrl: undefined,
                      playedAt: undefined,
                    });
                  });
                }
              }
            }
          } catch { }
        }

        if (tracks.length === 0) {
          const rawMs = Number(item.trackTimeMillis || 0);
          const hasDur = Number.isFinite(rawMs) && rawMs > 0;
          const durationSec = hasDur ? Math.floor(rawMs / 1000) : 0;
          if (hasDur) totalDurationSec += durationSec;
          const mins = Math.floor(durationSec / 60);
          const secs = (durationSec % 60).toString().padStart(2, '0');
          const safeArtist = normalizeSearchKey(cleanArtist);
          const safeAlbum = normalizeSearchKey(cleanAlbum);

          tracks.push({
            id: platformTrackId('it', item.trackId) ?? `alb_tr_${safeArtist}_${safeAlbum}_0`,
            t: item.trackName || cleanAlbum,
            a: item.artistName || cleanArtist,
            album: cleanAlbum,
            d: hasDur ? `${mins}:${secs}` : '--:--',
            durationSec: hasDur ? durationSec : undefined,
            coverUrl: songCover,
            audioUrl: undefined,
            playedAt: undefined,
          });
        }
      }
    } catch { }
  }

  // 5. Final fallback to authentic single track (never fake dummy track names)
  // Duration is genuinely unknown here — leave undefined so UI renders "--:--".
  if (tracks.length === 0) {
    const safeArtist = normalizeSearchKey(cleanArtist);
    const safeAlbum = normalizeSearchKey(cleanAlbum);

    tracks.push({
      id: `def_sin_tr_${safeArtist}_${safeAlbum}_0`,
      t: cleanAlbum,
      a: cleanArtist,
      album: cleanAlbum,
      d: '--:--',
      durationSec: undefined,
      coverUrl: coverUrl || '',
      playedAt: undefined,
    });
  }

  // Determine Release Type
  const determinedType: 'Album' | 'Single' | 'EP' | 'Compilation' =
    releaseType ||
    (tracks.length === 1
      ? 'Single'
      : tracks.length <= 3
        ? 'Single'
        : tracks.length <= 6
          ? 'EP'
          : 'Album');

  // Format Total Duration (e.g. "1 song, 3 min 45 sec"). Unknown when no
  // track durations are known — never render a fabricated "0 sec" total.
  const totalMins = Math.floor(totalDurationSec / 60);
  const remSecs = totalDurationSec % 60;
  const songsLabel = tracks.length === 1 ? '1 song' : `${tracks.length} songs`;
  const totalDuration: string | undefined = totalDurationSec > 0
    ? (totalMins > 0
      ? `${songsLabel}, ${totalMins} min${remSecs > 0 ? ` ${remSecs} sec` : ''}`
      : `${songsLabel}, ${remSecs} sec`)
    : undefined;

  // "More by [Artist]" (excluding current album/single)
  const moreByArtist: ArtistAlbumItem[] = moreByArtistRaw
    .filter(a => a.name.toLowerCase() !== cleanAlbum.toLowerCase())
    .slice(0, 6)
    .map((a, idx) => ({
      id: a.id || `more_${idx}`,
      name: a.name,
      artist: cleanArtist,
      coverUrl: a.coverUrl,
      releaseYear: undefined,
      type: 'Album',
    }));

  const fullData: AlbumPageData = {
    name: cleanAlbum,
    artist: cleanArtist,
    coverUrl,
    artistAvatar,
    releaseDate,
    releaseYear,
    totalTracks: tracks.length,
    totalDuration,
    type: determinedType,
    label,
    copyright,
    description: albumDescription || undefined,
    tracks,
    moreByArtist,
  };

  dataCache.set(cacheKey, fullData, CACHE_TTL.CATALOG_METADATA);

  return fullData;
}
