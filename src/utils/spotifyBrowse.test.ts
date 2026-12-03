import { describe, expect, it } from 'bun:test';
import { parseSpotifyBrowseLink } from './spotifyBrowse';

describe('parseSpotifyBrowseLink', () => {
  it('recognizes shared profile URLs and Spotify user URIs', () => {
    expect(parseSpotifyBrowseLink('https://open.spotify.com/intl-de/user/listener%3Aone?si=abc'))
      .toEqual({ kind: 'user', id: 'listener:one' });
    expect(parseSpotifyBrowseLink('spotify:user:listener-one'))
      .toEqual({ kind: 'user', id: 'listener-one' });
  });

  it('recognizes Blend playlist URLs without handling album or artist links', () => {
    expect(parseSpotifyBrowseLink('https://open.spotify.com/playlist/1111111111111111111111?si=abc'))
      .toEqual({ kind: 'playlist', id: '1111111111111111111111' });
    expect(parseSpotifyBrowseLink('spotify:album:1111111111111111111111')).toBeNull();
    expect(parseSpotifyBrowseLink('https://open.spotify.com/artist/1111111111111111111111')).toBeNull();
  });

  it('rejects off-site URLs and malformed identifiers', () => {
    expect(parseSpotifyBrowseLink('https://other.example/user/listener-one')).toBeNull();
    expect(parseSpotifyBrowseLink('https://open.spotify.com/user/bad%2Fid')).toBeNull();
    expect(parseSpotifyBrowseLink('https://open.spotify.com/user/bad%00id')).toBeNull();
    expect(parseSpotifyBrowseLink('spotify:playlist:short')).toBeNull();
  });
});
