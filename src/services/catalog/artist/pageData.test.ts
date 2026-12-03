import { describe, expect, it } from 'bun:test';
import type { ArtistAlbumItem } from '../../../types';
import { buildArtistDiscography } from './discography';
import { artistIdentityMatches, emptyArtistPage } from './pageData';
import { buildPopularArtistTracks } from './popularTracks';

const artist = 'Björk';
const youtubeRelease = (id: string, name: string, releaseYear: string, type: ArtistAlbumItem['type'] = 'Album'): ArtistAlbumItem =>
  ({ id, name, releaseYear, type, artist, coverUrl: '' });

describe('artist discography', () => {
  it('keeps YouTube browse IDs for duplicates and sorts enriched releases newest first', () => {
    const debut = youtubeRelease('MPRE_debut', 'Debut', '1993');
    const out = buildArtistDiscography(artist, {
      youtube: { ...emptyArtistPage(artist).discography, albums: [debut] },
      deezerAlbums: [
        { id: 1, title: 'DEBUT!', artist: { name: artist }, release_date: '1993-07-05' },
        { id: 2, title: 'Post', artist: { name: artist }, release_date: '1995-06-13' },
        { id: 3, title: 'Tribute to Björk', artist: { name: 'Another Artist' } },
      ],
      itunesAlbums: [{ collectionId: 4, collectionName: 'Post', artistName: artist }],
    });
    expect(out.all.map((r) => r.id)).toEqual(['dz_alb_2', 'MPRE_debut']);
    expect(out.albums).toEqual(out.all);
    expect(out.popular).toEqual(out.all);
  });

  it('builds fallback releases in source order and categorizes track-derived releases', () => {
    const out = buildArtistDiscography(artist, {
      image: 'portrait.jpg',
      deezerAlbums: [{ id: 1, title: 'Debut', release_date: '1993', nb_tracks: 12 }],
      itunesAlbums: [{ collectionId: 2, collectionName: 'Post', releaseDate: '1995', trackCount: 11 }],
      itunesSongs: [{ trackId: 3, collectionName: 'Hyperballad - EP', trackName: 'Hyperballad' }],
      deezerTracks: [{ id: 4, title: 'Human Behaviour', album: { id: 1, title: 'Debut', nb_tracks: 12 } }, { id: 5, title: 'Jóga' }],
      catalogAlbums: [{ id: 'legacy', name: 'Post', artist, coverUrl: '' }],
    });
    expect(out.all.map((r) => r.id)).toEqual(['dz_alb_1', 'it_alb_2', 'it_sin_3', 'dz_sin_5']);
    expect(out.singles.map((r) => [r.type, r.coverUrl])).toEqual([['EP', 'portrait.jpg'], ['Single', 'portrait.jpg']]);
  });
});

describe('artist page data helpers', () => {
  it('enriches the Last.fm ranking and pads it with distinct Deezer tracks', () => {
    const tracks = buildPopularArtistTracks(artist, 'portrait.jpg', [
      { name: 'Human Behaviour', playcount: '30' },
      { name: 'human behaviour ' },
    ], [
      { id: 1, title: 'Human Behaviour', duration: 252, album: { title: 'Debut', cover_xl: 'debut.jpg' } },
      { id: 2, title: 'Jóga' },
    ]);
    expect(tracks).toHaveLength(2);
    expect(tracks[0]).toMatchObject({ t: 'Human Behaviour', d: '4:12', album: 'Debut', playedAt: '30 plays', coverUrl: 'debut.jpg' });
    expect(tracks[1]).toMatchObject({ id: 'dz_2', d: '--:--', coverUrl: 'portrait.jpg' });
  });

  it('rejects unrelated names but accepts normalized and cross-script matches', () => {
    expect(artistIdentityMatches('The Beatles', 'Beatles')).toBe(true);
    expect(artistIdentityMatches('فيروز', 'Fairuz')).toBe(true);
    expect(artistIdentityMatches('Björk', 'Portishead')).toBe(false);
  });
});
