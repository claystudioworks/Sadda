import { describe, expect, it } from 'bun:test';
import { APPLE_SUGGESTIONS_DEFAULTS, appleArtwork, appleSongTrack, flattenAppleQuery } from './appleMusicCatalog';
import { getSourceBadgeLabel, getTrackExternalUrl, isAudioPreviewUrl } from '../utils/trackSource';

describe('Apple Music catalog tracks', () => {
  it('passes nested catalog options through to Apple query parameters', () => {
    expect(flattenAppleQuery({
      term: 'Björk',
      types: ['songs', 'albums'],
      fields: { songs: ['name', 'artistName'] },
      art: { 'music-videos': { url: 'c' } },
    })).toEqual({
      term: 'Björk',
      types: 'songs,albums',
      'fields[songs]': 'name,artistName',
      'art[music-videos:url]': 'c',
    });
  });
  it('supplies the parameters required by Apple search suggestions', () => {
    const query = flattenAppleQuery({ ...APPLE_SUGGESTIONS_DEFAULTS, term: 'Bjork' });
    expect(query.types).toContain('songs');
    expect(query.kinds).toBe('terms,topResults');
    expect(query['limit[results:terms]']).toBe('5');
    expect(query['format[resources]']).toBe('map');
  });
  it('keeps official catalog identity and preview metadata', () => {
    const item = {
      id: '1468058165',
      type: 'songs',
      attributes: {
        name: 'Song',
        artistName: 'Artist',
        albumName: 'Album',
        durationInMillis: 187000,
        artwork: { url: 'https://example.test/{w}x{h}.jpg' },
        previews: [{ url: 'https://audio-ssl.itunes.apple.com/preview.m4a' }],
      },
    };
    const track = appleSongTrack(item);
    expect(track).toMatchObject({ id: 'apple_1468058165', t: 'Song', a: 'Artist', album: 'Album', d: '3:07', durationSec: 187 });
    expect(appleArtwork(item)).toBe('https://example.test/600x600.jpg');
    expect(getSourceBadgeLabel(track)).toBe('Apple Music');
    expect(getTrackExternalUrl(track)).toBe('https://music.apple.com/song/1468058165');
    expect(isAudioPreviewUrl(track.audioUrl)).toBe(true);
  });
});
