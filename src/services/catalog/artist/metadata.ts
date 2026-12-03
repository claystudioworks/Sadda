import { formatDuration } from '../../../lib/format';
import { localStorageLru } from '../../../lib/lruCache';
import { isLegitArtist } from '../../../utils/artistFilter';
import { CACHE_TTL } from '../../../utils/dataCache';
import { createLogger } from '../../../utils/logger';
import { lfmFetchRaw } from '../../lastfmClient';
import { persistedQueryOptions, queryClient } from '../../queryClient';
import {
  cleanText, extractLastFmImage, fetchDeezerApiSafe, fetchWithTimeout, getCatalogBaseUrl, normalizeSearchKey,
  type CatalogArtistDetails, type DeezerApiTrack, type LastFmImage,
} from '../core';

const log = createLogger('Catalog');
// Keep legacy cache keys so installed clients can reuse their artwork.
const artistImageLru = localStorageLru('sadda_artist_img_', { max: 300, ttlMs: 90 * 24 * 60 * 60 * 1000 });
const deezerPlaceholder = 'd41d8cd98f00b204e9800998ecf8427e';
const wikiApi = 'https://en.wikipedia.org/w/api.php';

export const fetchLastFmArtist = (artist: string) => lfmFetchRaw('artist.getinfo', { artist }, { timeoutMs: 12000 });
export const fetchLastFmTracks = (artist: string, limit: string) =>
  lfmFetchRaw('artist.gettoptracks', { artist, limit }, { timeoutMs: 12000 });

async function wikiSummary(name: string, init?: RequestInit): Promise<{ extract?: string; type?: string } | null> {
  const res = await fetchWithTimeout(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name)}`, init);
  return res.ok ? res.json() : null;
}

function usableWikiBio(data: Awaited<ReturnType<typeof wikiSummary>>): string {
  const text = data?.extract;
  return text && text.length > 30 && data.type !== 'disambiguation' && !text.includes('may refer to:') ? cleanText(text) : '';
}

/** Resolve a real biography without the catalog provider's placeholder copy. */
export async function fetchRealArtistBio(artistName: string): Promise<string> {
  const name = (artistName || '').trim();
  if (!name) return '';

  try {
    const bio = usableWikiBio(await wikiSummary(name, { headers: { Accept: 'application/json' } }));
    if (bio) return bio;
  } catch { /* Try the search endpoint for disambiguated artist pages. */ }

  try {
    const query = encodeURIComponent(`${name} musician`);
    const res = await fetchWithTimeout(`${wikiApi}?action=query&list=search&srsearch=${query}&utf8=&format=json&origin=*`);
    if (res.ok) {
      const data = await res.json();
      const title = data?.query?.search?.[0]?.title;
      if (title) {
        const bio = usableWikiBio(await wikiSummary(title));
        if (bio) return bio;
      }
    }
  } catch { /* Try Last.fm. */ }

  try {
    const { artist } = (await fetchLastFmArtist(name)) ?? {};
    const content = artist?.bio?.content || artist?.bio?.summary;
    if (content && content.length > 20) return cleanText(content);
  } catch { /* No biography available. */ }
  return '';
}

/** Try official artwork first; Last.fm also covers artists searched in Arabic. */
export async function resolveHighResArtistImage(artistName: string): Promise<string> {
  const name = artistName.trim();
  if (!name || !isLegitArtist(name)) return '';
  const key = name.toLowerCase();
  try {
    const cached = artistImageLru.get(key);
    if (cached && !cached.includes('unsplash') && !cached.includes('placeholder') && !cached.includes(deezerPlaceholder)) return cached;
  } catch (error) { log.warn('Reading artist image cache failed', error); }
  return queryClient.fetchQuery({
    queryKey: ['catalog', 'artwork', 'artist', key],
    queryFn: () => loadArtistImage(name, key),
    staleTime: ({ state }) => state.data ? CACHE_TTL.CATALOG_METADATA : 0,
  });
}

async function loadArtistImage(name: string, key: string): Promise<string> {
  const query = encodeURIComponent(name);
  const sources = [
    async () => {
      const res = await fetchDeezerApiSafe<{ data?: DeezerApiTrack[] }>(`/search/artist?q=${query}&limit=3`);
      if (!Array.isArray(res?.data)) return;
      const artist = res.data.find((item) => item.name?.toLowerCase() === key) || res.data[0];
      const image = artist?.picture_xl || artist?.picture_big || artist?.picture_medium;
      return image && !image.includes('default-artist') && !image.includes(deezerPlaceholder) ? image : undefined;
    },
    async () => {
      const res = await fetchWithTimeout(`https://itunes.apple.com/search?term=${query}&entity=song&limit=1`);
      if (res.ok) return (await res.json())?.results?.[0]?.artworkUrl100?.replace('100x100bb', '600x600bb');
    },
    async () => {
      const res = await fetchWithTimeout(`${wikiApi}?action=query&titles=${query}&prop=pageimages&format=json&pithumbsize=600&origin=*`);
      if (!res.ok) return;
      const pages = (await res.json())?.query?.pages as Record<string, { thumbnail?: { source?: string } }> | undefined;
      return Object.values(pages ?? {})[0]?.thumbnail?.source;
    },
    async () => extractLastFmImage((await fetchLastFmArtist(name))?.artist?.image),
    async () => {
      const res = await lfmFetchRaw('artist.gettopalbums', { artist: name, limit: '1' }, { timeoutMs: 12000 });
      return extractLastFmImage(res?.topalbums?.album?.[0]?.image);
    },
  ];
  for (const resolve of sources) {
    try {
      const image = await resolve();
      if (!image) continue;
      try { artistImageLru.set(key, image); } catch { /* Caching is optional. */ }
      return image;
    } catch { /* Try the next source. */ }
  }
  return '';
}

export interface LastFmTrack {
  name?: string;
  playcount?: string | number;
  duration?: string | number;
  image?: LastFmImage[];
  artist?: { name?: string };
}

export function lastFmTracks(data: { toptracks?: { track?: LastFmTrack[] } } | null): LastFmTrack[] {
  const tracks = data?.toptracks?.track;
  return Array.isArray(tracks) ? tracks : [];
}

export function lastFmTags(tags: { tag?: Array<{ name?: string }> } | undefined): string[] {
  return Array.isArray(tags?.tag) ? tags.tag.flatMap((tag) => tag?.name ? [tag.name] : []) : [];
}

const formatCount = (value?: string | number) => value ? Number(value).toLocaleString() : undefined;

type ArtistInfo = Pick<CatalogArtistDetails, 'bio' | 'tags' | 'listeners' | 'playcount' | 'similar'>;

async function fetchArtistInfo(name: string): Promise<ArtistInfo> {
  try {
    const res = await fetchWithTimeout(`${getCatalogBaseUrl()}/api/artists/${encodeURIComponent(name)}`);
    const data = res.ok ? await res.json() : null;
    if (data) {
      return {
        bio: cleanText(data.bio || ''), tags: data.tags || [], listeners: formatCount(data.listeners),
        playcount: formatCount(data.playcount), similar: [],
      };
    }
  } catch { /* Try Last.fm if the catalog is unavailable. */ }

  try {
    const artist = (await fetchLastFmArtist(name))?.artist;
    if (artist) {
      return {
        bio: cleanText(artist.bio?.content || artist.bio?.summary || ''), tags: lastFmTags(artist.tags),
        listeners: formatCount(artist.stats?.listeners), playcount: formatCount(artist.stats?.playcount),
        similar: Array.isArray(artist.similar?.artist)
          ? artist.similar.artist.flatMap(({ name }: { name?: string }) => name ? [{ name, image: '' }] : [])
          : [],
      };
    }
  } catch {
    const wiki = await wikiSummary(name).catch(() => null);
    return { bio: wiki?.extract || '', tags: [], similar: [] };
  }
  return { bio: '', tags: [], similar: [] };
}

async function fetchSummaryTracks(name: string, image: string): Promise<CatalogArtistDetails['topTracks']> {
  const lfm = lastFmTracks(await fetchLastFmTracks(name, '10').catch(() => null));
  if (lfm.length) {
    return lfm.filter(Boolean).map((track) => ({
      name: track.name || '', playcount: Number(track.playcount) > 0 ? formatCount(track.playcount) : undefined,
      image: extractLastFmImage(track.image) || image,
      duration: Number(track.duration) > 0 ? formatDuration(Number(track.duration)) : undefined,
    }));
  }
  const res = await fetchDeezerApiSafe<{ data?: DeezerApiTrack[] }>(`/search/track?q=artist:"${encodeURIComponent(name)}"&limit=8`).catch(() => null);
  return Array.isArray(res?.data) ? res.data.filter(Boolean).map((track) => ({
    name: track.title || '', playcount: Number(track.rank) > 0 ? formatCount(track.rank) : undefined,
    image: track.album?.cover_xl || track.album?.cover_medium || image, previewUrl: track.preview || '',
    duration: Number(track.duration) > 0 ? formatDuration(Number(track.duration)) : undefined,
  })) : [];
}

export function getCatalogArtistBio(artistName: string): Promise<CatalogArtistDetails> {
  const name = artistName.trim();
  const key = normalizeSearchKey(name);
  return queryClient.fetchQuery(persistedQueryOptions(
    ['catalog', 'artist-bio', key], `catalog_artist_bio_v1_${key}`,
    async () => {
      const image = await resolveHighResArtistImage(name);
      const info = await fetchArtistInfo(name);
      const topTracks = await fetchSummaryTracks(name, image);
      return { name, image, ...info, topTracks };
    },
    { staleTime: CACHE_TTL.CATALOG_METADATA },
  ));
}
