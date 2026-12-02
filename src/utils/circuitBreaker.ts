import { createLogger } from './logger';

const log = createLogger('CircuitBreaker');

export type SearchSourceName = 'deezer' | 'itunes' | 'lastfm' | 'ytmusic' | 'soundcloud' | 'spotify';

interface CircuitState {
  failureCount: number;
  lastFailureTime: number;
  isOpen: boolean;
}

class SearchCircuitBreaker {
  private circuits = new Map<SearchSourceName, CircuitState>();
  private readonly FAILURE_THRESHOLD = 2;
  private readonly COOLDOWN_MS = 45_000; // 45 seconds cooldown before retrying browser path

  private getState(source: SearchSourceName): CircuitState {
    let state = this.circuits.get(source);
    if (!state) {
      state = { failureCount: 0, lastFailureTime: 0, isOpen: false };
      this.circuits.set(source, state);
    }
    return state;
  }

  public recordSuccess(source: SearchSourceName): void {
    const state = this.getState(source);
    if (state.failureCount > 0 || state.isOpen) {
      log.debug('Circuit recovered', { source });
      state.failureCount = 0;
      state.isOpen = false;
    }
  }

  public recordFailure(source: SearchSourceName, error: unknown): void {
    const state = this.getState(source);
    state.failureCount += 1;
    state.lastFailureTime = Date.now();
    if (state.failureCount >= this.FAILURE_THRESHOLD && !state.isOpen) {
      state.isOpen = true;
      log.warn('Circuit breaker OPENED for source — routing all future requests via Rust proxy', {
        source,
        failures: state.failureCount,
        error: String(error)
      });
    }
  }

  public isCircuitOpen(source: SearchSourceName): boolean {
    const state = this.getState(source);
    if (state.isOpen) {
      const elapsed = Date.now() - state.lastFailureTime;
      if (elapsed > this.COOLDOWN_MS) {
        log.debug('Circuit cooling down, attempting half-open trial', { source });
        state.isOpen = false;
        state.failureCount = 1; // Half-open trial state
        return false;
      }
      return true;
    }
    return false;
  }

  /**
   * Execute an operation with a hard timeout budget (default 2500ms).
   */
  public async executeWithTimeout<T>(
    operation: () => Promise<T>,
    timeoutMs = 2500,
    sourceName = 'unknown'
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Source [${sourceName}] timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    try {
      const result = await Promise.race([operation(), timeoutPromise]);
      if (timer) clearTimeout(timer);
      return result;
    } catch (err) {
      if (timer) clearTimeout(timer);
      throw err;
    }
  }

  /**
   * Execute an API call with automatic browser-to-proxy fallback and circuit breaker protection.
   */
  public async executeWithFallback<T>(
    source: SearchSourceName,
    browserCall: () => Promise<T>,
    rustProxyCall: () => Promise<T>,
    timeoutMs = 2500
  ): Promise<T | null> {
    const isBroken = this.isCircuitOpen(source);

    // If circuit is already open, bypass doomed browser fetch and use native Rust proxy directly
    if (isBroken) {
      try {
        const res = await this.executeWithTimeout(rustProxyCall, timeoutMs, `${source}:rustProxy`);
        if (res) this.recordSuccess(source);
        return res;
      } catch (err) {
        log.warn(`Rust proxy call failed for ${source}:`, err);
        return null;
      }
    }

    // Try browser fetch first; on rejection OR empty (null) result, fall back
    // to the Rust proxy and record the failure so the breaker can open.
    try {
      const res = await this.executeWithTimeout(browserCall, timeoutMs, `${source}:browser`);
      if (res !== null && res !== undefined) {
        this.recordSuccess(source);
        return res;
      }
      throw new Error(`Browser call for ${source} returned empty result`);
    } catch (browserErr) {
      this.recordFailure(source, browserErr);
      log.debug(`Browser call failed for ${source}, falling back to Rust proxy:`, browserErr);
      try {
        const proxyRes = await this.executeWithTimeout(rustProxyCall, timeoutMs, `${source}:rustProxyFallback`);
        return proxyRes;
      } catch (proxyErr) {
        log.warn(`Both browser and Rust proxy failed for ${source}:`, proxyErr);
        return null;
      }
    }
  }
}

export const searchCircuitBreaker = new SearchCircuitBreaker();
