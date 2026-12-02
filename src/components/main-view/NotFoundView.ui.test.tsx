import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../context/PlayerContext', () => ({
  usePlayerStatic: () => ({
    setCurrentView: vi.fn(),
    goBack: vi.fn(),
    canGoBack: false,
    language: 'en',
  }),
}));

import { NotFoundView } from './NotFoundView';

describe('NotFoundView headings', () => {
  it('exposes the page title as a level-1 heading', () => {
    render(<NotFoundView viewName="bogus-view" />);
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/doesn.t exist/i);
  });
});
