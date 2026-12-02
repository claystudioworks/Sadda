import React, { Component, ErrorInfo, ReactNode } from 'react';
import { createLogger } from '../utils/logger';
import { SFSymbol } from './icons/SFSymbol';

const log = createLogger('ErrorBoundary');

interface Props {
  children: ReactNode;
  /** User-facing name of the section this boundary protects (rendered in the fallback). */
  name?: string;
  /** Back-compat alias for `name`. */
  fallbackName?: string;
  /**
   * How the fallback looks:
   * - `full` (default): centered card, for whole screens / the main view.
   * - `compact`: one-line strip with Retry, for shell pieces (sidebar, player bar…)
   *   so a crash there does not blank the rest of the app.
   * - `silent`: render nothing, for invisible bridges and closed overlays.
   */
  variant?: 'full' | 'compact' | 'silent';
}

interface State {
  hasError: boolean;
  error: Error | null;
  componentStack: string;
  copied: boolean;
}

/** Short, paste-able report: what broke and where (first few components). */
function errorReport(section: string, error: Error | null, componentStack: string): string {
  const where = componentStack
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8)
    .join('\n');
  return [
    `Section: ${section}`,
    `Error: ${error?.name || 'Error'}: ${error?.message || '(no message)'}`,
    `Time: ${new Date().toISOString()}`,
    where ? `Components:\n${where}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    componentStack: '',
    copied: false,
  };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error, copied: false };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    // Full detail goes to logs; the UI only offers it on an explicit "Copy details".
    const section = this.props.name || this.props.fallbackName || 'unknown';
    log.error('Uncaught error caught by ErrorBoundary', {
      section,
      error: error.message,
      stack: errorInfo.componentStack,
    });
    this.setState({ componentStack: errorInfo.componentStack || '' });
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null, componentStack: '', copied: false });
  };

  private handleCopy = async () => {
    const section = this.props.name || this.props.fallbackName || 'this section';
    try {
      await navigator.clipboard.writeText(errorReport(section, this.state.error, this.state.componentStack));
      this.setState({ copied: true });
    } catch (e) {
      log.debug('Copying error details failed', e);
    }
  };

  public render() {
    if (!this.state.hasError) return this.props.children;

    const sectionName = this.props.name || this.props.fallbackName || 'this section';
    const variant = this.props.variant || 'full';

    if (variant === 'silent') return null;

    if (variant === 'compact') {
      return (
        <div
          role="alert"
          className="flex items-center justify-center gap-2 px-3 py-2 text-xs text-ink-muted bg-surface border border-line rounded-xl m-1 select-none"
        >
          <SFSymbol name="exclamationmark.circle" className="w-3.5 h-3.5 text-rose-500 shrink-0" strokeWidth={2} />
          <span className="truncate">{sectionName} hit an error</span>
          <button
            type="button"
            onClick={this.handleReset}
            className="font-semibold text-primary hover:underline cursor-pointer"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={() => void this.handleCopy()}
            className="text-ink-faint hover:underline cursor-pointer"
          >
            {this.state.copied ? 'Copied' : 'Copy details'}
          </button>
        </div>
      );
    }

    return (
      <div
        className="flex-1 flex flex-col items-center justify-center p-8 text-center select-none bg-canvas text-ink"
      >
        <div className="max-w-md flex flex-col gap-4 ak-frame ak-frame-2xl/8 ak-frame-border shadow-2xl border-line bg-surface">
          <div className="w-12 h-12 mx-auto rounded-full flex items-center justify-center bg-rose-500/20 text-rose-500">
            <SFSymbol name="exclamationmark.circle" className="w-6 h-6" strokeWidth={2} />
          </div>
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="eyebrow">
            {sectionName}
          </p>
          <p className="text-xs opacity-70">
            An unexpected error occurred in {sectionName}. Playback wasn&apos;t affected — your audio continues uninterrupted.
          </p>
          {/* Raw message is shown in dev only. In production the user can still
              copy a short report on purpose, to paste into a bug report. */}
          {/* `import.meta.env.DEV`, not `import.meta.env?.DEV`: Vite only
              rewrites the plain member access; any other use of
              `import.meta.env` inlines the whole env object, secrets included. */}
          {import.meta.env.DEV && this.state.error && (
            <pre className="text-2xs font-mono ak-frame ak-frame-xl/3 bg-black/30 overflow-x-auto text-left opacity-80 max-h-24">
              {this.state.error.message}
            </pre>
          )}
          <div className="flex items-center justify-center gap-2">
            <button
              onClick={this.handleReset}
              className="px-5 py-2 rounded-full text-xs font-semibold text-white bg-primary hover:opacity-90 transition-opacity cursor-pointer shadow-md"
            >
              Try Again
            </button>
            <button
              onClick={() => void this.handleCopy()}
              className="px-4 py-2 rounded-full text-xs font-semibold border border-line hover:bg-white/5 transition-colors cursor-pointer"
            >
              {this.state.copied ? 'Copied' : 'Copy details'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
