import type { AlbumTarget, ArtistTarget, DailyMixData, NavView, Track } from '../types';

/**
 * Single source of truth for app routes.
 * The custom in-memory history stack (NavigationContext) stays — this module
 * only validates it so corrupt restores can never land on a blank view.
 */

export const NAV_VIEWS: readonly NavView[] = [
  'home',
  'search',
  'library',
  'playlist',
  'profile',
  'settings',
  'stations',
  'favorite-artists',
  'podcasts',
  'artist',
  'album',
  'new',
  'songs',
  'browse', 'browse-spotify', 'browse-upcoming', 'browse-events',
  'genres',
  'subsonic',
  'sada-picks',
  'track',
  'mix',
];

const NAV_VIEW_SET: ReadonlySet<string> = new Set(NAV_VIEWS);

/** True when `v` is a known route name. */
export function isNavView(v: unknown): v is NavView {
  return typeof v === 'string' && (NAV_VIEW_SET.has(v) || /^browse-(?:genre|spotify):[^\s]+$/.test(v));
}

/** History-stack entry shape (mirrors NavigationContext). */
export interface NavEntry {
  view: string;
  activePlaylistId?: string | null;
  activeArtistName?: string | null;
  activeArtistTarget?: ArtistTarget | null;
  activeAlbumData?: AlbumTarget | null;
  activeTrackData?: Track | null;
  activeMixData?: DailyMixData | null;
}

const hasText = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;

/**
 * A detail route is valid only when its required entity is present.
 * Plain views (home, search, library, …) need no entity.
 */
export function isValidEntry(entry: NavEntry | null | undefined): boolean {
  if (!entry || !isNavView(entry.view)) return false;
  switch (entry.view) {
    case 'playlist':
      return hasText(entry.activePlaylistId);
    case 'artist':
      return hasText(entry.activeArtistName) || hasText(entry.activeArtistTarget?.name);
    case 'album':
      return (
        hasText(entry.activeAlbumData?.id) ||
        (hasText(entry.activeAlbumData?.artist) &&
          hasText(entry.activeAlbumData?.album ?? entry.activeAlbumData?.name))
      );
    case 'track':
      return hasText(entry.activeTrackData?.id) || hasText(entry.activeTrackData?.t);
    case 'mix':
      return hasText(entry.activeMixData?.id);
    default:
      return true;
  }
}

/** Legacy trending views from older installs map back to home. */
export function sanitizeViewName(v: unknown): NavView {
  if (v === 'trending' || v === 'trending-artists' || v === 'trending-albums') return 'home';
  return isNavView(v) ? v : 'home';
}

/**
 * Clean a restored history list: drop unknown views and detail entries
 * whose entity is missing. Always returns at least a home entry.
 */
export function sanitizeHistory(raw: unknown): NavEntry[] {
  if (!Array.isArray(raw)) return [{ view: 'home' }];
  const cleaned: NavEntry[] = [];
  for (const h of raw) {
    if (!h || typeof h !== 'object') continue;
    const e = h as NavEntry;
    // Map legacy/unknown views instead of dropping them.
    const view = sanitizeViewName((e as { view?: unknown }).view);
    const normalized: NavEntry = { ...e, view };
    if (!isValidEntry(normalized)) continue;
    // Collapse consecutive duplicates (e.g. two homes after mapping) so
    // Back/Forward never ping-pongs between identical rows.
    const prev = cleaned[cleaned.length - 1];
    if (prev && JSON.stringify(prev) === JSON.stringify(normalized)) continue;
    cleaned.push(normalized);
  }
  return cleaned.length > 0 ? cleaned : [{ view: 'home' }];
}

/** Max entries persisted to localStorage. */
export const NAV_PERSIST_LIMIT = 25;

/**
 * Slice history for persistence WITHOUT breaking index alignment.
 * Returns the window to save plus the index rebased onto that window.
 */
export function windowHistoryForPersist<T>(history: T[], index: number): {
  history: T[];
  index: number;
} {
  if (history.length <= NAV_PERSIST_LIMIT) {
    return {
      history: history.slice(),
      index: Math.max(0, Math.min(index, history.length - 1)),
    };
  }
  const start = Math.max(0, Math.min(index, history.length - 1) - (NAV_PERSIST_LIMIT - 1));
  const windowed = history.slice(start, start + NAV_PERSIST_LIMIT);
  return {
    history: windowed,
    index: Math.max(0, Math.min(index - start, windowed.length - 1)),
  };
}
