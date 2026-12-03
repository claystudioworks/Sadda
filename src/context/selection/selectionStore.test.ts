import { describe, it, expect, mock } from 'bun:test';
import type { Track } from '../../types';
import { buildSelectionKey, createSelectionStore } from './selectionStore';

const tr = (id: string): Track => ({ id, t: `Title ${id}`, a: `Artist ${id}`, d: '3:00' });
const list = ['a', 'b', 'c', 'd', 'e'].map(tr);
const none = { toggle: false, range: false };

describe('selectionStore', () => {
  it('single click selects one row and sets the anchor', () => {
    const s = createSelectionStore();
    expect(s.select(list[2], 2, 'L', list, none)).toBe('single');
    expect(s.getState().keys).toEqual(new Set([buildSelectionKey('L', list[2], 2)]));
    expect(s.getState().anchorIndex).toBe(2);
    expect(s.isSelected(list[2], 2, 'L')).toBe(true);
    expect(s.isSelected(list[2], 2, 'OTHER')).toBe(false);
  });

  it('toggle adds and removes within the same list', () => {
    const s = createSelectionStore();
    s.select(list[0], 0, 'L', list, none);
    s.select(list[3], 3, 'L', list, { toggle: true, range: false });
    expect(s.getState().keys.size).toBe(2);
    s.select(list[0], 0, 'L', list, { toggle: true, range: false });
    expect(s.getState().keys.size).toBe(1);
    expect(s.isSelected(list[3], 3, 'L')).toBe(true);
  });

  it('toggle in a different list starts a fresh selection', () => {
    const s = createSelectionStore();
    s.select(list[0], 0, 'A', list, none);
    s.select(list[1], 1, 'B', list, { toggle: true, range: false });
    expect(s.getState().activeListId).toBe('B');
    expect(s.getState().keys.size).toBe(1);
  });

  it('range selects from the anchor using list data (virtualization-safe) and keeps the anchor', () => {
    const s = createSelectionStore();
    s.select(list[1], 1, 'L', list, none);
    expect(s.select(list[4], 4, 'L', list, { toggle: false, range: true })).toBe('range');
    expect(s.getState().keys.size).toBe(4);
    expect(s.getState().anchorIndex).toBe(1);
    s.select(list[0], 0, 'L', list, { toggle: false, range: true });
    expect(s.getState().keys.size).toBe(2);
  });

  it('range without an anchor in this list starts from 0', () => {
    const s = createSelectionStore();
    s.select(list[3], 3, 'L', list, { toggle: false, range: true });
    expect(s.getState().keys.size).toBe(4);
  });

  it('successive range clicks in a new list never pivot on the previous list\'s anchor', () => {
    const listA = ['a0', 'a1', 'a2', 'a3', 'a4', 'a5'].map(tr);
    const listB = Array.from({ length: 10 }, (_, i) => tr('b' + i));
    const s = createSelectionStore();

    // Anchor 5 in list A...
    s.select(listA[5], 5, 'A', listA, none);
    // ...then shift-click into list B: the first range anchors at 0...
    s.select(listB[3], 3, 'B', listB, { toggle: false, range: true });
    expect(s.getState().anchorIndex).toBe(0);
    // ...and the second shift-click in B must pivot on that same 0,
    // not on list A's stale anchor 5.
    s.select(listB[8], 8, 'B', listB, { toggle: false, range: true });
    expect(s.isSelected(listB[0], 0, 'B')).toBe(true);
    expect(s.isSelected(listB[4], 4, 'B')).toBe(true);
    expect(s.isSelected(listB[8], 8, 'B')).toBe(true);
    expect(s.isSelected(listB[9], 9, 'B')).toBe(false);
  });

  it('selectAll / clear / clearIfList', () => {
    const s = createSelectionStore();
    s.selectAll('L', list);
    expect(s.getState().keys.size).toBe(5);
    expect(s.clearIfList('OTHER')).toBe(false);
    expect(s.getState().keys.size).toBe(5);
    expect(s.clearIfList('L')).toBe(true);
    expect(s.getState().keys.size).toBe(0);
  });

  it('notifies subscribers only on real changes', () => {
    const s = createSelectionStore();
    const fn = mock();
    s.subscribe(fn);
    s.clear(); // already empty: no-op
    expect(fn).not.toHaveBeenCalled();
    s.select(list[0], 0, 'L', list, none);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('tracksForDrag carries the selection only when the row is part of it', () => {
    const s = createSelectionStore();
    s.selectRange(0, 2, 'L', list);
    expect(s.tracksForDrag(list[1], 1, 'L')).toEqual(list.slice(0, 3));
    expect(s.tracksForDrag(list[4], 4, 'L')).toEqual([list[4]]);
  });

  it('duplicate tracks are distinguished by index', () => {
    const dup = [tr('x'), tr('x')];
    const s = createSelectionStore();
    s.select(dup[1], 1, 'L', dup, none);
    expect(s.isSelected(dup[0], 0, 'L')).toBe(false);
    expect(s.isSelected(dup[1], 1, 'L')).toBe(true);
  });
});
