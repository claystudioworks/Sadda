import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Track } from '../../types';

vi.mock('../../context/SelectionContext', () => ({
  useIsTrackSelected: () => false,
}));

import { LibraryTrackRow } from './LibraryTrackRow';

const track = { id: 't1', t: 'Golden Hour', a: 'Rosalía', album: 'El Mal Querer', d: '3:43' } as Track;

describe('LibraryTrackRow downloaded variant', () => {
  afterEach(cleanup);

  it('remove button has an accessible name and fires onRemove', () => {
    const onRemove = vi.fn();
    render(
      <LibraryTrackRow
        track={track}
        index={0}
        list={[track]}
        listId="downloaded_tracks"
        variant="downloaded"
        isCurrent={false}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
        onRemove={onRemove}
      />
    );
    const btn = screen.getByRole('button', { name: /remove golden hour/i });
    fireEvent.click(btn);
    expect(onRemove).toHaveBeenCalledWith(track);
  });
});
