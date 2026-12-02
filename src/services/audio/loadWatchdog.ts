/**
 * Load watchdog: the guarantee that the player never stays in a loading
 * state forever (#11). Every phase change re-arms it; when a phase outlives
 * its limit, `onTimeout` fires and the player moves to an error (resolving)
 * or into play-time recovery (buffering).
 *
 * The resolver has its own 30s deadline (`resolveAudioStreamOutcome`), so
 * the resolving limit only trips when some path forgot to settle the phase
 * or an `await` outside the resolver hung.
 */
export type WatchedLoadPhase = 'idle' | 'resolving' | 'buffering';

/** Longer than the resolver's 30s deadline, so a normal timeout wins. */
export const RESOLVE_WATCHDOG_MS = 45_000;
/** No `playing` event and no new data for this long counts as a stall. */
export const BUFFER_WATCHDOG_MS = 20_000;

export interface LoadWatchdog {
  /** Start (or restart) the timer for `phase`; `idle` disarms. */
  arm(phase: WatchedLoadPhase): void;
  disarm(): void;
}

export interface WatchdogLimits {
  resolving: number;
  buffering: number;
}

export function createLoadWatchdog(
  onTimeout: (phase: Exclude<WatchedLoadPhase, 'idle'>) => void,
  limits: WatchdogLimits = { resolving: RESOLVE_WATCHDOG_MS, buffering: BUFFER_WATCHDOG_MS },
): LoadWatchdog {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const disarm = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    arm(phase) {
      disarm();
      if (phase === 'idle') return;
      timer = setTimeout(() => {
        timer = null;
        onTimeout(phase);
      }, limits[phase]);
    },
    disarm,
  };
}
