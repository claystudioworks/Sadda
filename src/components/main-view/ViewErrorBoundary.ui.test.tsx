import { describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach } from 'vitest';
import { ViewErrorBoundary } from './ViewErrorBoundary';

const Boom = (): never => {
  throw new Error('chunk failed');
};

describe('ViewErrorBoundary crash fallback', () => {
  afterEach(cleanup);
  it('announces itself as an alert with a level-1 heading', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ViewErrorBoundary viewLabel="search" onRetry={vi.fn()} onGoHome={vi.fn()}>
        <Boom />
      </ViewErrorBoundary>
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/failed to load/i);
    spy.mockRestore();
  });

  it('renders the error detail in readable text (muted ink, no extra opacity)', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ViewErrorBoundary viewLabel="search" onRetry={vi.fn()} onGoHome={vi.fn()}>
        <Boom />
      </ViewErrorBoundary>
    );
    const detail = screen.getByText(/chunk failed/);
    // Error text used --ink-faint + opacity-60: about 1.7:1 on the app's
    // surfaces — unreadable exactly when the user needs to read it.
    expect(detail.className).not.toMatch(/opacity-50|opacity-60/);
    // Muted ink comes from the design token class (text-ink-muted), not faint.
    expect(detail.className).toMatch(/\btext-ink-muted\b/);
    expect(detail.className).not.toMatch(/text-ink-faint/);
    spy.mockRestore();
  });
});
