import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { EditMetadataModal } from './EditMetadataModal';
import type { Track } from '../../types';

const track = { id: 't1', t: 'Title', a: 'Artist', album: 'Album', d: '3:00' } as Track;

describe('EditMetadataModal semantics', () => {
  it('is exposed as a modal dialog (so the global focus trap engages)', () => {
    render(
      <EditMetadataModal
        isOpen
        tracks={[track]}
        onClose={vi.fn()}
        onSaveSingle={vi.fn()}
        onSaveBatch={vi.fn()}
      />
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });
});
