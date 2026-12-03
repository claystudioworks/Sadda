import { describe, it, expect } from 'bun:test';
import { cleanAlbumName, isPlaceholderAlbum } from './albumName';

describe('cleanAlbumName', () => {
  it('keeps a real album name, trimmed', () => {
    expect(cleanAlbumName('  Abbey Road ')).toBe('Abbey Road');
  });

  it('keeps a self-titled single (album equal to track title is real on most catalogs)', () => {
    expect(cleanAlbumName('Blinding Lights', { trackTitle: 'Blinding Lights' })).toBe('Blinding Lights');
  });

  it('keeps real albums that merely contain a placeholder word', () => {
    expect(cleanAlbumName('Playlist: The Very Best of Journey')).toBe('Playlist: The Very Best of Journey');
    expect(cleanAlbumName('Radio Gaga Sessions')).toBe('Radio Gaga Sessions');
  });

  it.each([
    [undefined], [null], [''], ['   '],
    ['Single'], ['singles'], ['YouTube'], ['YouTube Playlist'], ['SoundCloud'],
    ['SoundCloud Single'], ['SoundCloud Radio'], ['SoundCloud Playlist'], ['Radio'],
    ['Trending'], ['Unknown Album'], ['unknown'], ['sadda'],
  ])('drops placeholder %s', (raw) => {
    expect(cleanAlbumName(raw)).toBeUndefined();
  });

  it.each([['2024'], ['1999'], ['3:42'], ['1:02:33'], ['1.2M views'], ['345K plays'], ['12 songs']])(
    'drops subtitle noise %s that is not an album',
    (raw) => {
      expect(cleanAlbumName(raw)).toBeUndefined();
    },
  );

  it('drops a value that is really the genre', () => {
    expect(cleanAlbumName('Hip-hop & Rap', { genre: 'hip-hop & rap' })).toBeUndefined();
  });

  it('drops a value that is really the containing playlist title', () => {
    expect(cleanAlbumName('My Gym Mix', { playlistTitle: 'my gym mix' })).toBeUndefined();
  });

  it('keeps the playlist title when the playlist IS the album', () => {
    expect(cleanAlbumName('Thriller', { playlistTitle: 'Thriller', playlistIsAlbum: true })).toBe('Thriller');
  });
});

describe('isPlaceholderAlbum', () => {
  it('is the negation of a usable album name', () => {
    expect(isPlaceholderAlbum('Single')).toBe(true);
    expect(isPlaceholderAlbum('2019')).toBe(true);
    expect(isPlaceholderAlbum('Abbey Road')).toBe(false);
  });
});
