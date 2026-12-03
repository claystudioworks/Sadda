import { describe, expect, it } from 'bun:test';
import { isYtmListId, isYtmPlaylistId, stripVlPrefix } from './ytmIds';

describe('isYtmPlaylistId', () => {
  it('detects playlist-style browse ids', () => {
    expect(isYtmPlaylistId('VLRDCLAK5uy_nU2abc')).toBe(true);
    expect(isYtmPlaylistId('RDCLAK5uy_nU2abc')).toBe(true);
    expect(isYtmPlaylistId('PLabc123')).toBe(true);
    expect(isYtmPlaylistId('https://music.youtube.com/playlist?list=RDCLAK5uy_x')).toBe(true);
  });

  it('rejects real album ids', () => {
    expect(isYtmPlaylistId('MPREb_abc123')).toBe(false);
    expect(isYtmPlaylistId('OLAKabc123')).toBe(false);
    expect(isYtmPlaylistId('OLAK5uy_abc')).toBe(false);
    expect(isYtmPlaylistId('sp_alb_123')).toBe(false);
    expect(isYtmPlaylistId('dz_alb_456')).toBe(false);
  });

  it('rejects empty input', () => {
    expect(isYtmPlaylistId(null)).toBe(false);
    expect(isYtmPlaylistId(undefined)).toBe(false);
    expect(isYtmPlaylistId('')).toBe(false);
    expect(isYtmPlaylistId('   ')).toBe(false);
  });
});

describe('isYtmListId', () => {
  it('accepts playlists and album audio playlists', () => {
    expect(isYtmListId('PLabc123')).toBe(true);
    expect(isYtmListId('OLAK5uy_abc')).toBe(true);
    expect(isYtmListId('https://music.youtube.com/playlist?list=OLAK5uy_x')).toBe(true);
  });

  it('rejects album browse ids and empty input', () => {
    expect(isYtmListId('MPREb_abc123')).toBe(false);
    expect(isYtmListId('OLAKabc123')).toBe(false);
    expect(isYtmListId('')).toBe(false);
  });
});

describe('stripVlPrefix', () => {
  it('strips a leading VL only', () => {
    expect(stripVlPrefix('VLRDCLAK5uy_x')).toBe('RDCLAK5uy_x');
    expect(stripVlPrefix('RDCLAK5uy_x')).toBe('RDCLAK5uy_x');
    expect(stripVlPrefix('')).toBe('');
  });
});
