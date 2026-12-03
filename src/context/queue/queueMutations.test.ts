import { describe, expect, it, mock } from 'bun:test';
import type { Track } from '../../types';
import { applyJamQueueAction } from '../../services/jamProtocol';
import { createQueueMutations } from './queueMutations';

const track = (id: string): Track => ({ id, t: id, a: 'Artist', d: '3:00' });

function queueHarness() {
  const queue = { current: [] as Track[] };
  const index = { current: 0 };
  let slot = 0;
  // Publishing doesn't feed any state back: simulate React not rendering yet.
  const publishQueue = mock();
  const publishIndex = mock();
  const onChange = mock();
  const mutations = createQueueMutations({ queue, index, createSlotId: () => `slot-${++slot}`,
    createTrackId: () => 'generated', publishQueue, publishIndex, onChange });
  return { ...mutations, queue, index, publishQueue, publishIndex, onChange,
    ids: () => queue.current.map((item) => item.id) };
}

describe('queue edits before the next render', () => {
  it('keeps both appends when followed immediately by Play Next', () => {
    const queue = queueHarness();
    queue.addToQueue(track('a'));
    queue.addToQueue(track('b'));
    queue.insertNext(track('c'));
    expect(queue.ids()).toEqual(['a', 'c', 'b']);
    expect(queue.publishQueue).toHaveBeenLastCalledWith(queue.queue.current);
  });

  it('gives each local insertion a new slot even when queuing an existing row', () => {
    const queue = queueHarness();
    queue.setQueue([track('a')]);
    const [original] = queue.queue.current;
    queue.addToQueue(original);
    queue.insertNext(original);
    expect(new Set(queue.queue.current.map((item) => item.queueSlotId)).size).toBe(3);
    queue.removeFromQueue(queue.queue.current[1].queueSlotId!);
    expect(queue.ids()).toEqual(['a', 'a']);
    expect(queue.queue.current[0]).toBe(original);
  });

  it('applies two removals using the latest queue and index', () => {
    const queue = queueHarness();
    queue.addTracksToQueue([track('a'), track('b'), track('c')]);
    const [a, b] = queue.queue.current;
    queue.setQueueIndex(2);
    queue.removeFromQueue(a.queueSlotId!);
    queue.removeFromQueue(b.queueSlotId!);
    expect(queue.ids()).toEqual(['c']);
    expect(queue.index.current).toBe(0);
  });

  it('keeps a remote Jam insert and a local reorder without echoing the insert', () => {
    const queue = queueHarness();
    queue.setQueue([track('a'), track('b')]);
    const currentSlot = queue.queue.current[0].queueSlotId;
    queue.applyRemoteQueueUpdate((prev) => applyJamQueueAction(prev, {
      type: 'add_to_queue', senderId: 'guest', senderName: 'Guest',
      payload: { trackId: 'r', queueSlotId: 'remote-slot', t: 'Remote' },
    }));
    expect(queue.onChange).not.toHaveBeenCalled();
    queue.reorderQueue(0, 1);
    expect(queue.ids()).toEqual(['b', 'a', 'r']);
    expect(queue.index.current).toBe(1);
    expect(queue.onChange).toHaveBeenCalledWith({ type: 'reorder', fromIndex: 0, toIndex: 1, queueSlotId: currentSlot });
    expect(queue.onChange).toHaveBeenCalledTimes(1);
  });
});
