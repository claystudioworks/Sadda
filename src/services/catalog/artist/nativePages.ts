import type { ArtistAlbumItem, ArtistPageData } from '../../../types';
import { isArtistStrictMatch } from '../../../utils/artistFilter';
import { createLogger } from '../../../utils/logger';
import { TauriBackendService } from '../../../utils/tauriBackend';
import { cleanText, withTimeout } from '../core';
import type { AppleView } from '../../appleMusicCatalog';
import { fetchDeezerArtistAlbums, fetchITunesReleases } from './catalogAlbums';
import { buildArtistDiscography } from './discography';
import { fetchLastFmArtist, fetchLastFmTracks, fetchRealArtistBio, lastFmTags, lastFmTracks } from './metadata';
import { artistIdentityMatches, emptyArtistPage } from './pageData';

const log = createLogger('Catalog');

export async function fetchAppleArtistPage(targetId: string, name: string, avatar: string): Promise<ArtistPageData> {
  const id = targetId.slice('apple_artist_'.length);
  const { AppleMusicCatalog, appleArtwork, appleSongTrack } = await import('../../appleMusicCatalog');
  const view = (kind: AppleView<'artists'>, limit: number) =>
    AppleMusicCatalog.view('artists', id, kind, { limit }).catch(() => ({ data: [] }));
  const [artist, topSongs, albums, singles, similar, playlists] = await Promise.all([
    AppleMusicCatalog.get('artists', id), view('top-songs', 25), view('full-albums', 25),
    view('singles', 25), view('similar-artists', 20), view('featured-playlists', 20),
  ]);
  const details = artist.data[0];
  const toAlbum = (item: typeof albums.data[number]): ArtistAlbumItem => ({
    id: `apple_album_${item.id}`,
    name: item.attributes?.name || '',
    artist: item.attributes?.artistName || name,
    coverUrl: appleArtwork(item),
    releaseYear: typeof item.attributes?.releaseDate === 'string' ? item.attributes.releaseDate.slice(0, 4) : undefined,
  });
  const albumItems = albums.data.map(toAlbum);
  const singleItems = singles.data.map(toAlbum);
  const notes = details?.attributes?.editorialNotes as { standard?: string } | null | undefined;
  return {
    ...emptyArtistPage(details?.attributes?.name || name),
    id: targetId,
    bio: String(notes?.standard || ''),
    verified: true,
    headerImage: appleArtwork(details, 1000) || avatar,
    avatarImage: appleArtwork(details) || avatar,
    tags: Array.isArray(details?.attributes?.genreNames) ? details.attributes.genreNames as string[] : [],
    popularTracks: topSongs.data.filter((item) => item.type === 'songs').map(appleSongTrack),
    discography: { all: [...albumItems, ...singleItems], popular: albumItems, albums: albumItems, singles: singleItems },
    artistPlaylists: playlists.data.map((item) => ({
      id: `apple_playlist_${item.id}`, title: item.attributes?.name || '', subtitle: name, coverUrl: appleArtwork(item),
    })),
    similarArtists: similar.data.map((item) => ({
      id: `apple_artist_${item.id}`, name: item.attributes?.name || '', image: appleArtwork(item),
    })),
  };
}

export async function fetchSpotifyArtistPage(name: string, targetId: string | undefined, avatar: string): Promise<ArtistPageData | null> {
  const input = targetId?.startsWith('sp_') ? targetId.slice(3) : name;
  const page = await withTimeout(TauriBackendService.fetchSpotifyArtist(input), 8000);
  if (page && !targetId && !artistIdentityMatches(name, page.name || '')) {
    log.warn('[ArtistPage] Spotify name mismatch', { requested: name, got: page.name });
    return null;
  }
  if (!page?.popularTracks?.length) return null;

  const resolvedName = page.name || name;
  if (!page.bio?.trim() || page.bio.startsWith('Official Spotify Artist')) {
    page.bio = await fetchRealArtistBio(resolvedName);
  }
  if (!page.tags?.length) {
    const info = await fetchLastFmArtist(resolvedName).catch(() => null);
    if (Array.isArray(info?.artist?.tags?.tag)) page.tags = lastFmTags(info.artist.tags);
  }
  if (avatar && !page.avatarImage) page.avatarImage = avatar;
  return page;
}

export async function fetchYouTubeArtistPage(name: string, channelId: string | null, avatar: string): Promise<ArtistPageData | null> {
  const query = encodeURIComponent(name);
  const [page, info, trackInfo, deezer, itunes] = await Promise.all([
    withTimeout(TauriBackendService.fetchArtistPage(channelId || name), 25000),
    withTimeout(fetchLastFmArtist(name).catch(() => null), 12000),
    withTimeout(fetchLastFmTracks(name, '25').catch(() => null), 12000),
    withTimeout(fetchDeezerArtistAlbums(query, 100).catch(() => null), 15000),
    withTimeout(fetchITunesReleases(query, 'album', 100).catch(() => []), 12000),
  ]);
  if (!page?.popularTracks?.length || (!channelId && !artistIdentityMatches(name, page.name || name))) return null;

  const artist = info?.artist;
  if (!page.monthlyListeners?.trim() && artist?.stats?.listeners) {
    page.monthlyListeners = `${Number(artist.stats.listeners).toLocaleString()} listeners`;
  }
  if (artist?.stats?.playcount) page.playcount = Number(artist.stats.playcount).toLocaleString();
  if (artist?.bio?.content || artist?.bio?.summary) page.bio = cleanText(artist.bio.content || artist.bio.summary);
  if (!page.bio?.trim() || page.bio.startsWith('Explore the discography')) {
    page.bio = await fetchRealArtistBio(name) || page.bio;
  }
  if (Array.isArray(artist?.tags?.tag)) page.tags = lastFmTags(artist.tags);
  if (avatar && (!page.avatarImage || page.avatarImage.includes('default'))) {
    page.avatarImage = avatar;
    if (!page.headerImage) page.headerImage = avatar;
  }

  const trackPlays = new Map<string, number>();
  for (const track of lastFmTracks(trackInfo)) {
    if (track?.name && track.playcount) trackPlays.set(track.name.trim().toLowerCase(), Number(track.playcount));
  }
  const lowerName = name.toLowerCase();
  page.popularTracks = page.popularTracks
    .filter((track) => isArtistStrictMatch(track.a, name) || track.t.toLowerCase().includes(lowerName))
    .map((track) => {
      const count = trackPlays.get(track.t.trim().toLowerCase());
      return { ...track, a: track.a || name, playedAt: track.playedAt || (count && count > 0 ? `${count.toLocaleString()} plays` : undefined) };
    });
  page.discography = buildArtistDiscography(name, {
    youtube: page.discography ?? emptyArtistPage(name).discography,
    deezerAlbums: Array.isArray(deezer?.data) ? deezer.data : [],
    itunesAlbums: itunes ?? [],
  });
  return page;
}
