import type { Track } from '../../types';
import { userQueueInsertIndex } from './queueModel';

type QueueUpdate = Track[] | ((prev: Track[]) => Track[]);
type QueueChange =
  | { type: 'insert'; tracks: Track[]; at: number }
  | { type: 'remove'; queueSlotId: string }
  | { type: 'reorder'; fromIndex: number; toIndex: number; queueSlotId?: string };

/** Mutations update the latest snapshot synchronously, before publishing it. */
export function createQueueMutations(options: {
  queue: { current: Track[] };
  index: { current: number };
  createSlotId(): string;
  createTrackId(): string;
  publishQueue(queue: Track[]): void;
  publishIndex(index: number): void;
  onChange(change: QueueChange): void;
}) {
  const { queue, index, createSlotId, createTrackId, publishQueue, publishIndex, onChange } = options;
  const commitQueue = (next: Track[]) => {
    queue.current = next;
    publishQueue(next);
  };
  const setQueueIndex = (value: number) => {
    index.current = Math.max(0, value);
    publishIndex(index.current);
  };
  const setQueue = (update: QueueUpdate) => {
    const next = typeof update === 'function' ? update(queue.current) : update;
    commitQueue(next.map((track) => track.queueSlotId ? track : { ...track, queueSlotId: createSlotId() }));
  };
  const insert = (tracks: Track[], playNext: boolean) => {
    if (!tracks?.length) return;
    const prev = queue.current;
    const at = playNext ? Math.min(prev.length, Math.max(0, index.current + 1)) : userQueueInsertIndex(prev, index.current);
    const slotted = tracks.map((track) => ({
      ...track, id: track.id || createTrackId(), queueSlotId: track.queueSlotId || createSlotId(), queuedByUser: true,
    }));
    const next = [...prev];
    next.splice(at, 0, ...slotted);
    commitQueue(next);
    onChange({ type: 'insert', tracks: slotted, at });
  };
  return {
    commitQueue,
    setQueue,
    setQueueIndex,
    applyRemoteQueueUpdate: (update: (prev: Track[]) => Track[]) => setQueue(update),
    addToQueue: (track: Track) => insert([track], false),
    addTracksToQueue: (tracks: Track[]) => insert(tracks, false),
    insertNext: (track: Track) => insert([track], true),
    insertNextTracks: (tracks: Track[]) => insert(tracks, true),
    removeFromQueue(queueSlotId: string) {
      const prev = queue.current;
      const at = prev.findIndex((track) => track.queueSlotId === queueSlotId);
      if (at === -1) return;
      commitQueue(prev.filter((track) => track.queueSlotId !== queueSlotId));
      if (at < index.current) setQueueIndex(index.current - 1);
      onChange({ type: 'remove', queueSlotId });
    },
    reorderQueue(fromIndex: number, toIndex: number) {
      const prev = queue.current;
      if (fromIndex === toIndex || fromIndex < 0 || fromIndex >= prev.length || toIndex < 0 || toIndex >= prev.length) return;
      const next = [...prev];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return;
      next.splice(toIndex, 0, moved);
      const currentSlot = prev[index.current]?.queueSlotId;
      commitQueue(next);
      if (currentSlot) {
        const newIndex = next.findIndex((track) => track.queueSlotId === currentSlot);
        if (newIndex !== -1 && newIndex !== index.current) setQueueIndex(newIndex);
      }
      onChange({ type: 'reorder', fromIndex, toIndex, queueSlotId: moved.queueSlotId });
    },
  };
}
