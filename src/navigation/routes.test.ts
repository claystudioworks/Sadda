import { describe, expect, it } from 'bun:test';
import {
  isNavView,
  isValidEntry,
  sanitizeHistory,
  sanitizeViewName,
  windowHistoryForPersist,
  NAV_PERSIST_LIMIT,
  type NavEntry,
} from './routes';

describe('sanitizeViewName', () => {
  it('maps legacy trending views to home', () => {
    expect(sanitizeViewName('trending')).toBe('home');
    expect(sanitizeViewName('trending-artists')).toBe('home');
    expect(sanitizeViewName('trending-albums')).toBe('home');
  });

  it('keeps known views and maps unknown to home', () => {
    expect(sanitizeViewName('artist')).toBe('artist');
    expect(sanitizeViewName('sada-picks')).toBe('sada-picks');
    expect(sanitizeViewName('nope')).toBe('home');
    expect(sanitizeViewName(undefined)).toBe('home');
    expect(sanitizeViewName(null)).toBe('home');
  });
});

describe('isNavView', () => {
  it('accepts registry views only', () => {
    expect(isNavView('home')).toBe(true);
    expect(isNavView('mix')).toBe(true);
    expect(isNavView('trending')).toBe(false);
    expect(isNavView('')).toBe(false);
    expect(isNavView(42)).toBe(false);
  });
});

describe('isValidEntry', () => {
  it('accepts plain views without entities', () => {
    expect(isValidEntry({ view: 'home' })).toBe(true);
    expect(isValidEntry({ view: 'search' })).toBe(true);
    expect(isValidEntry({ view: 'library' })).toBe(true);
  });

  it('rejects unknown views', () => {
    expect(isValidEntry({ view: 'trending' })).toBe(false);
    expect(isValidEntry(null)).toBe(false);
    expect(isValidEntry(undefined)).toBe(false);
  });

  it('requires detail entities', () => {
    expect(isValidEntry({ view: 'playlist', activePlaylistId: 'abc' })).toBe(true);
    expect(isValidEntry({ view: 'playlist', activePlaylistId: null })).toBe(false);
    expect(isValidEntry({ view: 'playlist' })).toBe(false);

    expect(isValidEntry({ view: 'artist', activeArtistName: 'Cher' })).toBe(true);
    expect(isValidEntry({ view: 'artist', activeArtistTarget: { name: 'Cher' } })).toBe(true);
    expect(isValidEntry({ view: 'artist' })).toBe(false);

    expect(
      isValidEntry({ view: 'album', activeAlbumData: { artist: 'X', album: 'Y' } }),
    ).toBe(true);
    expect(
      isValidEntry({ view: 'album', activeAlbumData: { artist: 'X', album: '' } }),
    ).toBe(false);
    expect(isValidEntry({ view: 'album' })).toBe(false);

    expect(isValidEntry({ view: 'track', activeTrackData: { id: 't1' } as never })).toBe(true);
    expect(isValidEntry({ view: 'track' })).toBe(false);

    expect(isValidEntry({ view: 'mix', activeMixData: { id: 'm1' } as never })).toBe(true);
    expect(isValidEntry({ view: 'mix' })).toBe(false);
  });
});

describe('sanitizeHistory', () => {
  it('drops entity-less detail entries, maps unknown views to home', () => {
    const cleaned = sanitizeHistory([
      { view: 'home' },
      { view: 'trending' },
      { view: 'artist' },
      { view: 'artist', activeArtistName: 'Cher' },
      { view: 'playlist', activePlaylistId: 'p1' },
      { view: 'playlist', activePlaylistId: null },
      null,
      'junk',
    ]);
    // 'trending' → home collapses into the preceding home (consecutive dup).
    expect(cleaned.map((e) => e.view)).toEqual(['home', 'artist', 'playlist']);
  });

  it('maps legacy trending entries to home instead of dropping them', () => {
    // 'trending' alone has no entity, but as a plain view it becomes home.
    expect(sanitizeHistory([{ view: 'trending-artists' }])).toEqual([{ view: 'home' }]);
  });

  it('always returns at least a home entry', () => {
    expect(sanitizeHistory([])).toEqual([{ view: 'home' }]);
    expect(sanitizeHistory(undefined)).toEqual([{ view: 'home' }]);
    expect(sanitizeHistory([{ view: 'artist' }])).toEqual([{ view: 'home' }]);
  });
});

describe('windowHistoryForPersist', () => {
  const entry = (view: string): NavEntry => ({ view });

  it('keeps short histories untouched', () => {
    const h = [entry('home'), entry('search')];
    expect(windowHistoryForPersist(h, 1)).toEqual({ history: h, index: 1 });
  });

  it('keeps index alignment on long histories (the old slice(-25) bug)', () => {
    // 40 entries, cursor at 10: the old code saved slice(-25)+min(idx,24),
    // pointing the restore at the WRONG entry. The window must end at the
    // cursor-relative position instead.
    const h = Array.from({ length: 40 }, (_, i) => entry(`v${i}`));
    const { history, index } = windowHistoryForPersist(h, 10);
    expect(history).toHaveLength(NAV_PERSIST_LIMIT);
    expect(history[index]).toEqual(entry('v10'));
  });

  it('clamps out-of-range indexes', () => {
    const h = [entry('home')];
    expect(windowHistoryForPersist(h, 24).index).toBe(0);
    expect(windowHistoryForPersist(h, -3).index).toBe(0);
  });
});
