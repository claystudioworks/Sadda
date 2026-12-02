import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Track } from '../types';

vi.mock('../../context/SelectionContext', () => ({
  useIsTrackSelected: () => false,
  useSelectionActions: () => ({
    handleTrackSelect: (event: React.MouseEvent, _track: Track, _index: number, _listId: string, _trackList: Track[], onDirectPlay?: () => void) => {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) onDirectPlay?.();
    },
    setSelectedTracksDirectly: vi.fn(),
    peek: { isSelected: () => false, tracksForDrag: () => [] },
  }),
}));
vi.mock('../../context/library/toast', () => ({ showToast: vi.fn() }));
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: undefined, transform: null, isDragging: false }),
}));
vi.mock('@dnd-kit/sortable', () => ({ useSortable: () => ({ attributes: {}, listeners: {}, setNodeRef: undefined, transform: null, isDragging: false }) }));
vi.mock('@dnd-kit/utilities', () => ({ CSS: { toString: () => '' } }));
vi.mock('../../hooks/useTrackListeningStats', () => ({ formatLastPlayed: () => '' }));

import { TrackRow } from './TrackRow';

const track = { id: 't1', t: 'Midnight Drive', a: 'Adele', album: '25', d: '3:40' } as Track;

describe('TrackRow artwork play affordance', () => {
  afterEach(cleanup);

  it('the like button carries the expanded hit-area pad', () => {
    const { getByRole } = render(
      <TrackRow
        track={track}
        index={0}
        listId="test-list"
        trackList={[track]}
        showCover
        playlistId="pl1"
        onToggleLike={vi.fn()}
      />
    );
    // ~22px visuals must reach the WCAG 2.2 AA 24px minimum via .hit-expand.
    expect(getByRole('button', { name: /Liked Songs/ }).className).toMatch(/hit-expand/);
    expect(screen.queryByRole('button', { name: /from playlist/ })).toBeNull();
  });

  it('is a named button (keyboard focusable, Enter/Space activate)', () => {
    const onPlay = vi.fn();
    render(
      <TrackRow
        track={track}
        index={0}
        listId="test-list"
        trackList={[track]}
        showCover
        onPlay={onPlay}
      />
    );
    const btn = screen.getByRole('button', { name: /play midnight drive/i });
    expect(btn.getAttribute('type')).toBe('button');

    fireEvent.click(btn);
    expect(onPlay).toHaveBeenCalledWith(track, 0);
  });

  it('plays on the first row click while modifier clicks only select', () => {
    const onPlay = vi.fn();
    render(<TrackRow track={track} index={0} listId="test-list" trackList={[track]} onPlay={onPlay} />);
    const title = screen.getByText('Midnight Drive');

    fireEvent.click(title, { detail: 1 });
    expect(onPlay).toHaveBeenCalledTimes(1);
    expect(onPlay).toHaveBeenCalledWith(track, 0);

    fireEvent.click(title, { detail: 2 });
    fireEvent.click(title, { ctrlKey: true });
    fireEvent.click(title, { shiftKey: true });
    expect(onPlay).toHaveBeenCalledTimes(1);
  });
});

describe('TrackRow playing indicator', () => {
  afterEach(cleanup);

  it('shows no persistent play icon over the current track artwork', () => {
    const { container } = render(
      <TrackRow track={track} index={0} listId="test-list" trackList={[track]} isCurrentTrack isPlaying onPlay={vi.fn()} />
    );
    expect(container.querySelector('[class*="group/artwork"] .pointer-events-none')).toBeNull();
    expect(screen.getByRole('button', { name: /play midnight drive/i })).toBeTruthy();
  });
});
