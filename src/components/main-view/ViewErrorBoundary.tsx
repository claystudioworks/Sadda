import React from 'react';
import { RecoveryButton } from '../common/RecoveryButton';

interface Props {
  viewLabel: string;
  onRetry: () => void;
  onGoHome: () => void;
  children: React.ReactNode;
}

interface State {
  error: Error | null;
  attempts: number;
}

/**
 * Per-view error boundary for the lazy split chunks. A failed chunk import
 * (offline, stale asset) or a render crash shows an explicit retry UI
 * instead of an endless Suspense skeleton. The parent recreates the lazy
 * components on retry (see useViewComponents), so retry genuinely
 * re-fetches; if it still fails, offer a full reload (nav state persists).
 */
export class ViewErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, attempts: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error): void {
    if (import.meta.env.DEV) console.error(`[ViewErrorBoundary:${this.props.viewLabel}]`, error);
  }

  private handleRetry = () => {
    this.props.onRetry();
    this.setState((s) => ({ error: null, attempts: s.attempts + 1 }));
  };

  private handleReload = () => {
    window.location.reload();
  };

  render(): React.ReactNode {
    if (!this.state.error) return this.props.children;
    const failedAgain = this.state.attempts > 0;
    return (
      <div className="w-full flex-1 flex flex-col items-center justify-center gap-4 p-12 text-center" role="alert">
        <div
          className="w-16 h-16 rounded-full mx-auto flex items-center justify-center bg-surface-hover"
        >
          <span className="text-2xl" aria-hidden="true">⚠️</span>
        </div>
        <h1 className="text-xl font-semibold text-ink">
          This view failed to load
        </h1>
        <p className="text-sm max-w-md text-ink-muted">
          {failedAgain
            ? 'Still failing — check your connection, then reload the app. Your place is saved.'
            : 'Check your connection and try again.'}
        </p>
        <p className="text-xs font-mono max-w-lg truncate text-ink-muted">
          {String(this.state.error?.message || this.state.error).slice(0, 160)}
        </p>
        <div className="flex items-center gap-3">
          {!failedAgain ? (
            <RecoveryButton
              type="button"
              onClick={this.handleRetry}
            >
              Retry
            </RecoveryButton>
          ) : (
            <RecoveryButton
              type="button"
              onClick={this.handleReload}
            >
              Reload app
            </RecoveryButton>
          )}
          <RecoveryButton
            type="button"
            onClick={this.props.onGoHome}
            variant="secondary"
          >
            Go Home
          </RecoveryButton>
        </div>
      </div>
    );
  }
}
