import type { AlbumTarget, ArtistTarget, DailyMixData, NavView, Track } from '../types';
import {
  getAlbumKey,
  getArtistKey,
  getTrackEntityKey,
  normalizeIdentityName,
} from '../utils/identity';
import { isValidEntry, sanitizeHistory, sanitizeViewName } from './routes';

/**
 * Atomic nav-stack state + pure reducer (unit-testable).
 * View + 6 entities + history + index update together, so rapid or same-tick
 * navigations can never lose entries or leave half-applied view/entity states.
 */

export interface NavHistoryEntry {
  view: NavView;
  activePlaylistId: string | null;
  activeArtistName: string | null;
  activeArtistTarget?: ArtistTarget | null;
  activeAlbumData: AlbumTarget | null;
  activeTrackData: Track | null;
  activeMixData: DailyMixData | null;
}

export interface NavStackState {
  currentView: NavView;
  activePlaylistId: string | null;
  activeArtistName: string | null;
  activeArtistTarget: ArtistTarget | null;
  activeAlbumData: AlbumTarget | null;
  activeTrackData: Track | null;
  activeMixData: DailyMixData | null;
  navHistory: NavHistoryEntry[];
  navHistoryIndex: number;
}

export type NavStackAction =
  | { type: 'NAVIGATE'; entry: NavHistoryEntry }
  | { type: 'REPLACE'; entry: NavHistoryEntry }
  | { type: 'BACK' }
  | { type: 'FORWARD' }
  | { type: 'SET_PLAYLIST_ID'; id: string | null };

export const HOME_ENTRY: NavHistoryEntry = {
  view: 'home',
  activePlaylistId: null,
  activeArtistName: null,
  activeArtistTarget: null,
  activeAlbumData: null,
  activeTrackData: null,
  activeMixData: null,
};

function applyEntry(state: NavStackState, entry: NavHistoryEntry): NavStackState {
  return {
    ...state,
    currentView: entry.view,
    activePlaylistId: entry.activePlaylistId,
    activeArtistName: entry.activeArtistName,
    activeArtistTarget:
      entry.activeArtistTarget ||
      (entry.activeArtistName ? { name: entry.activeArtistName } : null),
    activeAlbumData: entry.activeAlbumData || null,
    activeTrackData: entry.activeTrackData || null,
    activeMixData: entry.activeMixData || null,
  };
}

/** Same-page check (identity keys: same view + same entities). */
export function isSameEntry(a: NavHistoryEntry | undefined, b: NavHistoryEntry): boolean {
  if (!a || a.view !== b.view) return false;
  if (a.activePlaylistId !== b.activePlaylistId) return false;
  const aArtist =
    a.activeArtistTarget || (a.activeArtistName ? { name: a.activeArtistName } : null);
  const bArtist =
    b.activeArtistTarget || (b.activeArtistName ? { name: b.activeArtistName } : null);
  if (getArtistKey(aArtist) !== getArtistKey(bArtist)) return false;
  if (getAlbumKey(a.activeAlbumData ?? null) !== getAlbumKey(b.activeAlbumData ?? null))
    return false;
  if (getTrackEntityKey(a.activeTrackData ?? null) !== getTrackEntityKey(b.activeTrackData ?? null))
    return false;
  if ((a.activeMixData?.id ?? null) !== (b.activeMixData?.id ?? null)) return false;
  return true;
}

/**
 * Same-named artist gaining a real platform id: a `name:` key becoming an
 * `id:` key must UPGRADE the current entry in place, not push a duplicate
 * history row for the identical page.
 */
export function isArtistIdUpgrade(
  a: NavHistoryEntry | undefined,
  b: NavHistoryEntry,
): boolean {
  if (!a || a.view !== 'artist' || b.view !== 'artist') return false;
  const aTarget =
    a.activeArtistTarget || (a.activeArtistName ? { name: a.activeArtistName } : null);
  const bTarget =
    b.activeArtistTarget || (b.activeArtistName ? { name: b.activeArtistName } : null);
  const aId = (typeof aTarget === 'object' && aTarget?.id ? aTarget.id : '').trim();
  const bId = (typeof bTarget === 'object' && bTarget?.id ? bTarget.id : '').trim();
  if (aId || !bId) return false;
  const aName = (typeof aTarget === 'object' ? aTarget?.name : aTarget) || '';
  const bName = (typeof bTarget === 'object' ? bTarget?.name : bTarget) || '';
  return normalizeIdentityName(aName) === normalizeIdentityName(bName);
}

/** Nearest valid entry from `from` walking `dir`; -1 when none. */
export function nearestValid(
  history: NavHistoryEntry[],
  from: number,
  dir: -1 | 1,
): number {
  for (let i = from; i >= 0 && i < history.length; i += dir) {
    if (isValidEntry(history[i])) return i;
  }
  return -1;
}

export function navStackReducer(
  state: NavStackState,
  action: NavStackAction,
): NavStackState {
  switch (action.type) {
    case 'NAVIGATE': {
      const current = state.navHistory[state.navHistoryIndex];
      if (isSameEntry(current, action.entry)) return state;
      if (isArtistIdUpgrade(current, action.entry)) {
        // Same page, richer identity: replace in place, no duplicate row.
        const updated = state.navHistory.slice();
        updated[state.navHistoryIndex] = action.entry;
        return { ...applyEntry(state, action.entry), navHistory: updated };
      }
      const updated = state.navHistory.slice(0, state.navHistoryIndex + 1);
      updated.push(action.entry);
      return {
        ...applyEntry(state, action.entry),
        navHistory: updated,
        navHistoryIndex: updated.length - 1,
      };
    }
    case 'REPLACE': {
      // Swap the current entry without touching history length (used for
      // search keystrokes so typing never spams the back stack).
      const updated = state.navHistory.slice();
      if (updated.length === 0) updated.push(action.entry);
      else updated[state.navHistoryIndex] = action.entry;
      return { ...applyEntry(state, action.entry), navHistory: updated };
    }
    case 'BACK': {
      const target = nearestValid(state.navHistory, state.navHistoryIndex - 1, -1);
      if (target < 0) return state;
      return {
        ...applyEntry(state, state.navHistory[target]),
        navHistoryIndex: target,
      };
    }
    case 'FORWARD': {
      const target = nearestValid(state.navHistory, state.navHistoryIndex + 1, 1);
      if (target < 0) return state;
      return {
        ...applyEntry(state, state.navHistory[target]),
        navHistoryIndex: target,
      };
    }
    case 'SET_PLAYLIST_ID': {
      // Internal seam for Library deletes: keep the stack entry in sync so
      // view and history never diverge on the active playlist.
      const updated = state.navHistory.slice();
      const cur = updated[state.navHistoryIndex];
      // Clearing the id while ON a playlist page (deleted / missing after a
      // library hydrate) would strand the user on "Playlist not found" —
      // fall back to Home instead.
      if (cur && cur.view === 'playlist' && !action.id) {
        updated[state.navHistoryIndex] = { ...HOME_ENTRY };
        return { ...applyEntry(state, HOME_ENTRY), navHistory: updated };
      }
      if (cur) updated[state.navHistoryIndex] = { ...cur, activePlaylistId: action.id };
      return { ...state, activePlaylistId: action.id, navHistory: updated };
    }
    default:
      return state;
  }
}

export function initNavStack(saved: unknown): NavStackState {
  const s = (saved || {}) as Record<string, unknown>;
  let history: NavHistoryEntry[];
  let index: number;
  if (Array.isArray(s.navHistory) && s.navHistory.length > 0) {
    history = sanitizeHistory(s.navHistory) as NavHistoryEntry[];
    index =
      typeof s.navHistoryIndex === 'number' && (s.navHistoryIndex as number) >= 0
        ? Math.max(0, Math.min(s.navHistoryIndex as number, history.length - 1))
        : Math.max(0, history.length - 1);
  } else {
    const fallback: NavHistoryEntry = {
      view: sanitizeViewName(s.currentView) as NavView,
      activePlaylistId: (s.activePlaylistId as string) || null,
      activeArtistName: (s.activeArtistName as string) || null,
      activeArtistTarget: (s.activeArtistTarget as ArtistTarget) || null,
      activeAlbumData: (s.activeAlbumData as AlbumTarget) || null,
      activeTrackData: (s.activeTrackData as Track) || null,
      activeMixData: (s.activeMixData as DailyMixData) || null,
    };
    history = isValidEntry(fallback) ? [fallback] : [{ ...HOME_ENTRY }];
    index = 0;
  }
  const cur = history[index] || HOME_ENTRY;
  return {
    currentView: cur.view,
    activePlaylistId: cur.activePlaylistId,
    activeArtistName: cur.activeArtistName,
    activeArtistTarget:
      cur.activeArtistTarget || (cur.activeArtistName ? { name: cur.activeArtistName } : null),
    activeAlbumData: cur.activeAlbumData || null,
    activeTrackData: cur.activeTrackData || null,
    activeMixData: cur.activeMixData || null,
    navHistory: history,
    navHistoryIndex: index,
  };
}
