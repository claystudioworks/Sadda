/**
 * Track id construction rules (Phase 1 of the identity cleanup).
 *
 * A track id is `<prefix>_<native platform id>`, and nothing else: no
 * timestamps, no list positions, no random suffixes. The same song from the
 * same platform must get the same id every time it is seen, because likes,
 * the stream cache and recommendations key off it. Duplicates inside one list
 * are told apart by position (`queueSlotId`, row index), never by the id.
 *
 * No native id → no id (`undefined`). Callers fall back to name keys
 * explicitly instead of inventing an id that collides or never matches.
 */

export type TrackIdPrefix = 'yt' | 'sc' | 'dz' | 'it' | 'sp' | 'tidal' | 'local';

export function platformTrackId(
  prefix: TrackIdPrefix,
  nativeId: string | number | null | undefined,
): string | undefined {
  if (nativeId === null || nativeId === undefined || nativeId === 0) return undefined;
  const raw = String(nativeId).trim();
  if (!raw) return undefined;
  const p = `${prefix}_`;
  return raw.startsWith(p) ? raw : `${p}${raw}`;
}

/**
 * Local file id = its filesystem path, the same value the Rust local scanner
 * (`local_scanner.rs`) stores, so a dropped file and a scanned file are one
 * track. `file://` URIs are turned back into the path.
 */
export function localTrackId(ref: string): string {
  const raw = ref.trim();
  if (!/^file:\/\//i.test(raw)) return raw;
  let path = decodeURIComponent(raw.replace(/^file:\/\//i, ''));
  // file:///C:/x → C:/x (drive-letter paths lose the leading slash)
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  return path;
}

/**
 * YouTube video ids are exactly 11 chars of [A-Za-z0-9_-]. Older builds
 * appended `_<index>` and/or `_<13-digit timestamp>` to them; those suffixes
 * are stripped here so the exact video can still be resolved.
 */
const YT_ID_RE = /^yt_([A-Za-z0-9_-]{11})(?:_\d{1,6})?(?:_\d{13})?$/;

export function youTubeVideoIdFromTrackId(id: string | null | undefined): string | null {
  if (!id) return null;
  const m = YT_ID_RE.exec(id.trim());
  return m ? m[1] : null;
}
