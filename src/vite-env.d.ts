/// <reference types="vite/client" />

// App-specific custom window events (avoids `as any` on addEventListener).
interface WindowEventMap {
  'open-queue-tab': CustomEvent<'queue' | 'lyrics' | 'jam'>;
  /** SoundCloud studio opener (detail carries the track or null). */
  'open-soundcloud-studio': CustomEvent<import('./types').Track | null>;
}

/** Reference-only queue ref broadcast between PlayerContext and JamContext (V11). */
interface JamQueueRef {
  trackId?: string;
  queueSlotId?: string;
  t?: string;
  a?: string;
}

interface Window {
  __sadda_jam_queue_add?: (ref: JamQueueRef) => void;
  __sadda_jam_queue_add_bulk?: (refs: JamQueueRef[]) => void;
  __sadda_jam_queue_insert?: (payload: { refs: JamQueueRef[]; at: number }) => void;
  __sadda_jam_queue_remove?: (ref: JamQueueRef) => void;
  __sadda_jam_queue_reorder?: (ref: JamQueueRef & { fromIndex: number; toIndex: number }) => void;
  /** Test hook: opens the mandatory-update dialog (wired in UIContext). */
  testUpdateDialog?: (hasUpdate?: boolean) => void;
}

/** Minimal User-Agent Client Hints surface (platform detection only). */
interface Navigator {
  userAgentData?: { platform?: string };
}
