import type { SelectionStore } from './selectionStore';

export function selectTrackFromClick(
  select: SelectionStore['select'],
  event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean },
  track: Parameters<SelectionStore['select']>[0],
  index: number,
  listId: string,
  tracks: Parameters<SelectionStore['select']>[3],
  onDirectPlay?: () => void,
) {
  const outcome = select(track, index, listId, tracks, {
    toggle: event.metaKey || event.ctrlKey,
    range: event.shiftKey,
  });
  if (outcome === 'single') onDirectPlay?.();
}

// The first click of a double click has already started playback.
export function shouldPlayTrackOnClick(detail: number): boolean {
  return detail < 2;
}
