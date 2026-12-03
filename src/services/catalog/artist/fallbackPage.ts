import type { ArtistPageData } from '../../../types';
import { createLogger } from '../../../utils/logger';
import { cleanText, extractLastFmImage, fetchDeezerApiSafe, withTimeout, type DeezerApiTrack, type LastFmImage } from '../core';
import { fetchDeezerArtistAlbums, fetchITunesReleases, getCatalogArtistAlbums } from './catalogAlbums';
import { buildArtistDiscography } from './discography';
import { fetchLastFmArtist, fetchLastFmTracks, lastFmTags, lastFmTracks, resolveHighResArtistImage } from './metadata';
import { emptyArtistPage } from './pageData';
import { buildPopularArtistTracks } from './popularTracks';
import { searchSoundCloudArtistTracks, trySoundCloudCreator } from './soundcloud';

const log = createLogger('Catalog');
const value = <T>(result: PromiseSettledResult<T>) => result.status === 'fulfilled' ? result.value : null;
const deezerRows = (result: { data?: DeezerApiTrack[] } | null) => Array.isArray(result?.data) ? result.data : [];

export async function fetchFallbackArtistPage(name: string, initialAvatar: string): Promise<ArtistPageData> {
  log.info('Fetching artist page from multi-source engines', { artist: name });
  const query = encodeURIComponent(name);
  const [info, trackInfo, catalogAlbums, deezerArtist, deezerTracks, deezerAlbums, itunesAlbums, itunesSongs] = await Promise.allSettled([
    fetchLastFmArtist(name).catch(() => null),
    fetchLastFmTracks(name, '25'),
    withTimeout(getCatalogArtistAlbums(name), 15000),
    withTimeout(fetchDeezerApiSafe<{ data?: DeezerApiTrack[] }>(`/search/artist?q=${query}&limit=1`), 15000),
    withTimeout(fetchDeezerApiSafe<{ data?: DeezerApiTrack[] }>(`/search/track?q=artist:"${query}"&limit=25`), 15000),
    withTimeout(fetchDeezerArtistAlbums(query, 100), 15000),
    fetchITunesReleases(query, 'album', 100),
    fetchITunesReleases(query, 'song', 50),
  ]);

  const artist = value(info)?.artist;
  const monthlyListeners = artist?.stats?.listeners ? `${Number(artist.stats.listeners).toLocaleString()} listeners` : '';
  const playcount = artist?.stats?.playcount ? Number(artist.stats.playcount).toLocaleString() : '';
  const bio = cleanText(artist?.bio?.content || artist?.bio?.summary || '');
  const tags = Array.isArray(artist?.tags?.tag) ? lastFmTags(artist.tags) : ['Electronic', 'Alternative', 'Indie'];
  const similarArtists: ArtistPageData['similarArtists'] = [];
  if (Array.isArray(artist?.similar?.artist)) {
    for (const item of artist.similar.artist as Array<{ name?: string; image?: LastFmImage[] }>) {
      if (!item?.name) continue;
      similarArtists.push({ id: `sim_${item.name}`, name: item.name, image: extractLastFmImage(item.image),
        listeners: `${monthlyListeners.split(' ')[0]} listeners` });
    }
  }

  const match = deezerRows(value(deezerArtist)).find((item) => item?.name?.trim().toLowerCase() === name.toLowerCase());
  let image = match?.picture_xl || match?.picture_big || initialAvatar;
  const tracks = deezerRows(value(deezerTracks));
  let popularTracks = buildPopularArtistTracks(name, image, lastFmTracks(value(trackInfo)), tracks);
  image ||= popularTracks[0]?.coverUrl || '';
  const discography = buildArtistDiscography(name, {
    image,
    deezerAlbums: deezerRows(value(deezerAlbums)),
    itunesAlbums: value(itunesAlbums) ?? [],
    itunesSongs: value(itunesSongs) ?? [],
    deezerTracks: tracks,
    catalogAlbums: value(catalogAlbums) ?? [],
  });

  if (!popularTracks.length && !discography.all.length) {
    const creator = await trySoundCloudCreator(name);
    if (creator) return creator;
    popularTracks = (await searchSoundCloudArtistTracks(name)).slice(0, 15);
    image ||= popularTracks[0]?.coverUrl || '';
  }

  const artistPlaylists = popularTracks.length ? [{
    id: `pl_this_is_${name.toLowerCase().replace(/[^a-z0-9]/g, '_')}`,
    title: `This Is ${name}`, subtitle: `The essential tracks by ${name}.`, coverUrl: image,
    tracks: popularTracks.slice(0, 20),
  }] : [];

  const usableImage = (url: string) => url && !url.includes('unsplash') && !url.includes('placeholder');
  await Promise.allSettled(similarArtists.slice(0, 10).map(async (item) => {
    if (usableImage(item.image)) return;
    const image = await resolveHighResArtistImage(item.name);
    if (usableImage(image)) item.image = image;
  }));

  return {
    ...emptyArtistPage(name), bio, monthlyListeners, playcount,
    verified: info.status === 'fulfilled' || deezerArtist.status === 'fulfilled',
    headerImage: image, avatarImage: image, tags: tags.length ? tags : ['Music'],
    popularTracks, discography, artistPlaylists, similarArtists,
  };
}
