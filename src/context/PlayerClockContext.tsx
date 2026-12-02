import React, { createContext, useContext, useMemo } from 'react';

/**
 * 1 Hz clock context — split out of PlayerContext.
 *
 * PlayerContext used to carry `elapsedTime`/`durationTime` in its ~200-field
 * value, so every audio `timeupdate` tick re-rendered EVERY consumer
 * (Sidebar, MainView, …). Now the tick only changes this context:
 * - Clock-heavy UI (PlayerBar, FullscreenView, QueuePanel lyrics) reads
 *   `usePlayerClock()` and re-renders at 1 Hz — expected.
 * - Everything else reads `usePlayerStatic()` (or `usePlayer()` without
 *   touching clock fields via the memoized main value) and is untouched
 *   by ticks.
 *
 * Prefer `playback/positionClock.ts` for new UI: a timestamped snapshot
 * that never ticks through React. Seekbars (`useLivePosition`), lyrics,
 * and keyboard seeks already use it; this 1 Hz context remains for Jam
 * sync, state persistence, and the SoundCloud/track-page views.
 */
export interface PlayerClockValue {
  elapsedTime: number;
  durationTime: number;
}

const PlayerClockContext = createContext<PlayerClockValue | undefined>(undefined);

export const PlayerClockProvider: React.FC<{
  elapsedTime: number;
  durationTime: number;
  children: React.ReactNode;
}> = ({ elapsedTime, durationTime, children }) => {
  const value = useMemo(
    () => ({ elapsedTime, durationTime }),
    [elapsedTime, durationTime]
  );
  return <PlayerClockContext.Provider value={value}>{children}</PlayerClockContext.Provider>;
};

export function usePlayerClock(): PlayerClockValue {
  const ctx = useContext(PlayerClockContext);
  if (!ctx) throw new Error('usePlayerClock must be used within PlayerClockProvider');
  return ctx;
}
