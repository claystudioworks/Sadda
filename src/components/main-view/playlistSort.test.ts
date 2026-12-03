import { describe, it, expect } from 'bun:test';
import type { Track } from '../../types';
import { sortAndFilterTracks } from './playlistSort';

const t = (id: string, title: string, artist: string, durationSec?: number): Track => ({ id, t: title, a: artist, durationSec });
const list = [t('1', 'Charlie', 'Zed', 200), t('2', 'alpha', 'Yan', 100), t('3', 'Bravo', 'Xu', 300)];

describe('sortAndFilterTracks', () => {
  it('custom order is identity with identity source indices', () => {
    const r = sortAndFilterTracks(list, '', 'custom', 'asc');
    expect(r.tracks).toEqual(list);
    expect(r.sourceIndices).toEqual([0, 1, 2]);
  });

  it('sorts case-insensitively and maps rows back to stored indices', () => {
    const r = sortAndFilterTracks(list, '', 'title', 'asc');
    expect(r.tracks.map((x) => x.id)).toEqual(['2', '3', '1']);
    expect(r.sourceIndices).toEqual([1, 2, 0]);
  });

  it('descending numeric sort', () => {
    const r = sortAndFilterTracks(list, '', 'duration', 'desc');
    expect(r.tracks.map((x) => x.id)).toEqual(['3', '1', '2']);
  });

  it('filters by title/artist and keeps stored indices (remove targets the right track)', () => {
    const r = sortAndFilterTracks(list, 'xu', 'custom', 'asc');
    expect(r.tracks.map((x) => x.id)).toEqual(['3']);
    expect(r.sourceIndices).toEqual([2]);
  });
});
