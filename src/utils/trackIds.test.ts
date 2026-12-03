import { describe, it, expect } from 'bun:test';
import { localTrackId, platformTrackId, youTubeVideoIdFromTrackId } from './trackIds';

describe('platformTrackId', () => {
  it('prefixes a native id once', () => {
    expect(platformTrackId('sc', 12345)).toBe('sc_12345');
    expect(platformTrackId('yt', 'dQw4w9WgXcQ')).toBe('yt_dQw4w9WgXcQ');
  });

  it('does not double-prefix an id that already carries the prefix', () => {
    expect(platformTrackId('yt', 'yt_dQw4w9WgXcQ')).toBe('yt_dQw4w9WgXcQ');
  });

  it('is deterministic: the same native id always gives the same track id', () => {
    expect(platformTrackId('dz', '3135556')).toBe(platformTrackId('dz', 3135556));
  });

  it('returns undefined when there is no native id (never index/time based)', () => {
    expect(platformTrackId('sc', undefined)).toBeUndefined();
    expect(platformTrackId('sc', '')).toBeUndefined();
    expect(platformTrackId('sc', '  ')).toBeUndefined();
    expect(platformTrackId('sc', 0)).toBeUndefined();
  });
});

describe('youTubeVideoIdFromTrackId', () => {
  it('reads a clean yt_ id', () => {
    expect(youTubeVideoIdFromTrackId('yt_dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
  });

  it('keeps underscores and dashes that belong to the video id', () => {
    expect(youTubeVideoIdFromTrackId('yt_a_b-c_d-e_f')).toBe('a_b-c_d-e_f');
  });

  it('recovers the video id from legacy `yt_<vid>_<timestamp>` ids', () => {
    expect(youTubeVideoIdFromTrackId('yt_dQw4w9WgXcQ_1732700000000')).toBe('dQw4w9WgXcQ');
  });

  it('recovers the video id from legacy `yt_<vid>_<index>_<timestamp>` ids', () => {
    expect(youTubeVideoIdFromTrackId('yt_dQw4w9WgXcQ_7_1732700000000')).toBe('dQw4w9WgXcQ');
    expect(youTubeVideoIdFromTrackId('yt_a_b-c_d-e_f_12_1732700000000')).toBe('a_b-c_d-e_f');
  });

  it('returns null for legacy ids that never had a video id', () => {
    expect(youTubeVideoIdFromTrackId('yt_3_1732700000000_ab12')).toBeNull();
    expect(youTubeVideoIdFromTrackId('yt_1732700000000')).toBeNull();
  });

  it('returns null for non-YouTube ids', () => {
    expect(youTubeVideoIdFromTrackId('sc_123')).toBeNull();
    expect(youTubeVideoIdFromTrackId(undefined)).toBeNull();
  });
});

describe('localTrackId', () => {
  it('uses the file path, matching the Rust local scanner', () => {
    expect(localTrackId('C:\\Music\\a.flac')).toBe('C:\\Music\\a.flac');
    expect(localTrackId('/home/u/a.mp3')).toBe('/home/u/a.mp3');
  });

  it('turns a file:// URI into the same path', () => {
    expect(localTrackId('file:///home/u/My%20Song.mp3')).toBe('/home/u/My Song.mp3');
    expect(localTrackId('file:///C:/Music/a.flac')).toBe('C:/Music/a.flac');
  });

  it('is the same for the same file on every call', () => {
    expect(localTrackId('/x/y.mp3')).toBe(localTrackId('/x/y.mp3'));
  });
});
