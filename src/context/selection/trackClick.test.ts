import { describe, expect, it, mock } from 'bun:test';
import type { Track } from '../../types';
import { createSelectionStore } from './selectionStore';
import { selectTrackFromClick, shouldPlayTrackOnClick } from './trackClick';

const tracks: Track[] = ['a', 'b', 'c'].map((id) => ({ id, t: id, a: 'Artist', d: '3:00' }));
const plain = { metaKey: false, ctrlKey: false, shiftKey: false };

function clickHarness() {
  const store = createSelectionStore();
  const play = mock();
  const click = (index: number, event = plain, detail = 1) => {
    selectTrackFromClick(store.select, event, tracks[index], index, 'songs', tracks,
      shouldPlayTrackOnClick(detail) ? () => play(tracks[index], index) : undefined);
  };
  return { click, play, selected: () => [...store.getState().tracks.values()].map((track) => track.id) };
}

describe('track-row selection and playback decisions', () => {
  it('selects and plays on the first plain click, but not the second click of a double click', () => {
    const { click, play, selected } = clickHarness();
    click(1);
    expect(selected()).toEqual(['b']);
    expect(play).toHaveBeenCalledWith(tracks[1], 1);
    click(1, plain, 2);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it.each(['ctrlKey', 'metaKey'] as const)('%s toggles without starting playback', (modifier) => {
    const { click, play, selected } = clickHarness();
    click(0);
    click(2, { ...plain, [modifier]: true });
    expect(selected()).toEqual(['a', 'c']);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('shift-click selects a range without starting playback', () => {
    const { click, play, selected } = clickHarness();
    click(0);
    click(2, { ...plain, shiftKey: true });
    expect(selected()).toEqual(['a', 'b', 'c']);
    expect(play).toHaveBeenCalledTimes(1);
  });
});
