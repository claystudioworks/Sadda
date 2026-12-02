// Local, dependency-free Tauri detection (avoids circular imports with tauriBackend)
const isTauri = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

import { createLogger } from './logger';

const _log = createLogger('localFile');

const log = {
  debug: (...args: unknown[]) => _log.debug('[localFile]', ...args),
  warn: (...args: unknown[]) => _log.warn('[localFile]', ...args),
};

/**
 * Detect whether a URL or string refers to a local file — either a `file://` URI
 * or a raw absolute OS path (Windows `C:\...` / Unix `/...`).
 */
export const looksLikeLocalFile = (p: string): boolean => {
  if (p.startsWith('file://')) return true;
  if (/^https?:|blob:|data:/.test(p)) return false;
  // Windows drive path (C:\ or C:/) or POSIX absolute path
  return /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('/');
};

/**
 * Convert a local file reference (`file://` URI or raw OS path) into a URL the
 * WebView can actually load. Uses Tauri's asset protocol (`convertFileSrc`),
 * which works identically on Windows, macOS and Linux. Non-local URLs are
 * returned unchanged; outside Tauri (web build), `file://` URIs are returned as-is.
 */
export const localFileToPlayableUrl = async (
  ref: string | null | undefined
): Promise<string | null> => {
  if (!ref) return null;
  if (!looksLikeLocalFile(ref)) return ref;
  if (!isTauri()) return ref;
  try {
    const { convertFileSrc } = await import('@tauri-apps/api/core');
    let filePath = ref;
    if (ref.startsWith('file://')) {
      // file:///C:/a/b.mp3 -> C:/a/b.mp3 ; file:///home/a.mp3 -> /home/a.mp3
      const pathname = decodeURIComponent(new URL(ref).pathname);
      filePath = /^\/[a-zA-Z]:\//.test(pathname) ? pathname.slice(1) : pathname;
    }
    log.debug('converting via asset protocol', { from: ref });
    return convertFileSrc(filePath);
  } catch (e) {
    log.warn('conversion failed, falling back to original', e);
    return ref;
  }
};
