import { describe, expect, it } from 'bun:test';
import type { Track } from '../../types';
import {
  canSkipNext,
  carryOverUserQueue,
  isSameQueue,
  nextQueueIndex,
  shouldRestartOnPrevious,
  userQueueInsertIndex,
} from './queueModel';

const t = (id: string, extra: Partial<Track> = {}): Track =>
  ({ id, t: id, a: 'A', d: '3:00', queueSlotId: `s_${id}`, ...extra }) as Track;
const u = (id: string) => t(id, { queuedByUser: true });
const ids = (q: Track[]) => q.map((x) => x.id);

describe('userQueueInsertIndex', () => {
  it('inserts right after the current track when the user queue is empty', () => {
    expect(userQueueInsertIndex([t('a'), t('b'), t('c')], 0)).toBe(1);
  });
  it('inserts after existing user-queued tracks (FIFO)', () => {
    expect(userQueueInsertIndex([t('a'), u('q1'), u('q2'), t('b')], 0)).toBe(3);
  });
  it('clamps to the end of the queue', () => {
    expect(userQueueInsertIndex([t('a')], 5)).toBe(1);
    expect(userQueueInsertIndex([], 0)).toBe(0);
  });
});

describe('isSameQueue', () => {
  it('matches by reference or by slot ids', () => {
    const q = [t('a'), t('b')];
    expect(isSameQueue(q, q)).toBe(true);
    expect(isSameQueue(q.map((x) => ({ ...x })), q)).toBe(true);
  });
  it('treats a fresh context (no slot ids, different tracks) as new', () => {
    expect(isSameQueue([t('x', { queueSlotId: undefined })], [t('a')])).toBe(false);
    expect(isSameQueue([t('a')], [t('a'), t('b')])).toBe(false);
  });
});

describe('carryOverUserQueue', () => {
  it('keeps upcoming user-queued tracks after the new starting track', () => {
    const old = [t('a'), u('q1'), t('b'), u('q2')];
    const fresh = [t('x', { queueSlotId: undefined }), t('y', { queueSlotId: undefined })];
    expect(ids(carryOverUserQueue(old, 0, fresh, 0))).toEqual(['x', 'q1', 'q2', 'y']);
  });
  it('drops user-queued tracks that were already played', () => {
    const old = [u('q1'), t('a'), t('b')];
    expect(ids(carryOverUserQueue(old, 1, [t('x')], 0))).toEqual(['x']);
  });
  it('does not duplicate a carried track already present by slot id', () => {
    const q1 = u('q1');
    expect(ids(carryOverUserQueue([t('a'), q1], 0, [t('x'), q1], 0))).toEqual(['x', 'q1']);
  });
  it('respects a non-zero starting index', () => {
    expect(ids(carryOverUserQueue([t('a'), u('q1')], 0, [t('x'), t('y'), t('z')], 1))).toEqual(['x', 'y', 'q1', 'z']);
  });
});

describe('nextQueueIndex', () => {
  const pick = () => 2;
  it('plays a user-queued track next, even in shuffle', () => {
    expect(nextQueueIndex([t('a'), u('q1'), t('b')], 0, { repeat: 'off', shuffle: true, pickShuffled: pick })).toBe(1);
  });
  it('uses the shuffle picker otherwise', () => {
    expect(nextQueueIndex([t('a'), t('b'), t('c')], 0, { repeat: 'off', shuffle: true, pickShuffled: pick })).toBe(2);
  });
  it('stops at the end with repeat off, wraps with repeat all', () => {
    const q = [t('a'), t('b')];
    expect(nextQueueIndex(q, 1, { repeat: 'off', shuffle: false, pickShuffled: pick })).toBeNull();
    expect(nextQueueIndex(q, 1, { repeat: 'all', shuffle: false, pickShuffled: pick })).toBe(0);
  });
  it('does not wrap past blocked tracks with repeat off', () => {
    const q = [t('a'), t('b'), t('c', { explicit: true })];
    const opts = { shuffle: false, pickShuffled: pick, hideExplicit: true };
    expect(nextQueueIndex(q, 1, { ...opts, repeat: 'off' })).toBeNull();
    expect(nextQueueIndex(q, 1, { ...opts, repeat: 'all' })).toBe(0);
  });
  it('skips a blocked user-queued track and a blocked shuffle pick', () => {
    const q = [t('a'), t('q', { queuedByUser: true, explicit: true }), t('b', { explicit: true }), t('c')];
    const opts = { repeat: 'off', shuffle: true, pickShuffled: pick, hideExplicit: true } as const;
    expect(nextQueueIndex(q, 0, opts)).toBe(3);
    expect(nextQueueIndex(q.slice(0, 3), 0, opts)).toBeNull();
  });
  it('stops when every track is blocked, even with repeat all', () => {
    const q = [t('a', { explicit: true }), t('b', { explicit: true })];
    expect(nextQueueIndex(q, 0, { repeat: 'all', shuffle: false, pickShuffled: pick, hideExplicit: true })).toBeNull();
  });
});

describe('canSkipNext', () => {
  it('is false for an empty queue or a single track without repeat', () => {
    expect(canSkipNext([], 0, 'all', false)).toBe(false);
    expect(canSkipNext([t('a')], 0, 'off', false)).toBe(false);
    expect(canSkipNext([t('a')], 0, 'one', false)).toBe(true);
  });
  it('is false only at the end with repeat off and no shuffle', () => {
    const q = [t('a'), t('b')];
    expect(canSkipNext(q, 0, 'off', false)).toBe(true);
    expect(canSkipNext(q, 1, 'off', false)).toBe(false);
    expect(canSkipNext(q, 1, 'all', false)).toBe(true);
    expect(canSkipNext(q, 1, 'off', true)).toBe(true);
  });
});

describe('shouldRestartOnPrevious', () => {
  it('restarts after 3 s', () => {
    expect(shouldRestartOnPrevious(3.5, 4, 'all', false)).toBe(true);
    expect(shouldRestartOnPrevious(2, 4, 'all', false)).toBe(false);
  });
  it('restarts at the first track when there is nothing before it', () => {
    expect(shouldRestartOnPrevious(0, 0, 'off', false)).toBe(true);
    expect(shouldRestartOnPrevious(0, 0, 'all', false)).toBe(false);
  });
});
