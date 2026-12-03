import type { ArtistAlbumItem, ArtistPageData } from '../../../types';
import { isLegitArtistAlbum } from '../../../utils/artistFilter';
import { normalizeSearchKey, type CatalogAlbumItem, type DeezerApiTrack } from '../core';

export interface ITunesRelease {
  collectionId?: number | string;
  collectionName?: string;
  artistName?: string;
  artworkUrl100?: string;
  releaseDate?: string;
  trackCount?: number;
  trackName?: string;
  trackId?: number | string;
}

type Discography = ArtistPageData['discography'];

const year = (date?: string) => date ? date.slice(0, 4) : undefined;
const itunesCover = (item: ITunesRelease) => item.artworkUrl100?.replace('100x100bb', '600x600bb');
const deezerCover = (item?: DeezerApiTrack) => item?.cover_xl || item?.cover_big || item?.cover_medium;
const releaseType = (count: number, single = false) => single || count <= 3 ? 'Single' : count <= 5 ? 'EP' : 'Album';

function fromDeezerAlbum(item: DeezerApiTrack, artist: string): ArtistAlbumItem {
  const trackCount = Number(item.nb_tracks || 10);
  return {
    id: `dz_alb_${item.id}`,
    name: String(item.title || '').trim(),
    artist: item.artist?.name || artist,
    coverUrl: deezerCover(item) || '',
    releaseYear: year(item.release_date),
    type: releaseType(trackCount, item.record_type === 'single'),
    trackCount,
  };
}

function fromITunesAlbum(item: ITunesRelease, artist: string): ArtistAlbumItem {
  const trackCount = Number(item.trackCount || 10);
  return {
    id: `it_alb_${item.collectionId}`,
    name: String(item.collectionName || '').trim(),
    artist: item.artistName || artist,
    coverUrl: itunesCover(item) || '',
    releaseYear: year(item.releaseDate),
    type: releaseType(trackCount),
    trackCount,
  };
}

function isAlbumCollection(title: string, count?: number) {
  return !!title && title !== 'single' && title !== 'singles' &&
    !title.endsWith('- single') && !title.endsWith(' - ep') &&
    (!count || Number(count) > 3);
}

function fromITunesSong(item: ITunesRelease, artist: string, image: string): ArtistAlbumItem {
  const track = String(item.trackName || '').trim();
  const collection = String(item.collectionName || '').trim();
  const title = collection.toLowerCase();
  const album = isAlbumCollection(title, item.trackCount);
  return {
    id: album ? `it_alb_${item.collectionId || normalizeSearchKey(collection)}`
      : `it_sin_${item.trackId || normalizeSearchKey(track)}`,
    name: collection || track,
    artist: item.artistName || artist,
    coverUrl: itunesCover(item) || image,
    releaseYear: year(item.releaseDate),
    type: album ? 'Album' : title.includes('ep') ? 'EP' : 'Single',
    trackCount: album ? Number(item.trackCount || 10) : 1,
    playcount: album ? undefined : 'Single Track',
  };
}

function fromDeezerTrack(item: DeezerApiTrack, artist: string, image: string): ArtistAlbumItem {
  const track = String(item.title || '').trim();
  const collection = String(item.album?.title || '').trim();
  const title = collection.toLowerCase();
  const album = item.album?.record_type !== 'single' && isAlbumCollection(title, item.album?.nb_tracks);
  return {
    id: album ? `dz_alb_${item.album?.id || normalizeSearchKey(collection)}`
      : `dz_sin_${item.id || normalizeSearchKey(track)}`,
    name: collection || track,
    artist: item.artist?.name || artist,
    coverUrl: deezerCover(item.album) || image,
    releaseYear: year(item.album?.release_date),
    type: album ? 'Album' : title.includes('ep') || item.album?.record_type === 'ep' ? 'EP' : 'Single',
    trackCount: album ? Number(item.album?.nb_tracks || 10) : 1,
    playcount: album ? 'Popular Album' : 'Popular Single',
  };
}

interface ReleaseSources {
  youtube?: Discography;
  deezerAlbums?: DeezerApiTrack[];
  itunesAlbums?: ITunesRelease[];
  itunesSongs?: ITunesRelease[];
  deezerTracks?: DeezerApiTrack[];
  catalogAlbums?: CatalogAlbumItem[];
  image?: string;
}

/** First source wins on duplicate titles. Keep YouTube's browse IDs when available. */
export function buildArtistDiscography(artist: string, sources: ReleaseSources = {}): Discography {
  const { youtube, image = '' } = sources;
  const all: ArtistAlbumItem[] = [];
  const seen = new Set<string>();
  const add = (item: ArtistAlbumItem) => {
    if (!item || !isLegitArtistAlbum(item.name, item.artist, artist)) return;
    const key = item.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!key || seen.has(key)) return;
    seen.add(key);
    all.push({ ...item, artist });
  };

  const ytReleases = youtube?.all?.length ? youtube.all : [...(youtube?.albums ?? []), ...(youtube?.singles ?? [])];
  ytReleases.forEach(add);
  for (const item of sources.deezerAlbums ?? []) if (item) add(fromDeezerAlbum(item, artist));
  for (const item of sources.itunesAlbums ?? []) if (item) add(fromITunesAlbum(item, artist));
  for (const item of sources.itunesSongs ?? []) if (item) add(fromITunesSong(item, artist, image));
  for (const item of sources.deezerTracks ?? []) if (item) add(fromDeezerTrack(item, artist, image));
  for (const item of sources.catalogAlbums ?? []) {
    const { id, name, coverUrl, trackCount, playcount } = item;
    add({ id, name, artist: item.artist || artist, coverUrl, type: 'Album', trackCount: trackCount || 10, playcount });
  }
  if (youtube) all.sort((a, b) => parseInt(b.releaseYear || '0', 10) - parseInt(a.releaseYear || '0', 10));

  const albums = all.filter((r) => r.type === 'Album' || r.type === 'Compilation');
  const singles = all.filter((r) => r.type === 'Single' || r.type === 'EP');
  return {
    all, popular: all.slice(0, 12),
    albums: albums.length ? albums : (youtube?.albums ?? []),
    singles: singles.length ? singles : (youtube?.singles ?? []),
  };
}
