import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ErrorBoundary } from './ErrorBoundary';

const Boom = (): never => {
  throw new Error('boom');
};

describe('ErrorBoundary headings', () => {
  it('uses a level-1 heading for the crash fallback', () => {
    // React logs the caught error; keep the test output readable.
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary fallbackName="Main View">
        <Boom />
      </ErrorBoundary>
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/something went wrong/i);
    spy.mockRestore();
  });
});
