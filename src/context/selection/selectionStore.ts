/**
 * selectionStore — framework-free track selection state.
 *
 * Lives outside React state so rows can subscribe to *their own* selected bit
 * (via useSyncExternalStore + a boolean selector) instead of re-rendering
 * every mounted row whenever any selection changes. With a 5k-track playlist
 * a single click used to re-render all 5k rows; now it re-renders only the
 * rows whose `isSelected` actually flipped.
 *
 * All operations are virtualization-safe: ranges are computed from the list
 * data array, never from mounted DOM nodes.
 */
import type { Track } from '../../types';

export interface SelectionState {
  readonly activeListId: string | null;
  readonly keys: ReadonlySet<string>;
  /** Insertion-ordered key → track, so `selectedTracks` keeps click order. */
  readonly tracks: ReadonlyMap<string, Track>;
  readonly anchorIndex: number | null;
}

export interface SelectModifiers {
  /** Cmd (mac) / Ctrl (others): toggle one row. */
  toggle: boolean;
  /** Shift: range from the anchor. */
  range: boolean;
}

export type SelectOutcome = 'single' | 'toggle' | 'range';

export interface SelectionStore {
  getState: () => SelectionState;
  subscribe: (listener: () => void) => () => void;
  /** Click semantics shared by every track list (single / toggle / range). */
  select: (
    track: Track,
    index: number,
    listId: string,
    trackList: readonly Track[],
    modifiers: SelectModifiers
  ) => SelectOutcome;
  selectRange: (anchorIndex: number, targetIndex: number, listId: string, trackList: readonly Track[]) => void;
  selectAll: (listId: string, trackList: readonly Track[]) => void;
  setDirect: (tracks: readonly Track[], listId: string) => void;
  clear: () => void;
  /** Clears only when `listId` owns the current selection (list data replaced wholesale). */
  clearIfList: (listId: string) => boolean;
  isSelected: (track: Track, index: number, listId: string) => boolean;
  /** Tracks a drag starting on this row should carry: the selection if the row is part of it, else just the row. */
  tracksForDrag: (track: Track, index: number, listId: string) => Track[];
}

/**
 * Duplicate-safe key: listId::id::index when id exists, else
 * listId::artist::title::index. Index is the tiebreaker for duplicate entries.
 */
export function buildSelectionKey(listId: string, track: Track, index: number): string {
  const id = (track.id || '').trim();
  if (id) return `${listId}::${id}::${index}`;
  const artist = (track.a || '').trim().toLowerCase();
  const title = (track.t || '').trim().toLowerCase();
  return `${listId}::${artist}::${title}::${index}`;
}

const EMPTY_STATE: SelectionState = {
  activeListId: null,
  keys: new Set(),
  tracks: new Map(),
  anchorIndex: null,
};

function sliceSelection(listId: string, trackList: readonly Track[], start: number, end: number) {
  const keys = new Set<string>();
  const tracks = new Map<string, Track>();
  for (let i = start; i <= end; i++) {
    const item = trackList[i];
    if (!item) continue;
    const k = buildSelectionKey(listId, item, i);
    keys.add(k);
    tracks.set(k, item);
  }
  return { keys, tracks };
}

export function createSelectionStore(initial: SelectionState = EMPTY_STATE): SelectionStore {
  let state = initial;
  const listeners = new Set<() => void>();

  const setState = (next: SelectionState) => {
    if (next === state) return;
    state = next;
    listeners.forEach((l) => l());
  };

  const isSelected = (track: Track, index: number, listId: string) =>
    state.activeListId === listId && state.keys.has(buildSelectionKey(listId, track, index));

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    select: (track, index, listId, trackList, modifiers) => {
      const key = buildSelectionKey(listId, track, index);
      const isSameList = state.activeListId === listId;

      if (modifiers.toggle) {
        const keys = isSameList ? new Set(state.keys) : new Set<string>();
        const tracks = isSameList ? new Map(state.tracks) : new Map<string, Track>();
        if (keys.has(key)) {
          keys.delete(key);
          tracks.delete(key);
        } else {
          keys.add(key);
          tracks.set(key, track);
        }
        setState({ activeListId: listId, keys, tracks, anchorIndex: index });
        return 'toggle';
      }

      if (modifiers.range) {
        // Range keeps the original anchor so successive shift-clicks pivot on it.
        // A foreign-list anchor would leak into the next shift-click of the
        // new list, so store the anchor that was actually used (0 when the
        // range starts fresh in another list).
        const anchor = state.anchorIndex !== null && isSameList ? state.anchorIndex : 0;
        const { keys, tracks } = sliceSelection(
          listId,
          trackList,
          Math.min(anchor, index),
          Math.max(anchor, index)
        );
        setState({ activeListId: listId, keys, tracks, anchorIndex: anchor });
        return 'range';
      }

      setState({
        activeListId: listId,
        keys: new Set([key]),
        tracks: new Map([[key, track]]),
        anchorIndex: index,
      });
      return 'single';
    },

    selectRange: (anchorIndex, targetIndex, listId, trackList) => {
      const { keys, tracks } = sliceSelection(
        listId,
        trackList,
        Math.min(anchorIndex, targetIndex),
        Math.max(anchorIndex, targetIndex)
      );
      setState({ activeListId: listId, keys, tracks, anchorIndex });
    },

    selectAll: (listId, trackList) => {
      const { keys, tracks } = sliceSelection(listId, trackList, 0, trackList.length - 1);
      setState({ activeListId: listId, keys, tracks, anchorIndex: 0 });
    },

    setDirect: (list, listId) => {
      const { keys, tracks } = sliceSelection(listId, list, 0, list.length - 1);
      setState({ activeListId: listId, keys, tracks, anchorIndex: 0 });
    },

    clear: () => {
      if (state.keys.size === 0 && state.anchorIndex === null) return;
      setState({ activeListId: state.activeListId, keys: new Set(), tracks: new Map(), anchorIndex: null });
    },

    clearIfList: (listId) => {
      if (state.activeListId !== listId) return false;
      setState({ activeListId: listId, keys: new Set(), tracks: new Map(), anchorIndex: null });
      return true;
    },

    isSelected,

    tracksForDrag: (track, index, listId) => {
      if (isSelected(track, index, listId) && state.tracks.size > 0) {
        return Array.from(state.tracks.values());
      }
      return [track];
    },
  };
}
