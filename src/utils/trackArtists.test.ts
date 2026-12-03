import { describe, expect, it } from 'bun:test';
import type { Track } from '../types';
import { albumTargetFromTrack, artistIdForName, pickTrackArtist } from './trackArtists';

const collab: Track = {
  id: 'yt_abcdefghijk',
  t: 'One Kiss',
  a: 'Calvin Harris, Dua Lipa',
  artistId: 'UCcalvin',
  artists: ['Calvin Harris', 'Dua Lipa'],
  artistIds: ['UCcalvin', 'UCdua'],
  album: 'One Kiss',
  albumId: 'MPREb_onekiss',
};

describe('trackArtists', () => {
  it('a click on the whole credit keeps the primary artist', () => {
    expect(pickTrackArtist(collab, 'Calvin Harris, Dua Lipa')).toBeNull();
    expect(artistIdForName(collab, 'Calvin Harris, Dua Lipa')).toBe('UCcalvin');
  });

  it('a click on a featured name opens that artist by its own id', () => {
    expect(pickTrackArtist(collab, 'dua lipa')).toEqual({ name: 'Dua Lipa', id: 'UCdua' });
  });

  it('never attaches another artist id to an unlinked name', () => {
    expect(pickTrackArtist(collab, 'Someone Else')).toEqual({ name: 'Someone Else' });
  });

  it('album targets carry the album id', () => {
    expect(albumTargetFromTrack(collab)).toEqual({
      id: 'MPREb_onekiss',
      artist: 'Calvin Harris, Dua Lipa',
      album: 'One Kiss',
    });
  });
});
