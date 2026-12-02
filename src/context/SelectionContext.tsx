import React, { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Track } from '../types';
import { usePlatform } from '../hooks/usePlatform';
import { createLogger } from '../utils/logger';
import { buildSelectionKey, createSelectionStore, type SelectionStore } from './selection/selectionStore';

const log = createLogger('Selection');

/** Stable selection commands. Identity never changes, so consumers never re-render from it. */
export interface SelectionActions {
  /** Duplicate-safe key: listId::id::index when id exists, else listId::artist::title::index. Index is tiebreaker for duplicate entries. */
  buildKey: (listId: string, track: Track, index: number) => string;
  getTrackKey: (track: Track, index: number, listId: string) => string;
  handleTrackSelect: (
    e: React.MouseEvent,
    track: Track,
    index: number,
    listId: string,
    trackList: Track[],
    onDirectPlay?: () => void
  ) => void;
  /** Virtualization-safe range select — computes keys directly from listData slice, never from DOM. */
  rangeSelect: (anchorIndex: number, targetIndex: number, listId: string, trackList: Track[]) => void;
  /** Call when a list's underlying data array is replaced wholesale so stale indices can't leak. */
  clearSelectionOnListChange: (listId: string) => void;
  selectAll: (listId: string, trackList: Track[]) => void;
  clearSelection: () => void;
  setSelectedTracksDirectly: (tracks: Track[], listId: string) => void;
  /** Point-in-time reads (for event handlers — do not use during render). */
  peek: Pick<SelectionStore, 'getState' | 'isSelected' | 'tracksForDrag'>;
}

export interface SelectionContextType extends Omit<SelectionActions, 'peek'> {
  activeListId: string | null;
  selectedTrackKeys: ReadonlySet<string>;
  selectedTracks: Track[];
  selectedCount: number;
  anchorIndex: number | null;
  isMac: boolean;
  isSelected: (track: Track, index: number, listId: string) => boolean;
}

function createActions(store: SelectionStore): SelectionActions {
  return {
    buildKey: buildSelectionKey,
    getTrackKey: (track, index, listId) => buildSelectionKey(listId, track, index),
    handleTrackSelect: (e, track, index, listId, trackList, onDirectPlay) => {
      const outcome = store.select(track, index, listId, trackList, {
        toggle: e.metaKey || e.ctrlKey,
        range: e.shiftKey,
      });
      if (outcome === 'single') onDirectPlay?.();
    },
    rangeSelect: store.selectRange,
    clearSelectionOnListChange: (listId) => {
      if (store.clearIfList(listId)) log.debug('Cleared selection on list data replace', { listId });
    },
    selectAll: (listId, trackList) => {
      store.selectAll(listId, trackList);
      log.debug('Select all tracks in list', { listId, count: trackList.length });
    },
    clearSelection: store.clear,
    setSelectedTracksDirectly: store.setDirect,
    peek: { getState: store.getState, isSelected: store.isSelected, tracksForDrag: store.tracksForDrag },
  };
}

const SelectionStoreContext = createContext<{ store: SelectionStore; actions: SelectionActions } | undefined>(undefined);
const SelectionContext = createContext<SelectionContextType | undefined>(undefined);

export const SelectionProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isMac } = usePlatform();
  const [handle] = useState(() => {
    const store = createSelectionStore();
    return { store, actions: createActions(store) };
  });
  const { store, actions } = handle;
  const state = useSyncExternalStore(store.subscribe, store.getState);

  // Global hotkey: Escape clears the selection.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement &&
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)
      ) {
        return;
      }
      if (e.key === 'Escape') store.clear();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [store]);

  const value = useMemo<SelectionContextType>(() => {
    const { peek: _peek, ...rest } = actions;
    return {
      ...rest,
      activeListId: state.activeListId,
      selectedTrackKeys: state.keys,
      selectedTracks: Array.from(state.tracks.values()),
      selectedCount: state.keys.size,
      anchorIndex: state.anchorIndex,
      isMac,
      isSelected: (track, index, listId) =>
        state.activeListId === listId && state.keys.has(buildSelectionKey(listId, track, index)),
    };
  }, [actions, state, isMac]);

  return (
    <SelectionStoreContext.Provider value={handle}>
      <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>
    </SelectionStoreContext.Provider>
  );
};

// Fallbacks for trees rendered outside the provider (tests, isolated previews).
const fallbackStore = createSelectionStore();
const fallbackHandle = { store: fallbackStore, actions: createActions(fallbackStore) };

/**
 * Full selection snapshot. Re-renders on EVERY selection change — use it only
 * in components that display the selection (action bars, menus). Rows and
 * list views should use useSelectionActions() / useIsTrackSelected().
 */
export const useSelection = (): SelectionContextType => {
  const context = useContext(SelectionContext);
  if (!context) {
    const { peek: _peek, ...rest } = fallbackHandle.actions;
    return {
      ...rest,
      activeListId: null,
      selectedTrackKeys: new Set(),
      selectedTracks: [],
      selectedCount: 0,
      anchorIndex: null,
      isMac: false,
      isSelected: () => false,
    };
  }
  return context;
};

/** Stable selection commands — never causes a re-render. */
export function useSelectionActions(): SelectionActions {
  return (useContext(SelectionStoreContext) ?? fallbackHandle).actions;
}

/** Subscribes to a single row's selected bit; re-renders only when that bit flips. */
export function useIsTrackSelected(track: Track, index: number, listId: string): boolean {
  const { store } = useContext(SelectionStoreContext) ?? fallbackHandle;
  return useSyncExternalStore(store.subscribe, () => store.isSelected(track, index, listId));
}
