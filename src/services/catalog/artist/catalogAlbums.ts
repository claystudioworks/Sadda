import { lfmFetchRaw } from '../../lastfmClient';
import { extractLastFmImage, fetchDeezerApiSafe, fetchWithTimeout, getCatalogBaseUrl } from '../core';
import type { CatalogAlbumItem, DeezerApiTrack, LastFmImage } from '../core';
import type { ITunesRelease } from './discography';

export const fetchDeezerArtistAlbums = (query: string, limit: number) =>
  fetchDeezerApiSafe<{ data?: DeezerApiTrack[] }>(`/search/album?q=artist:"${query}"&limit=${limit}`);

export async function fetchITunesReleases(query: string, entity: 'album' | 'song', limit: number): Promise<ITunesRelease[]> {
  const res = await fetchWithTimeout(`https://itunes.apple.com/search?term=${query}&entity=${entity}&limit=${limit}`);
  const data = res.ok ? await res.json() : null;
  return Array.isArray(data?.results) ? data.results : [];
}

interface CatalogAlbumRow {
  id?: number | string;
  name?: string;
  image?: string;
  playcount?: string | number;
}

export async function getCatalogArtistAlbums(artistName: string): Promise<CatalogAlbumItem[]> {
  const artist = artistName.trim();
  const query = encodeURIComponent(artist);
  const albums: CatalogAlbumItem[] = [];
  const seen = new Set<string>();
  const add = (album: CatalogAlbumItem) => {
    const key = album.name.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    albums.push(album);
  };

  try {
    const res = await fetchWithTimeout(`${getCatalogBaseUrl()}/api/artists/${query}/albums`);
    const data = res.ok ? await res.json() : null;
    if (Array.isArray(data)) {
      for (const row of data as CatalogAlbumRow[]) {
        if (!row?.name) continue;
        add({ id: String(row.id ?? row.name), name: row.name, artist, coverUrl: row.image || '',
          playcount: row.playcount ? Number(row.playcount).toLocaleString() : 'Top Album' });
      }
      if (albums.length >= 6) return albums;
    }
  } catch { /* Continue with public catalogs. */ }

  const [deezer, itunes] = await Promise.all([
    fetchDeezerArtistAlbums(query, 12).catch(() => null),
    fetchITunesReleases(query, 'album', 12).catch(() => []),
  ]);
  if (Array.isArray(deezer?.data)) {
    for (const row of deezer.data) {
      if (!row?.title) continue;
      add({
        id: `dz_alb_${row.id}`, name: row.title, artist: row.artist?.name || artist,
        coverUrl: row.cover_xl || row.cover_big || row.cover_medium || row.cover || '',
        releaseDate: row.release_date || undefined, trackCount: row.nb_tracks || 10, playcount: 'Featured Album',
      });
    }
  }
  for (const row of itunes) {
    if (!row?.collectionName) continue;
    add({
      id: `it_alb_${row.collectionId}`, name: row.collectionName, artist: row.artistName || artist,
      coverUrl: (row.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      releaseDate: row.releaseDate?.slice(0, 4), trackCount: row.trackCount || 10,
    });
  }
  if (albums.length) return albums;

  try {
    const data = await lfmFetchRaw('artist.gettopalbums', { artist, limit: '8' }, { timeoutMs: 12000 });
    if (Array.isArray(data?.topalbums?.album)) {
      for (const row of data.topalbums.album as Array<Omit<CatalogAlbumRow, 'image'> & { image?: LastFmImage[] }>) {
        if (!row?.name) continue;
        add({ id: `lfm_${row.name}`, name: row.name, artist, coverUrl: extractLastFmImage(row.image),
          playcount: row.playcount ? Number(row.playcount).toLocaleString() : undefined });
      }
    }
  } catch { /* No more album sources. */ }
  return albums;
}
