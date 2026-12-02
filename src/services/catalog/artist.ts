/** Sadda catalog artist — split out of services/catalogService.ts. */
import { platformTrackId } from '../../utils/trackIds';
import { cleanAlbumName } from '../../utils/albumName';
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
import { lfmFetchRaw } from '../lastfmClient';

const log = createLogger('Catalog');

import { normalizeSearchKey, fetchDeezerApiSafe, cleanText, extractLastFmImage, DeezerApiTrack } from './core';
import { fetchWithTimeout, withTimeout, getCatalogBaseUrl, CatalogArtistDetails, CatalogAlbumItem } from '../catalogService';
import { extractYtChannelId } from '../../utils/identity';

/**
 * Resolves authentic, authoritative artist biography from Wikipedia and Last.fm
 */
export async function fetchRealArtistBio(artistName: string): Promise<string> {
  const cleanName = (artistName || '').trim();
  if (!cleanName) return '';

  // 1. Direct Wikipedia Summary API (cleanest, most accurate encyclopedic summary)
  try {
    const wikiUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(cleanName)}`;
    const wikiRes = await fetchWithTimeout(wikiUrl, {
      headers: { Accept: 'application/json' },
    }, 12000);
    if (wikiRes.ok) {
      const data = await wikiRes.json();
      if (
        data &&
        data.extract &&
        data.type !== 'disambiguation' &&
        data.extract.length > 30 &&
        !data.extract.includes('may refer to:')
      ) {
        return cleanText(data.extract);
      }
    }
  } catch {}

  // 2. Wikipedia Search Fallback (handles disambiguated artist pages like "Artist (musician)")
  try {
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanName + ' musician')}&utf8=&format=json&origin=*`;
    const searchRes = await fetchWithTimeout(searchUrl, undefined, 12000);
    if (searchRes.ok) {
      const searchData = await searchRes.json();
      const firstHit = searchData?.query?.search?.[0]?.title;
      if (firstHit) {
        const subWikiUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(firstHit)}`;
        const subRes = await fetchWithTimeout(subWikiUrl, undefined, 12000);
        if (subRes.ok) {
          const subData = await subRes.json();
          if (
            subData &&
            subData.extract &&
            subData.type !== 'disambiguation' &&
            subData.extract.length > 30 &&
            !subData.extract.includes('may refer to:')
          ) {
            return cleanText(subData.extract);
          }
        }
      }
    }
  } catch {}

  // 3. Last.fm Artist Bio Fallback
  try {
    const lfmData = await lfmFetchRaw('artist.getinfo', { artist: cleanName }, { timeoutMs: 12000 });
    const content = lfmData?.artist?.bio?.content || lfmData?.artist?.bio?.summary;
    if (content && content.length > 20) {
      return cleanText(content);
    }
  } catch {}

  return '';
}

/**
 * High-resolution multi-source artist image resolver (Last.fm, iTunes, Wikipedia)
 */
// Bounded LRU image caches (lib/lruCache.ts): 300 entries, 90-day TTL.
// Keeps legacy key naming (`sadda_artist_img_<name>`) so old hits survive.
const artistImageLru = localStorageLru('sadda_artist_img_', { max: 300, ttlMs: 90 * 24 * 60 * 60 * 1000 });

export async function resolveHighResArtistImage(artistName: string): Promise<string> {
  const cleanName = artistName.trim();
  if (!cleanName || !isLegitArtist(cleanName)) return '';

  const cacheKey = cleanName.toLowerCase();
  try {
    const cached = artistImageLru.get(cacheKey);
    if (
      cached &&
      !cached.includes('unsplash') &&
      !cached.includes('placeholder') &&
      // Deezer "no photo" placeholder (MD5 of empty string)
      !cached.includes('d41d8cd98f00b204e9800998ecf8427e')
    ) return cached;
  } catch (e) { log.warn('Reading artist image cache failed', e); }

  // 1. Deezer Artist Search API (Direct official artist headshots via native Rust proxy)
  try {
    const dzData = await fetchDeezerApiSafe(`/search/artist?q=${encodeURIComponent(cleanName)}&limit=3`);
    if (dzData?.data && Array.isArray(dzData.data) && dzData.data.length > 0) {
      const exact = dzData.data.find((a: DeezerApiTrack) => a.name?.toLowerCase() === cleanName.toLowerCase()) || dzData.data[0];
      const img = exact?.picture_xl || exact?.picture_big || exact?.picture_medium;
      // 'd41d8cd98f00b204e9800998ecf8427e' is the MD5 of an empty string —
      // Deezer's "no photo" placeholder. Must be rejected or it gets cached
      // as a gray tile and blocks all downstream fallbacks.
      if (img && !img.includes('default-artist') && !img.includes('d41d8cd98f00b204e9800998ecf8427e')) {
        try { artistImageLru.set(cacheKey, img); } catch (e) { }
        return img;
      }
    }
  } catch (e) { }

  // 3. iTunes API (search songs to get valid 600x600 artwork)
  try {
    const itunesRes = await fetchWithTimeout(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanName)}&entity=song&limit=1`, undefined, 12000);
    if (itunesRes.ok) {
      const data = await itunesRes.json();
      const img = data?.results?.[0]?.artworkUrl100?.replace('100x100bb', '600x600bb');
      if (img) {
        try { artistImageLru.set(cacheKey, img); } catch (e) { }
        return img;
      }
    }
  } catch (e) { }

  // 4. Wikipedia API PageImages fallback
  try {
    const wikiRes = await fetchWithTimeout(`https://en.wikipedia.org/w/api.php?action=query&titles=${encodeURIComponent(cleanName)}&prop=pageimages&format=json&pithumbsize=600&origin=*`, undefined, 12000);
    if (wikiRes.ok) {
      const wikiData = await wikiRes.json();
      const pages = wikiData?.query?.pages || {};
      const firstPage = Object.values(pages)[0] as { thumbnail?: { source?: string } } | undefined;
      const src = firstPage?.thumbnail?.source;
      if (src) {
        try { artistImageLru.set(cacheKey, src); } catch (e) { }
        return src;
      }
    }
  } catch (e) { }

  // 5. Last.fm artist.getInfo (official artist photo — also resolves Arabic
  //    script names like "فيروز" that Deezer/iTunes/EN-Wikipedia miss)
  try {
    const data = await lfmFetchRaw('artist.getinfo', { artist: cleanName }, { timeoutMs: 12000 });
    const img = extractLastFmImage(data?.artist?.image);
    if (img) {
      try { artistImageLru.set(cacheKey, img); } catch (e) { }
      return img;
    }
  } catch (e) { }

  // 6. Last.fm artist.gettopalbums API (Use top album cover as artist artwork)
  try {
    const data = await lfmFetchRaw('artist.gettopalbums', { artist: cleanName, limit: '1' }, { timeoutMs: 12000 });
    const img = extractLastFmImage(data?.topalbums?.album?.[0]?.image);
    if (img) {
      try { artistImageLru.set(cacheKey, img); } catch (e) { }
      return img;
    }
  } catch (e) { }

  return '';
}

/**
 * Fetch full Artist Biography, stats, top tracks, and similar artists
 */
export async function getCatalogArtistBio(artistName: string): Promise<CatalogArtistDetails> {
  const cleanName = artistName.trim();
  // Perf: heavy multi-source artist bio resolution (backend + Last.fm + Deezer +
  // Wikipedia fallbacks) is cached for 24h so artist pages & station generation
  // don't re-fan-out on every visit.
  const BIO_CACHE_KEY = `catalog_artist_bio_v1_${normalizeSearchKey(cleanName)}`;
  const cachedBio = dataCache.get<CatalogArtistDetails>(BIO_CACHE_KEY);
  if (cachedBio) return cachedBio;

  const highResImage = await resolveHighResArtistImage(cleanName);

  let bioText = '';
  let tags: string[] = [];
  let listeners: string | undefined = undefined;
  let playcount: string | undefined = undefined;
  let topTracks: Array<{ name: string; playcount?: string; image: string; previewUrl?: string; duration?: string }> = [];
  let similar: Array<{ name: string; image: string }> = [];

  // 1. Try Catalog backend API first
  let backendLoaded = false;
  try {
    const res = await fetchWithTimeout(`${getCatalogBaseUrl()}/api/artists/${encodeURIComponent(cleanName)}`, undefined, 12000);
    if (res.ok) {
      const data = await res.json();
      if (data) {
        bioText = cleanText(data.bio || '');
        if (data.tags) tags = data.tags;
        if (data.listeners) listeners = Number(data.listeners).toLocaleString();
        if (data.playcount) playcount = Number(data.playcount).toLocaleString();
        backendLoaded = true;
      }
    }
  } catch (e) { }

  // 2. Direct Last.fm API fallback if Catalog local server isn't running
  if (!backendLoaded) {
    try {
      const lfmData = await lfmFetchRaw('artist.getinfo', { artist: cleanName }, { timeoutMs: 12000 });
      const a = lfmData?.artist;
        if (a) {
          bioText = cleanText(a.bio?.content || a.bio?.summary || '');
          if (a.tags?.tag) tags = a.tags.tag.map((t: { name?: string }) => t.name);
          if (a.stats?.listeners) listeners = Number(a.stats.listeners).toLocaleString();
          if (a.stats?.playcount) playcount = Number(a.stats.playcount).toLocaleString();
          if (a.similar?.artist) {
            similar = a.similar.artist.map((s: { name?: string }) => ({
              name: s.name,
              image: ''
            }));
          }
        }
    } catch (e) {
      // Wikipedia Bio fallback
      try {
        const wikiRes = await fetchWithTimeout(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(cleanName)}`, undefined, 12000);
        if (wikiRes.ok) {
          const wikiData = await wikiRes.json();
          if (wikiData?.extract) {
            bioText = wikiData.extract;
          }
        }
      } catch { }
    }
  }

  // 3. Fetch Real Top Tracks & Singles via Last.fm API with Deezer fallback
  try {
    const lfmTracksData = await lfmFetchRaw('artist.gettoptracks', { artist: cleanName, limit: '10' }, { timeoutMs: 12000 });
    const rawList = lfmTracksData?.toptracks?.track;
      if (Array.isArray(rawList) && rawList.length > 0) {
        topTracks = rawList.map((t: { name?: string; playcount?: string | number; duration?: string | number; image?: Array<{ '#text'?: string; size?: string }> }) => {
          const count = Number(t.playcount || 0);
          const durSec = Number(t.duration || 0);
          const mins = Math.floor(durSec / 60);
          const secs = (durSec % 60).toString().padStart(2, '0');
          const img = extractLastFmImage(t.image) || highResImage;

          return {
            name: t.name || '',
            playcount: count > 0 ? count.toLocaleString() : undefined,
            image: img,
            duration: durSec > 0 ? `${mins}:${secs}` : undefined
          };
        });
      }
  } catch { }

  // Fallback to Deezer if Last.fm returned no top tracks
  if (topTracks.length === 0) {
    try {
      const tracksData = await fetchDeezerApiSafe(`/search/track?q=artist:"${encodeURIComponent(cleanName)}"&limit=8`);
      if (tracksData?.data) {
        topTracks = tracksData.data.map((t: DeezerApiTrack) => {
          const rawDur = Number(t.duration || 0);
          const hasDur = Number.isFinite(rawDur) && rawDur > 0;
          const mins = Math.floor(rawDur / 60);
          const secs = (rawDur % 60).toString().padStart(2, '0');
          const rank = Number(t.rank || 0);

          return {
            name: t.title,
            playcount: rank > 0 ? rank.toLocaleString() : undefined,
            image: t.album?.cover_xl || t.album?.cover_medium || highResImage,
            previewUrl: t.preview || '',
            duration: hasDur ? `${mins}:${secs}` : undefined
          };
        });
      }
    } catch { }
  }

  if (similar.length === 0) {
    similar = [];
  }

  const result: CatalogArtistDetails = {
    name: cleanName,
    bio: bioText,
    tags,
    listeners,
    playcount,
    image: highResImage,
    topTracks,
    similar
  };
  dataCache.set(BIO_CACHE_KEY, result, CACHE_TTL.CATALOG_METADATA);
  return result;
}

/**
 * Fetch Artist Discography (Albums & EPs) via Catalog API & Deezer
 */
export async function getCatalogArtistAlbums(artistName: string): Promise<CatalogAlbumItem[]> {
  const cleanName = artistName.trim();
  const albums: CatalogAlbumItem[] = [];
  const seenAlbumNames = new Set<string>();

  // 1. Try Catalog backend
  try {
    const res = await fetchWithTimeout(`${getCatalogBaseUrl()}/api/artists/${encodeURIComponent(cleanName)}/albums`, undefined, 12000);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        data.forEach((a: { id?: number | string; name?: string; image?: string; playcount?: string | number }) => {
          if (a?.name && !seenAlbumNames.has(a.name.toLowerCase())) {
            seenAlbumNames.add(a.name.toLowerCase());
            albums.push({
              id: String(a.id ?? a.name ?? ''),
              name: a.name,
              artist: cleanName,
              coverUrl: a.image || '',
              playcount: a.playcount ? Number(a.playcount).toLocaleString() : 'Top Album'
            });
          }
        });
        if (albums.length >= 6) return albums;
      }
    }
  } catch (e) { }

  // 2. Fetch Deezer & iTunes in parallel for high-res album covers
  try {
    const [deezerRes, itunesRes] = await Promise.allSettled([
      fetchDeezerApiSafe(`/search/album?q=artist:"${encodeURIComponent(cleanName)}"&limit=12`),
      fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanName)}&entity=album&limit=12`).then(r => r.ok ? r.json() : null),
    ]);

    if (deezerRes.status === 'fulfilled' && deezerRes.value?.data && Array.isArray(deezerRes.value.data)) {
      deezerRes.value.data.forEach((alb: DeezerApiTrack) => {
        const title = alb.title || '';
        if (title && !seenAlbumNames.has(title.toLowerCase())) {
          seenAlbumNames.add(title.toLowerCase());
          albums.push({
            id: `dz_alb_${alb.id}`,
            name: title,
            artist: alb.artist?.name || cleanName,
            coverUrl: alb.cover_xl || alb.cover_big || alb.cover_medium || alb.cover || '',
            releaseDate: alb.release_date || undefined,
            trackCount: alb.nb_tracks || 10,
            playcount: 'Featured Album'
          });
        }
      });
    }

    if (itunesRes.status === 'fulfilled' && itunesRes.value?.results && Array.isArray(itunesRes.value.results)) {
      itunesRes.value.results.forEach((alb: { collectionId?: number | string; collectionName?: string; artistName?: string; artworkUrl100?: string; releaseDate?: string; trackCount?: number; collectionId2?: never }) => {
        const title = alb.collectionName || '';
        const cover = (alb.artworkUrl100 || '').replace('100x100bb', '600x600bb');
        if (title && !seenAlbumNames.has(title.toLowerCase())) {
          seenAlbumNames.add(title.toLowerCase());
          albums.push({
            id: `it_alb_${alb.collectionId}`,
            name: title,
            artist: alb.artistName || cleanName,
            coverUrl: cover,
            releaseDate: alb.releaseDate ? alb.releaseDate.slice(0, 4) : undefined,
            trackCount: alb.trackCount || 10,
            playcount: undefined
          });
        }
      });
    }
  } catch (e) { }

  if (albums.length > 0) return albums;

  // 3. Fallback to Last.fm Top Albums
  try {
    const lfmData = await lfmFetchRaw('artist.gettopalbums', { artist: cleanName, limit: '8' }, { timeoutMs: 12000 });
    const albList = lfmData?.topalbums?.album;
      if (Array.isArray(albList)) {
        albList.forEach((a: { name?: string; image?: Array<{ "#text"?: string; size?: string }>; playcount?: string | number }) => {
          if (a?.name && !seenAlbumNames.has(a.name.toLowerCase())) {
            seenAlbumNames.add(a.name.toLowerCase());
            const cover = extractLastFmImage(a.image);
            albums.push({
              id: `lfm_${a.name}`,
              name: a.name,
              artist: cleanName,
              coverUrl: cover,
              playcount: a.playcount ? Number(a.playcount).toLocaleString() : undefined
            });
          }
        });
      }
  } catch (e) { }

  return albums;
}

/**
 * High-performance full-fidelity Spotify-style Artist Page Data Resolver.
 * Resolves bio, listeners, verified status, popular tracks, discography (albums vs singles),
 * artist playlists, similar artists, appears on, and discovered on in parallel.
 */
/**
 * Identity guard: verifies that an artist page resolved by NAME actually
 * belongs to the requested artist, preventing "clicked A → landed on B".
 * Cross-script pairs (Arabic request ↔ Latin result) can't be compared and
 * are accepted, since search engines handle those reliably.
 */
export function artistIdentityMatches(requested: string, returned: string): boolean {
  const norm = (s: string) =>
    normalizeArabicText(s).replace(/\b(the|el|al|ad|an|bin|bint)\b/g, ' ').replace(/[^a-z0-9\u0600-\u06FF ]/g, '').replace(/\s+/g, ' ').trim();
  const a = norm(requested);
  const b = norm(returned);
  if (!a || !b) return true; // nothing to compare → accept
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;

  // Mixed script (e.g. requested "فيروز", returned "Fairuz") — cannot
  // verify across scripts; trust the search engine here.
  const hasArabicA = /[\u0600-\u06FF]/.test(a);
  const hasArabicB = /[\u0600-\u06FF]/.test(b);
  if (hasArabicA !== hasArabicB) return true;

  // Token overlap: "salma" vs "salma rachid" passes, "dealer" vs "lana del rey" fails
  const at = new Set(a.split(' '));
  const bt = new Set(b.split(' '));
  let shared = 0;
  at.forEach((t) => { if (bt.has(t)) shared++; });
  return shared / Math.max(at.size, bt.size) >= 0.5;
}

export async function fetchFullArtistPageData(artistInput: string | ArtistTarget): Promise<ArtistPageData> {
  const target: ArtistTarget = typeof artistInput === 'string' ? { name: artistInput } : artistInput;
  const cleanName = (target.name || '').trim();
  const targetId = target.id?.trim();
  const initialAvatar = target.avatar || target.image;
  /** YT Music channel id (`UC…`) when the caller knew the exact artist. */
  const ytChannelId = extractYtChannelId(targetId) || undefined;

  if (!cleanName && !targetId) {
    return {
      name: 'Unknown Artist',
      bio: '',
      monthlyListeners: '0 monthly listeners',
      playcount: '0',
      verified: false,
      headerImage: '',
      avatarImage: '',
      tags: [],
      popularTracks: [],
      discography: { all: [], popular: [], albums: [], singles: [] },
      artistPlaylists: [],
      similarArtists: [],
      appearsOn: [],
      discoveredOn: [],
    };
  }

  const cacheKey = `sadda_full_artist_page_v2_${getArtistKey(target)}`;

  const cached = dataCache.get<ArtistPageData>(cacheKey);
  if (cached && cached.name && cached.popularTracks && cached.popularTracks.length > 0) {
    return cached;
  }

  if (isTauriEnvironment() && targetId?.startsWith('apple_artist_')) {
    const id = targetId.slice('apple_artist_'.length);
    try {
      const { AppleMusicCatalog, appleArtwork, appleSongTrack } = await import('../appleMusicCatalog');
      const [artist, topSongs, albums, singles, similar, playlists] = await Promise.all([
        AppleMusicCatalog.get('artists', id),
        AppleMusicCatalog.view('artists', id, 'top-songs', { limit: 25 }).catch(() => ({ data: [] })),
        AppleMusicCatalog.view('artists', id, 'full-albums', { limit: 25 }).catch(() => ({ data: [] })),
        AppleMusicCatalog.view('artists', id, 'singles', { limit: 25 }).catch(() => ({ data: [] })),
        AppleMusicCatalog.view('artists', id, 'similar-artists', { limit: 20 }).catch(() => ({ data: [] })),
        AppleMusicCatalog.view('artists', id, 'featured-playlists', { limit: 20 }).catch(() => ({ data: [] })),
      ]);
      const details = artist.data[0];
      const toAlbum = (item: typeof albums.data[number]): ArtistAlbumItem => ({
        id: `apple_album_${item.id}`,
        name: item.attributes?.name || '',
        artist: item.attributes?.artistName || cleanName,
        coverUrl: appleArtwork(item),
        releaseYear: typeof item.attributes?.releaseDate === 'string' ? item.attributes.releaseDate.slice(0, 4) : undefined,
      });
      const albumItems = albums.data.map(toAlbum);
      const singleItems = singles.data.map(toAlbum);
      const page: ArtistPageData = {
        id: targetId,
        name: details?.attributes?.name || cleanName,
        bio: typeof details?.attributes?.editorialNotes === 'object'
          ? String((details.attributes.editorialNotes as { standard?: string }).standard || '') : '',
        monthlyListeners: '',
        playcount: '',
        verified: true,
        headerImage: appleArtwork(details, 1000) || initialAvatar || '',
        avatarImage: appleArtwork(details) || initialAvatar || '',
        tags: Array.isArray(details?.attributes?.genreNames) ? details.attributes.genreNames as string[] : [],
        popularTracks: topSongs.data.filter(item => item.type === 'songs').map(appleSongTrack),
        discography: { all: [...albumItems, ...singleItems], popular: albumItems, albums: albumItems, singles: singleItems },
        artistPlaylists: playlists.data.map(item => ({
          id: `apple_playlist_${item.id}`,
          title: item.attributes?.name || '',
          subtitle: cleanName,
          coverUrl: appleArtwork(item),
        })),
        similarArtists: similar.data.map(item => ({
          id: `apple_artist_${item.id}`,
          name: item.attributes?.name || '',
          image: appleArtwork(item),
        })),
        appearsOn: [],
        discoveredOn: [],
      };
      dataCache.set(cacheKey, page, CACHE_TTL.CATALOG_METADATA);
      return page;
    } catch (error) {
      log.warn('Apple Music artist lookup failed', error);
    }
  }

  // 0. If the identifier is a SoundCloud link or SoundCloud creator tag, resolve directly via SoundCloudService
  const isExplicitSoundCloud =
    target.source === 'soundcloud' ||
    cleanName.startsWith('sc:') ||
    cleanName.startsWith('sc_user_') ||
    (targetId && targetId.startsWith('sc:')) ||
    SoundCloudService.isSoundCloudUrl(cleanName);

  if (isExplicitSoundCloud) {
    const rawCreator = (targetId || cleanName).replace(/^sc:/, '').replace(/^sc_user_/, '').trim();
    try {
      const scUserPage = await SoundCloudService.getFullUserPage(targetId || cleanName);
      if (scUserPage) {
        log.info('Resolved artist via direct SoundCloud creator link/identifier', { target: cleanName });
        dataCache.set(cacheKey, scUserPage, CACHE_TTL.CATALOG_METADATA);
        return scUserPage;
      }
    } catch (err) {
      log.warn('Direct SoundCloud creator resolution error:', err);
    }

    // Fallback: query SoundCloud tracks for this creator if profile endpoint failed
    try {
      let fallbackTracks: Track[] = [];
      if (isTauriEnvironment()) {
        fallbackTracks = await TauriBackendService.searchSoundCloudTracks(rawCreator);
      }
      if (fallbackTracks.length > 0) {
        const creatorPage: ArtistPageData = {
          name: rawCreator,
          bio: 'SoundCloud Creator',
          monthlyListeners: 'SoundCloud Creator',
          playcount: `${fallbackTracks.length} tracks`,
          verified: false,
          isSoundCloudUser: true,
          headerImage: fallbackTracks[0]?.coverUrl || initialAvatar || '',
          avatarImage: fallbackTracks[0]?.coverUrl || initialAvatar || '',
          tags: ['SoundCloud'],
          popularTracks: fallbackTracks,
          userTracks: fallbackTracks,
          likedTracks: [],
          repostTracks: [],
          discography: { all: [], popular: [], albums: [], singles: [] },
          artistPlaylists: [],
          similarArtists: [],
          appearsOn: [],
          discoveredOn: [],
        };
        dataCache.set(cacheKey, creatorPage, CACHE_TTL.CATALOG_METADATA);
        return creatorPage;
      }
    } catch (e) {
      log.warn('SoundCloud search fallback error:', e);
    }

    // If explicit SoundCloud, do NOT query YouTube/Last.fm/Deezer
    return {
      name: rawCreator,
      bio: '',
      monthlyListeners: 'SoundCloud Creator',
      playcount: '',
      verified: false,
      isSoundCloudUser: true,
      headerImage: initialAvatar || '',
      avatarImage: initialAvatar || '',
      tags: ['SoundCloud'],
      popularTracks: [],
      discography: { all: [], popular: [], albums: [], singles: [] },
      artistPlaylists: [],
      similarArtists: [],
      appearsOn: [],
      discoveredOn: [],
    };
  }

  // 1. Direct Spotify Artist Profile & Discography Resolution (ID-first or name)
  // Skipped when we already hold the exact YT Music channel: Spotify is looked
  // up by name (and falls back to a YT name search), which can pick a
  // same-named artist and loses the YT page carousels.
  if (isTauriEnvironment() && !ytChannelId && (targetId?.startsWith('sp_') || target.source === 'spotify' || isLegitArtist(cleanName))) {
    try {
      const spInput = targetId?.startsWith('sp_') ? targetId.replace(/^sp_/, '') : cleanName;
      const spData = await withTimeout(Promise.resolve(TauriBackendService.fetchSpotifyArtist(spInput)), 8000);
      // Identity guard: reject a same-name-different-artist match
      if (spData && !targetId && !artistIdentityMatches(cleanName, spData.name || '')) {
        log.warn('[ArtistPage] Spotify name mismatch — requested', { requested: cleanName, got: spData.name });
        throw new Error(`Spotify identity mismatch: ${spData.name}`);
      }
      if (spData && spData.popularTracks && spData.popularTracks.length > 0) {
        log.info('Resolved official artist profile & discography via Spotify Web Engine', { artist: spData.name, id: targetId });

        // Enrich with authentic Bio and tags if missing or generic placeholder
        const isPlaceholderBio =
          !spData.bio ||
          spData.bio.trim() === '' ||
          spData.bio.startsWith('Official Spotify Artist');

        if (isPlaceholderBio) {
          try {
            const realBio = await fetchRealArtistBio(spData.name || cleanName);
            if (realBio) {
              spData.bio = realBio;
            } else {
              spData.bio = '';
            }
          } catch {}
        }

        // Fetch tags from Last.fm if missing
        if (!spData.tags || spData.tags.length === 0) {
          try {
            const lfmInfo = await lfmFetchRaw('artist.getinfo', { artist: spData.name || cleanName }, { timeoutMs: 12000 }).catch(() => null);
            if (lfmInfo?.artist?.tags?.tag && Array.isArray(lfmInfo.artist.tags.tag)) {
              spData.tags = lfmInfo.artist.tags.tag.map((t: { name?: string }) => t.name);
            }
          } catch {}
        }

        if (initialAvatar && !spData.avatarImage) {
          spData.avatarImage = initialAvatar;
        }

        dataCache.set(cacheKey, spData, CACHE_TTL.CATALOG_METADATA);
        return spData;
      }
    } catch (err) {
      log.debug('Spotify artist fetch error, falling back to YouTube Music:', err);
    }
  }

  // 2. If in Tauri desktop environment and legit artist, resolve official data via native Rust YouTube Music InnerTube enriched with real Last.fm stats & full Deezer/iTunes discography
  if (isTauriEnvironment() && isLegitArtist(cleanName)) {
    try {
      const [ytData, lfmInfo, lfmTopTracks, deezerDiscogRes, itunesDiscogRes] = await Promise.all([
        // Open by channel id when we have one: the name search behind a bare
        // name can land on a same-named artist.
        withTimeout(Promise.resolve(TauriBackendService.fetchArtistPage(ytChannelId || cleanName)), 25000),
        withTimeout(lfmFetchRaw('artist.getinfo', { artist: cleanName }, { timeoutMs: 12000 }).catch(() => null), 12000),
        withTimeout(lfmFetchRaw('artist.gettoptracks', { artist: cleanName, limit: '25' }, { timeoutMs: 12000 }).catch(() => null), 12000),
        withTimeout(Promise.resolve(fetchDeezerApiSafe(`/search/album?q=artist:"${encodeURIComponent(cleanName)}"&limit=100`)).catch(() => null), 15000),
        withTimeout(fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanName)}&entity=album&limit=100`).then(r => r.ok ? r.json() : null).catch(() => null), 12000),
      ]);

      if (ytData && ytData.popularTracks && ytData.popularTracks.length > 0 && (ytChannelId || artistIdentityMatches(cleanName, ytData.name || cleanName))) {
        // Preserve authentic YouTube subscriber count if present; only fallback if empty
        if (!ytData.monthlyListeners || ytData.monthlyListeners.trim() === '') {
          if (lfmInfo?.artist?.stats?.listeners) {
            ytData.monthlyListeners = `${Number(lfmInfo.artist.stats.listeners).toLocaleString()} listeners`;
          }
        }
        if (lfmInfo?.artist?.stats?.playcount) {
          ytData.playcount = Number(lfmInfo.artist.stats.playcount || 0).toLocaleString();
        }
        if (lfmInfo?.artist?.bio?.content || lfmInfo?.artist?.bio?.summary) {
          ytData.bio = cleanText(lfmInfo.artist.bio.content || lfmInfo.artist.bio.summary);
        }
        if (!ytData.bio || ytData.bio.trim() === '' || ytData.bio.startsWith('Explore the discography')) {
          const realBio = await fetchRealArtistBio(cleanName);
          if (realBio) ytData.bio = realBio;
        }
        if (lfmInfo?.artist?.tags?.tag && Array.isArray(lfmInfo.artist.tags.tag)) {
          ytData.tags = lfmInfo.artist.tags.tag.map((t: { name?: string }) => t.name);
        }

        if (initialAvatar && (!ytData.avatarImage || ytData.avatarImage.includes('default'))) {
          ytData.avatarImage = initialAvatar;
          if (!ytData.headerImage) ytData.headerImage = initialAvatar;
        }

        // Enrich popular tracks with Last.fm playcounts ONLY if YouTube view count is missing
        const lfmTrackPlays = new Map<string, number>();
        if (lfmTopTracks?.toptracks?.track && Array.isArray(lfmTopTracks.toptracks.track)) {
          lfmTopTracks.toptracks.track.forEach((t: { name?: string; playcount?: string | number }) => {
            if (t.name && t.playcount) {
              lfmTrackPlays.set(t.name.trim().toLowerCase(), Number(t.playcount));
            }
          });
        }

        ytData.popularTracks = ytData.popularTracks
          .filter((tr) => isArtistStrictMatch(tr.a, cleanName) || tr.t.toLowerCase().includes(cleanName.toLowerCase()))
          .map((tr) => {
            const count = lfmTrackPlays.get(tr.t.trim().toLowerCase());
            return {
              ...tr,
              a: tr.a || cleanName,
              playedAt: tr.playedAt || (count && count > 0 ? `${count.toLocaleString()} plays` : undefined),
            };
          });

        // Ingest and merge complete discography from Deezer and iTunes
        const mergedReleases: ArtistAlbumItem[] = [];
        const seenAlbumKeys = new Set<string>();

        const addMergedRelease = (item: ArtistAlbumItem) => {
          if (!isLegitArtistAlbum(item.name, item.artist, cleanName)) return;
          const key = item.name.toLowerCase().replace(/[^a-z0-9]/g, '');
          if (!key || seenAlbumKeys.has(key)) return;
          seenAlbumKeys.add(key);
          mergedReleases.push({
            ...item,
            artist: cleanName,
          });
        };

        // First add existing YTMusic releases so their browse IDs take precedence
        if (ytData.discography?.all && ytData.discography.all.length > 0) {
          ytData.discography.all.forEach(addMergedRelease);
        } else {
          ytData.discography?.albums?.forEach(addMergedRelease);
          ytData.discography?.singles?.forEach(addMergedRelease);
        }

        // Add Deezer Discography
        if (deezerDiscogRes?.data && Array.isArray(deezerDiscogRes.data)) {
          deezerDiscogRes.data.forEach((alb: DeezerApiTrack) => {
            const title = String(alb.title || '').trim();
            if (!title) return;
            const albArtist = alb.artist?.name || cleanName;
            if (!isLegitArtistAlbum(title, albArtist, cleanName)) return;

            const cover = alb.cover_xl || alb.cover_big || alb.cover_medium || '';
            const dateStr = alb.release_date || '';
            const year = dateStr ? dateStr.substring(0, 4) : undefined;
            const trackCount = Number(alb.nb_tracks || 10);
            const recordType = alb.record_type === 'single' || trackCount <= 3 ? 'Single' : (trackCount <= 5 ? 'EP' : 'Album');

            addMergedRelease({
              id: `dz_alb_${alb.id}`,
              name: title,
              artist: albArtist,
              coverUrl: cover,
              releaseYear: year,
              type: recordType,
              trackCount,
              playcount: undefined,
            });
          });
        }

        // Add iTunes Albums
        if (itunesDiscogRes?.results && Array.isArray(itunesDiscogRes.results)) {
          itunesDiscogRes.results.forEach((item: { collectionId?: number | string; collectionName?: string; artistName?: string; artworkUrl100?: string; releaseDate?: string; trackCount?: number; trackName?: string; trackTimeMillis?: number | string; trackId?: number | string }) => {
            const title = String(item.collectionName || '').trim();
            if (!title) return;
            const albArtist = item.artistName || cleanName;
            if (!isLegitArtistAlbum(title, albArtist, cleanName)) return;

            const cover = item.artworkUrl100?.replace('100x100bb', '600x600bb') || '';
            const year = item.releaseDate ? item.releaseDate.substring(0, 4) : undefined;
            const trackCount = Number(item.trackCount || 10);
            const recordType = trackCount <= 3 ? 'Single' : (trackCount <= 5 ? 'EP' : 'Album');

            addMergedRelease({
              id: `it_alb_${item.collectionId}`,
              name: title,
              artist: albArtist,
              coverUrl: cover,
              releaseYear: year,
              type: recordType,
              trackCount,
              playcount: undefined,
            });
          });
        }

        // Sort by release year descending
        mergedReleases.sort((a, b) => {
          const yA = parseInt(a.releaseYear || '0', 10);
          const yB = parseInt(b.releaseYear || '0', 10);
          return yB - yA;
        });

        const mergedAlbums = mergedReleases.filter((r) => r.type === 'Album' || r.type === 'Compilation');
        const mergedSingles = mergedReleases.filter((r) => r.type === 'Single' || r.type === 'EP');
        const popularReleases = mergedReleases.slice(0, 12);

        ytData.discography = {
          all: mergedReleases,
          popular: popularReleases,
          albums: mergedAlbums.length > 0 ? mergedAlbums : (ytData.discography?.albums || []),
          singles: mergedSingles.length > 0 ? mergedSingles : (ytData.discography?.singles || []),
        };

        dataCache.set(cacheKey, ytData, CACHE_TTL.CATALOG_METADATA);
        return ytData;
      }
    } catch (err) {
      log.warn('Tauri fetchArtistPage error, falling back to multi-source', err);
    }
  }

  log.info('Fetching full artist page data from multi-source engines', { artist: cleanName });

  const [
    lfmInfoRes,
    lfmTopTracksRes,
    albumsRes,
    deezerArtistRes,
    deezerTracksRes,
    deezerDiscogRes,
    itunesAlbumsRes,
    itunesTracksRes,
  ] = await Promise.allSettled([
    lfmFetchRaw('artist.getinfo', { artist: cleanName }, { timeoutMs: 12000 }).catch(() => null),
    lfmFetchRaw('artist.gettoptracks', { artist: cleanName, limit: '25' }, { timeoutMs: 12000 }).catch(() => null),
    withTimeout(Promise.resolve(getCatalogArtistAlbums(cleanName)), 15000),
    withTimeout(Promise.resolve(fetchDeezerApiSafe(`/search/artist?q=${encodeURIComponent(cleanName)}&limit=1`)), 15000),
    withTimeout(Promise.resolve(fetchDeezerApiSafe(`/search/track?q=artist:"${encodeURIComponent(cleanName)}"&limit=25`)), 15000),
    withTimeout(Promise.resolve(fetchDeezerApiSafe(`/search/album?q=artist:"${encodeURIComponent(cleanName)}"&limit=100`)), 15000),
    fetchWithTimeout(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanName)}&entity=album&limit=100`, undefined, 12000),
    fetchWithTimeout(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanName)}&entity=song&limit=50`, undefined, 12000),
  ]);

  let headerImage = '';
  let avatarImage = '';
  let monthlyListeners = '';
  let playcount = '';
  let bio = '';
  let tags = ['Electronic', 'Alternative', 'Indie'];
  const rawAlbums = (albumsRes.status === 'fulfilled' ? albumsRes.value : []) ?? [];
  const similarArtists: Array<{ id: string; name: string; image: string; listeners?: string }> = [];

  // 1. Process Last.fm Artist Info for Real Stats, Bio & Tags
  if (lfmInfoRes.status === 'fulfilled' && lfmInfoRes.value) {
    try {
      const a = lfmInfoRes.value?.artist;
      if (a) {
        if (a.stats?.listeners) {
          monthlyListeners = `${Number(a.stats.listeners).toLocaleString()} listeners`;
        }
        if (a.stats?.playcount) {
          playcount = Number(a.stats.playcount).toLocaleString();
        }
        if (a.bio?.content || a.bio?.summary) {
          bio = cleanText(a.bio.content || a.bio.summary);
        }
        if (a.tags?.tag && Array.isArray(a.tags.tag)) {
          tags = a.tags.tag.map((t: { name?: string }) => t.name);
        }
        if (a.similar?.artist && Array.isArray(a.similar.artist)) {
          a.similar.artist.forEach((sim: { name?: string; image?: Array<{ "#text"?: string; size?: string }> }) => {
            if (!sim.name) return;
            similarArtists.push({
              id: `sim_${sim.name}`,
              name: sim.name,
              image: extractLastFmImage(sim.image) || '',
              listeners: `${monthlyListeners.split(' ')[0]} listeners`
            });
          });
        }
      }
    } catch { }
  }

  // 2. Process Deezer Artist Data for high-res picture (STRICT MATCH ONLY)
  if (deezerArtistRes.status === 'fulfilled' && deezerArtistRes.value) {
    try {
      const data = deezerArtistRes.value;
      const matchingArtist = data?.data?.find(
        (a: DeezerApiTrack) => a.name && a.name.trim().toLowerCase() === cleanName.toLowerCase()
      );
      if (matchingArtist) {
        if (matchingArtist.picture_xl || matchingArtist.picture_big) {
          avatarImage = matchingArtist.picture_xl || matchingArtist.picture_big || avatarImage;
          if (!headerImage) headerImage = avatarImage;
        }
      }
    } catch { }
  }

  if (!avatarImage && initialAvatar) {
    avatarImage = initialAvatar;
    if (!headerImage) headerImage = initialAvatar;
  }

  // 3. Build Popular Tracks List with REAL stream counts from Last.fm & Deezer/iTunes metadata
  let popularTracks: Track[] = [];
  const seenTrackNames = new Set<string>();

  // Map Deezer tracks for duration, cover, and preview
  const trackMediaMap = new Map<string, { durationSec?: number; coverUrl: string; previewUrl?: string; album?: string }>();
  if (deezerTracksRes.status === 'fulfilled' && deezerTracksRes.value) {
    try {
      const data = deezerTracksRes.value;
      if (data?.data && Array.isArray(data.data)) {
        data.data.forEach((t: DeezerApiTrack) => {
          if (t.title) {
            trackMediaMap.set(t.title.trim().toLowerCase(), {
              durationSec: typeof t.duration === 'number' ? t.duration : undefined,
              coverUrl: t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium || headerImage,
              previewUrl: t.preview || undefined,
              album: t.album?.title || 'Single',
            });
          }
        });
      }
    } catch { }
  }

  // Ingest Last.fm Top Tracks with authentic stream counts
  if (lfmTopTracksRes.status === 'fulfilled' && lfmTopTracksRes.value) {
    try {
      const data = lfmTopTracksRes.value;
      const tracks = data?.toptracks?.track;
      if (Array.isArray(tracks)) {
        tracks.slice(0, 20).forEach((t: { name?: string; playcount?: string | number; duration?: string | number; image?: Array<{ "#text"?: string; size?: string }>; artist?: { name?: string } }, idx: number) => {
          const title = String(t.name || '').trim();
          const lower = title.toLowerCase();
          if (!title || seenTrackNames.has(lower)) return;
          seenTrackNames.add(lower);

          const count = Number(t.playcount || 0);
          const media = trackMediaMap.get(lower);
          const durSec = Number(t.duration || media?.durationSec || 0);
          const hasDur = Number.isFinite(durSec) && durSec > 0;
          const mins = Math.floor(durSec / 60);
          const secs = (durSec % 60).toString().padStart(2, '0');
          const cover = media?.coverUrl || headerImage || extractLastFmImage(t.image);
          const safeArtist = normalizeSearchKey(cleanName);

          popularTracks.push({
            id: `lfm_top_${safeArtist}_${idx}`,
            t: title,
            a: t.artist?.name || cleanName,
            album: cleanAlbumName(media?.album),
            d: hasDur ? `${mins}:${secs}` : '--:--',
            durationSec: hasDur ? durSec : undefined,
            coverUrl: cover,
            audioUrl: undefined,
            playedAt: count > 0 ? `${count.toLocaleString()} plays` : undefined,
          });
        });
      }
    } catch { }
  }

  // Fallback to Deezer tracks if Last.fm returned few
  if (popularTracks.length < 5 && deezerTracksRes.status === 'fulfilled' && deezerTracksRes.value) {
    try {
      const data = deezerTracksRes.value;
      if (data?.data && Array.isArray(data.data)) {
        data.data.forEach((t: DeezerApiTrack, idx: number) => {
          const title = String(t.title || '').trim();
          const lower = title.toLowerCase();
          if (!title || seenTrackNames.has(lower)) return;
          seenTrackNames.add(lower);

          const rawDur = Number(t.duration || 0);
          const hasDur = Number.isFinite(rawDur) && rawDur > 0;
          const mins = Math.floor(rawDur / 60);
          const secs = (rawDur % 60).toString().padStart(2, '0');
          const cover = t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium || headerImage;
          const safeArtist = normalizeSearchKey(cleanName);

          popularTracks.push({
            id: platformTrackId('dz', t.id) ?? `lfm_top_${safeArtist}_${idx}`,
            t: title,
            a: t.artist?.name || cleanName,
            album: cleanAlbumName(t.album?.title),
            d: hasDur ? `${mins}:${secs}` : '--:--',
            durationSec: hasDur ? rawDur : undefined,
            coverUrl: cover,
            audioUrl: undefined,
            playedAt: undefined,
          });
        });
      }
    } catch { }
  }

  // If header image is still empty, use first track cover
  if (!headerImage && popularTracks[0]?.coverUrl) {
    headerImage = popularTracks[0].coverUrl;
    if (!avatarImage) avatarImage = headerImage;
  }

  // 3. Categorize Discography (Albums vs Singles & EPs vs Popular)
  const allReleases: ArtistAlbumItem[] = [];
  const seenAlbumKeys = new Set<string>();

  const addRelease = (item: ArtistAlbumItem) => {
    if (!isLegitArtistAlbum(item.name, item.artist, cleanName)) return;
    const key = item.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!key || seenAlbumKeys.has(key)) return;
    seenAlbumKeys.add(key);
    allReleases.push({
      ...item,
      artist: cleanName,
    });
  };

  // Ingest Deezer Discography
  if (deezerDiscogRes.status === 'fulfilled' && deezerDiscogRes.value) {
    try {
      const data = deezerDiscogRes.value;
      if (data?.data && Array.isArray(data.data)) {
        data.data.forEach((alb: DeezerApiTrack) => {
          const title = String(alb.title || '').trim();
          if (!title) return;
          const albArtist = alb.artist?.name || cleanName;
          if (!isLegitArtistAlbum(title, albArtist, cleanName)) return;

          const cover = alb.cover_xl || alb.cover_big || alb.cover_medium || '';
          const dateStr = alb.release_date || '';
          const year = dateStr ? dateStr.substring(0, 4) : undefined;
          const trackCount = Number(alb.nb_tracks || 10);
          const recordType = alb.record_type === 'single' || trackCount <= 3 ? 'Single' : (trackCount <= 5 ? 'EP' : 'Album');

          addRelease({
            id: `dz_alb_${alb.id}`,
            name: title,
            artist: albArtist,
            coverUrl: cover,
            releaseYear: year,
            type: recordType,
            trackCount,
            playcount: undefined,
          });
        });
      }
    } catch { }
  }

  // Ingest iTunes Albums
  if (itunesAlbumsRes.status === 'fulfilled' && itunesAlbumsRes.value.ok) {
    try {
      const data = await itunesAlbumsRes.value.json();
      if (data?.results && Array.isArray(data.results)) {
        data.results.forEach((item: { collectionId?: number | string; collectionName?: string; artistName?: string; artworkUrl100?: string; releaseDate?: string; trackCount?: number; trackName?: string; trackTimeMillis?: number | string; trackId?: number | string }) => {
          const title = String(item.collectionName || '').trim();
          if (!title) return;
          const albArtist = item.artistName || cleanName;
          if (!isLegitArtistAlbum(title, albArtist, cleanName)) return;

          const cover = item.artworkUrl100?.replace('100x100bb', '600x600bb') || '';
          const year = item.releaseDate ? item.releaseDate.substring(0, 4) : undefined;
          const trackCount = Number(item.trackCount || 10);
          const recordType = trackCount <= 3 ? 'Single' : (trackCount <= 5 ? 'EP' : 'Album');

          addRelease({
            id: `it_alb_${item.collectionId}`,
            name: title,
            artist: albArtist,
            coverUrl: cover,
            releaseYear: year,
            type: recordType,
            trackCount,
            playcount: undefined,
          });
        });
      }
    } catch { }
  }

  // Ingest iTunes Songs (Categorize into Album if it belongs to a collection, else Single)
  if (itunesTracksRes.status === 'fulfilled' && itunesTracksRes.value.ok) {
    try {
      const data = await itunesTracksRes.value.json();
      if (data?.results && Array.isArray(data.results)) {
        data.results.forEach((item: { collectionId?: number | string; collectionName?: string; artistName?: string; artworkUrl100?: string; releaseDate?: string; trackCount?: number; trackName?: string; trackTimeMillis?: number | string; trackId?: number | string }) => {
          const trackTitle = String(item.trackName || '').trim();
          const collectionName = String(item.collectionName || '').trim();
          if (!trackTitle && !collectionName) return;
          const cover = item.artworkUrl100?.replace('100x100bb', '600x600bb') || headerImage;
          const year = item.releaseDate ? item.releaseDate.substring(0, 4) : undefined;

          const isAlbum = Boolean(
            collectionName &&
            collectionName.toLowerCase() !== 'single' &&
            collectionName.toLowerCase() !== 'singles' &&
            !collectionName.toLowerCase().endsWith('- single') &&
            !collectionName.toLowerCase().endsWith(' - ep') &&
            (item.trackCount ? Number(item.trackCount) > 3 : true)
          );

          if (isAlbum) {
            addRelease({
              id: `it_alb_${item.collectionId || normalizeSearchKey(collectionName)}`,
              name: collectionName,
              artist: item.artistName || cleanName,
              coverUrl: cover,
              releaseYear: year,
              type: 'Album',
              trackCount: Number(item.trackCount || 10),
              playcount: undefined,
            });
          } else {
            addRelease({
              id: `it_sin_${item.trackId || normalizeSearchKey(trackTitle)}`,
              name: collectionName || trackTitle,
              artist: item.artistName || cleanName,
              coverUrl: cover,
              releaseYear: year,
              type: (collectionName.toLowerCase().includes('ep') || collectionName.toLowerCase().endsWith(' - ep')) ? 'EP' : 'Single',
              trackCount: 1,
              playcount: 'Single Track',
            });
          }
        });
      }
    } catch { }
  }

  // Ingest Deezer Tracks (Categorize into Album if it belongs to an album, else Single)
  // NOTE: deezerTracksRes resolves to parsed JSON via fetchDeezerApiSafe (not a
  // Response), so there is no `.ok` / `.json()` — read `.value.data` directly.
  if (deezerTracksRes.status === 'fulfilled' && deezerTracksRes.value) {
    try {
      type DeezerSearchTrack = {
        id?: number | string;
        title?: string;
        album?: {
          title?: string; cover_xl?: string; cover_big?: string; cover_medium?: string;
          release_date?: string; record_type?: string; nb_tracks?: number; id?: number | string;
        };
        artist?: { name?: string };
      };
      const data = deezerTracksRes.value as { data?: DeezerSearchTrack[] } | null;
      if (data?.data && Array.isArray(data.data)) {
        data.data.forEach((t: DeezerSearchTrack) => {
          const trackTitle = String(t.title || '').trim();
          const albumTitle = String(t.album?.title || '').trim();
          if (!trackTitle && !albumTitle) return;
          const cover = t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium || headerImage;
          const year = t.album?.release_date ? t.album.release_date.substring(0, 4) : undefined;

          const isAlbum = Boolean(
            albumTitle &&
            albumTitle.toLowerCase() !== 'single' &&
            albumTitle.toLowerCase() !== 'singles' &&
            !albumTitle.toLowerCase().endsWith('- single') &&
            !albumTitle.toLowerCase().endsWith(' - ep') &&
            t.album?.record_type !== 'single' &&
            (t.album?.nb_tracks ? Number(t.album.nb_tracks) > 3 : true)
          );

          if (isAlbum) {
            addRelease({
              id: `dz_alb_${t.album?.id || normalizeSearchKey(albumTitle)}`,
              name: albumTitle,
              artist: t.artist?.name || cleanName,
              coverUrl: cover,
              releaseYear: year,
              type: 'Album',
              trackCount: Number(t.album?.nb_tracks || 10),
              playcount: 'Popular Album',
            });
          } else {
            addRelease({
              id: `dz_sin_${t.id || normalizeSearchKey(trackTitle)}`,
              name: albumTitle || trackTitle,
              artist: t.artist?.name || cleanName,
              coverUrl: cover,
              releaseYear: year,
              type: (albumTitle.toLowerCase().includes('ep') || t.album?.record_type === 'ep') ? 'EP' : 'Single',
              trackCount: 1,
              playcount: 'Popular Single',
            });
          }
        });
      }
    } catch { }
  }

  // Ingest Last.fm albums
  rawAlbums.forEach((a) => {
    addRelease({
      id: a.id,
      name: a.name,
      artist: a.artist || cleanName,
      coverUrl: a.coverUrl,
      releaseYear: undefined,
      type: 'Album',
      trackCount: a.trackCount || 10,
      playcount: a.playcount,
    });
  });

  // If no tracks were found via YouTube/Deezer/iTunes/Last.fm, check if the artist is a SoundCloud uploader/creator
  if (popularTracks.length === 0 && allReleases.length === 0) {
    try {
      const scUserPage = await SoundCloudService.getFullUserPage(cleanName);
      if (scUserPage && (scUserPage.tracksCount > 0 || scUserPage.popularTracks?.length > 0 || scUserPage.userTracks?.length > 0 || scUserPage.likedTracks?.length > 0)) {
        log.info('Resolved artist as in-app SoundCloud creator profile', { username: cleanName });
        try {
          localStorage.setItem(cacheKey, JSON.stringify(scUserPage));
        } catch { }
        return scUserPage;
      }
    } catch (err) {
      log.debug('SoundCloud user resolution check skipped/failed', err);
    }

    if (isTauriEnvironment()) {
      try {
        const scTracks = await TauriBackendService.searchSoundCloudTracks(cleanName);
        if (scTracks && scTracks.length > 0) {
          popularTracks = scTracks.slice(0, 15);
          if (!headerImage && popularTracks[0]?.coverUrl) {
            headerImage = popularTracks[0].coverUrl;
            avatarImage = popularTracks[0].coverUrl;
          }
        }
      } catch { }
    }
  }

  const albums = allReleases.filter((r) => r.type === 'Album' || r.type === 'Compilation');
  const singles = allReleases.filter((r) => r.type === 'Single' || r.type === 'EP');
  const popularReleases = allReleases.slice(0, 12);

  // 4. Curated Artist Playlists ("This Is [Artist]") - only created if real tracks exist
  const artistPlaylists: ArtistPlaylistInfo[] = popularTracks.length > 0
    ? [
      {
        id: `pl_this_is_${cleanName.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
        title: `This Is ${cleanName}`,
        subtitle: `The essential tracks by ${cleanName}.`,
        coverUrl: avatarImage || headerImage || popularTracks[0]?.coverUrl || '',
        tracks: popularTracks.slice(0, 20),
      },
    ]
    : [];

  // 5. Similar Artists - only use real resolved similar artists (no synthetic defaults)
  await Promise.allSettled(
    similarArtists.slice(0, 10).map(async (art) => {
      if (!art.image || art.image.includes('unsplash') || art.image.includes('placeholder')) {
        const img = await resolveHighResArtistImage(art.name);
        if (img && !img.includes('unsplash') && !img.includes('placeholder')) {
          art.image = img;
        }
      }
    })
  );

  const fullData: ArtistPageData = {
    name: cleanName,
    bio,
    monthlyListeners,
    playcount,
    verified: Boolean(lfmInfoRes.status === 'fulfilled' || deezerArtistRes.status === 'fulfilled'),
    headerImage: headerImage || avatarImage || (popularTracks[0]?.coverUrl || ''),
    avatarImage: avatarImage || headerImage || (popularTracks[0]?.coverUrl || ''),
    tags: tags.length > 0 ? tags : ['Music'],
    popularTracks,
    discography: {
      all: allReleases,
      popular: popularReleases,
      albums,
      singles,
    },
    artistPlaylists,
    similarArtists,
    appearsOn: [],
    discoveredOn: [],
  };

  dataCache.set(cacheKey, fullData, CACHE_TTL.CATALOG_METADATA);

  return fullData;
}
