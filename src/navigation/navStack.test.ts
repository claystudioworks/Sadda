import { describe, expect, it } from 'bun:test';
import {
  initNavStack,
  isArtistIdUpgrade,
  isSameEntry,
  navStackReducer,
  nearestValid,
  HOME_ENTRY,
  type NavHistoryEntry,
  type NavStackState,
} from './navStack';

const home = (): NavHistoryEntry => ({ ...HOME_ENTRY });
const artist = (name: string, id?: string): NavHistoryEntry => ({
  ...HOME_ENTRY,
  view: 'artist',
  activeArtistName: name,
  activeArtistTarget: { name, ...(id ? { id } : {}) },
});
const playlist = (id: string): NavHistoryEntry => ({
  ...HOME_ENTRY,
  view: 'playlist',
  activePlaylistId: id,
});

function stateWith(history: NavHistoryEntry[], index: number): NavStackState {
  const cur = history[index];
  return {
    currentView: cur.view,
    activePlaylistId: cur.activePlaylistId,
    activeArtistName: cur.activeArtistName,
    activeArtistTarget: cur.activeArtistTarget || null,
    activeAlbumData: cur.activeAlbumData,
    activeTrackData: cur.activeTrackData,
    activeMixData: cur.activeMixData,
    navHistory: history,
    navHistoryIndex: index,
  };
}

describe('isSameEntry', () => {
  it('matches identical views and ignores name-vs-id key differences it should not', () => {
    expect(isSameEntry(artist('Cher'), artist('Cher'))).toBe(true);
    expect(isSameEntry(artist('Cher'), artist('Sonny'))).toBe(false);
    expect(isSameEntry(artist('Cher'), playlist('p1'))).toBe(false);
    expect(isSameEntry(undefined, artist('Cher'))).toBe(false);
  });
});

describe('isArtistIdUpgrade', () => {
  it('detects a name-keyed entry gaining a platform id', () => {
    expect(isArtistIdUpgrade(artist('Cher'), artist('Cher', 'sp_123'))).toBe(true);
  });

  it('rejects real changes', () => {
    expect(isArtistIdUpgrade(artist('Cher', 'sp_1'), artist('Cher', 'sp_2'))).toBe(false);
    expect(isArtistIdUpgrade(artist('Cher'), artist('Sonny', 'sp_9'))).toBe(false);
    expect(isArtistIdUpgrade(playlist('p1'), artist('Cher', 'sp_1'))).toBe(false);
  });
});

describe('navStackReducer NAVIGATE', () => {
  it('pushes new entries and truncates forward history', () => {
    let s = stateWith([home(), playlist('p1')], 0);
    s = navStackReducer(s, { type: 'NAVIGATE', entry: playlist('p2') });
    expect(s.navHistory.map((e) => e.activePlaylistId)).toEqual([null, 'p2']);
    expect(s.navHistoryIndex).toBe(1);
    expect(s.currentView).toBe('playlist');
    expect(s.activePlaylistId).toBe('p2');
  });

  it('dedups identical navigations (same-tick double nav is a noop)', () => {
    const s0 = stateWith([home(), artist('Cher')], 1);
    const s1 = navStackReducer(s0, { type: 'NAVIGATE', entry: artist('Cher') });
    expect(s1).toBe(s0);
  });

  it('upgrades name: keys to id: keys in place (no duplicate row)', () => {
    const s0 = stateWith([home(), artist('Cher')], 1);
    const s1 = navStackReducer(s0, {
      type: 'NAVIGATE',
      entry: artist('Cher', 'sp_123'),
    });
    expect(s1.navHistory).toHaveLength(2);
    expect(s1.navHistory[1].activeArtistTarget?.id).toBe('sp_123');
    expect(s1.navHistoryIndex).toBe(1);
  });
});

describe('navStackReducer REPLACE', () => {
  it('swaps the current entry without growing history (search keystrokes)', () => {
    const s0 = stateWith([home(), { ...HOME_ENTRY, view: 'search' }], 1);
    const s1 = navStackReducer(s0, {
      type: 'REPLACE',
      entry: { ...HOME_ENTRY, view: 'search' },
    });
    expect(s1.navHistory).toHaveLength(2);
    expect(s1.navHistoryIndex).toBe(1);
    expect(s1.currentView).toBe('search');
  });
});

describe('navStackReducer BACK/FORWARD', () => {
  it('moves the index and applies the target entry atomically', () => {
    const s0 = stateWith([home(), playlist('p1'), artist('Cher')], 2);
    const s1 = navStackReducer(s0, { type: 'BACK' });
    expect(s1.navHistoryIndex).toBe(1);
    expect(s1.currentView).toBe('playlist');
    expect(s1.activePlaylistId).toBe('p1');
    const s2 = navStackReducer(s1, { type: 'FORWARD' });
    expect(s2.navHistoryIndex).toBe(2);
    expect(s2.activeArtistName).toBe('Cher');
  });

  it('skips invalid entries instead of landing on them', () => {
    const broken: NavHistoryEntry = { ...HOME_ENTRY, view: 'playlist', activePlaylistId: null };
    const s0 = stateWith([home(), broken, artist('Cher')], 2);
    const s1 = navStackReducer(s0, { type: 'BACK' });
    expect(s1.navHistoryIndex).toBe(0);
    expect(s1.currentView).toBe('home');
  });

  it('stays put at the boundaries', () => {
    const s0 = stateWith([home()], 0);
    expect(navStackReducer(s0, { type: 'BACK' })).toBe(s0);
    expect(navStackReducer(s0, { type: 'FORWARD' })).toBe(s0);
  });
});

describe('navStackReducer SET_PLAYLIST_ID', () => {
  it('keeps the stack entry in sync (Library delete seam)', () => {
    const s0 = stateWith([home(), playlist('p1')], 1);
    const s1 = navStackReducer(s0, { type: 'SET_PLAYLIST_ID', id: 'p2' });
    expect(s1.activePlaylistId).toBe('p2');
    expect(s1.navHistory[1].activePlaylistId).toBe('p2');
  });

  it('clearing the id on a playlist page falls back to Home, not "not found"', () => {
    const s0 = stateWith([home(), playlist('p1')], 1);
    const s1 = navStackReducer(s0, { type: 'SET_PLAYLIST_ID', id: null });
    expect(s1.currentView).toBe('home');
    expect(s1.activePlaylistId).toBeNull();
    expect(s1.navHistory[1].view).toBe('home');
  });
});

describe('nearestValid', () => {
  it('finds neighbors and reports -1 when none exist', () => {
    const broken: NavHistoryEntry = { ...HOME_ENTRY, view: 'playlist', activePlaylistId: null };
    const h = [home(), broken];
    expect(nearestValid(h, 1, -1)).toBe(0);
    expect(nearestValid(h, 0, 1)).toBe(0);
    expect(nearestValid(h, -1, -1)).toBe(-1);
    expect(nearestValid(h, 2, 1)).toBe(-1);
  });
});

describe('initNavStack', () => {
  it('starts at home for empty/corrupt saves', () => {
    expect(initNavStack(null).currentView).toBe('home');
    expect(initNavStack({}).currentView).toBe('home');
    expect(initNavStack({ currentView: 'artist' }).currentView).toBe('home');
  });

  it('restores a valid persisted stack with aligned index', () => {
    const s = initNavStack({
      navHistory: [{ view: 'home' }, { view: 'artist', activeArtistName: 'Cher' }],
      navHistoryIndex: 1,
    });
    expect(s.currentView).toBe('artist');
    expect(s.activeArtistName).toBe('Cher');
    expect(s.navHistoryIndex).toBe(1);
  });

  it('drops invalid entries and re-derives the index', () => {
    const s = initNavStack({
      navHistory: [
        { view: 'home' },
        { view: 'playlist', activePlaylistId: null },
        { view: 'whatever' },
      ],
      navHistoryIndex: 2,
    });
    expect(s.navHistory.map((e) => e.view)).toEqual(['home']);
    expect(s.navHistoryIndex).toBe(0);
    expect(s.currentView).toBe('home');
  });
});
