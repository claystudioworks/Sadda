import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import type { Track } from '../types';
import { QueueProvider, useQueue, type QueueValue } from './QueueContext';

/**
 * Queue mutators compute the next queue from queueRef. Several mutations in
 * one tick (one menu action, a Jam message landing next to a local edit)
 * must all survive, not just the last one.
 */
const track = (id: string): Track => ({ id, t: `Title ${id}`, a: `Artist ${id}` } as Track);

const mount = () => {
  const box: { current: QueueValue | null } = { current: null };
  const Probe = () => {
    box.current = useQueue();
    return null;
  };
  render(
    <QueueProvider>
      <Probe />
    </QueueProvider>
  );
  return box;
};

const ids = (q: Track[]) => q.map((t) => t.id);

describe('QueueContext same-tick mutations', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('keeps appends that happen before a Play Next in the same tick', () => {
    const q = mount();
    act(() => {
      q.current!.addToQueue(track('a'));
      q.current!.addToQueue(track('b'));
      q.current!.insertNext(track('c'));
    });
    expect(ids(q.current!.queue)).toEqual(['a', 'c', 'b']);
  });

  it('applies two removals issued in the same tick', () => {
    const q = mount();
    act(() => {
      q.current!.addTracksToQueue([track('a'), track('b'), track('c')]);
    });
    const [, b, c] = q.current!.queue;
    act(() => {
      q.current!.removeFromQueue(b.queueSlotId!);
      q.current!.removeFromQueue(c.queueSlotId!);
    });
    expect(ids(q.current!.queue)).toEqual(['a']);
  });

  it('lets a remote update and a local reorder in the same tick both land', () => {
    const q = mount();
    act(() => {
      q.current!.setQueue([track('a'), track('b')]);
    });
    act(() => {
      q.current!.applyRemoteQueueUpdate((prev) => [...prev, track('r')]);
      q.current!.reorderQueue(0, 1);
    });
    expect(ids(q.current!.queue)).toEqual(['b', 'a', 'r']);
  });
});
