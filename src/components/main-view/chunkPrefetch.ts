/**
 * chunkPrefetch.ts — idle + hover prefetch of lazy view chunks (perf F9).
 *
 * The thunks below MUST mirror MainView's React.lazy imports exactly (same
 * resolved file) so Vite reuses the same chunk instead of fetching twice.
 * Prefetch is a no-op repeat (tracked in `done`) and never blocks navigation.
 */
const loaders: Record<string, () => Promise<unknown>> = {
  search: () => import('./SearchView'),
  playlist: () => import('./PlaylistDetailView'),
  library: () => import('./LibraryView'),
  profile: () => import('../views/ProfilePage'),
  settings: () => import('../views/SettingsPage'),
  stations: () => import('../views/StationsPage'),
  songs: () => import('../views/SongsPage'),
  artist: () => import('../views/ArtistPage'),
  album: () => import('../views/AlbumPage'),
};

const done = new Set<string>();

export function prefetchViewChunk(view: string): void {
  if (done.has(view)) return;
  const load = loaders[view];
  if (!load) return;
  done.add(view);
  load().catch(() => {
    done.delete(view);
  });
}

/** After first paint, warm the most-likely next views while idle. */
export function prefetchLikelyChunks(): void {
  try {
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void;
    };
    const run = () => {
      prefetchViewChunk('search');
      prefetchViewChunk('library');
      prefetchViewChunk('songs');
      prefetchViewChunk('artist');
      prefetchViewChunk('album');
    };
    if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(run, { timeout: 3000 });
    else setTimeout(run, 1500);
  } catch {
    /* never break boot */
  }
}
