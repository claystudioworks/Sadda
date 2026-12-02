/**
 * Sadda Debug Logging System
 *
 * Central leveled + tagged logger used across the whole app so every subsystem
 * prints structured, greppable output to the console.
 *
 * ## Quick start
 *   import { createLogger } from '../utils/logger';
 *   const log = createLogger('Player');
 *   log.info('Resolving stream', { title });
 *   log.warn('Cache miss', key);
 *   log.error('Failed', err);
 *   log.time('stream.resolve');
 *   log.timeEnd('stream.resolve');
 *
 * ## Levels
 *   debug < info < warn < error
 *
 * ## Runtime control
 *   localStorage['sadda_log_level'] = 'debug' | 'info' | 'warn' | 'error' | 'silent'
 *   window.SaddaLog.setLevel('debug')   // change live from DevTools
 *   window.SaddaLog.getLevel()
 *   window.SaddaLog.setEnabled(false)   // master kill-switch
 *
 * Default: 'debug' in dev, 'info' in production builds.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
  silent: 99,
};

const STORAGE_KEY = 'sadda_log_level';

const LEVEL_STYLE: Record<string, string> = {
  debug: 'color: #8b5cf6; font-weight: bold;',
  info: 'color: #3b82f6; font-weight: bold;',
  warn: 'color: #f59e0b; font-weight: bold;',
  error: 'color: #ef4444; font-weight: bold;',
};

function readStoredLevel(): LogLevel | null {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && saved in LEVEL_ORDER) return saved as LogLevel;
  } catch { /* storage unavailable */ }
  return null;
}

function defaultLevel(): LogLevel {
  const stored = readStoredLevel();
  if (stored) return stored;
  try {
    if (import.meta.env.DEV) return 'debug';
  } catch { /* not a vite build */ }
  return 'info';
}

let currentLevel: LogLevel = defaultLevel();
let enabled = true;

const ts = (): string => {
  const d = new Date();
  return d.toISOString().slice(11, 23);
};

const fmt = (level: LogLevel, tag: string, msg: string): string => {
  return `%c[Sadda][${ts()}][${level.toUpperCase()}][${tag}] ${msg}`;
};

// Console hygiene: identical warn/debug lines within a short window print once
// (StrictMode double-effects and retry pairs no longer spam the console).
// Errors are never deduped. First arg shapes are folded into the key so the
// same message with different payloads still prints.
const DEDUPE_WINDOW_MS = 5000;
const recentLogs = new Map<string, number>();

// ── File log forwarding ─────────────────────────────────────────────────────
// Desktop release builds hide DevTools, so console output is invisible to the
// people filing bugs. The sadda.log file users attach (Settings → Account)
// only held Rust-side lines — none of the player's own decisions (stream
// ready, play() rejected, audio element errors, recovery). Forward warn/error
// from every tag, plus info from the playback tags, to the Rust log plugin.
// URLs are stripped of query strings first: they can carry signed tokens.
const FILE_LOG_LEVEL: Partial<Record<LogLevel, number>> = { info: 3, warn: 4, error: 5 }; // tauri-plugin-log LogLevel
const FILE_LOG_INFO_TAGS = new Set(['Player', 'AudioResolver']);
const URL_QUERY_RE = /(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/g;

const describeArg = (a: unknown): string => {
  if (a instanceof Error) return `${a.name}: ${a.message}`;
  if (typeof a === 'string') return a;
  try { return JSON.stringify(a) ?? String(a); } catch { return String(a); }
};

const forwardToFileLog = (level: LogLevel, tag: string, msg: string, args: unknown[], maxLen = 2000) => {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
  const fileLevel = FILE_LOG_LEVEL[level];
  if (!fileLevel || (level === 'info' && !FILE_LOG_INFO_TAGS.has(tag))) return;
  const detail = args.map(describeArg).join(' ');
  const message = `[${tag}] ${msg}${detail ? ` ${detail}` : ''}`
    .replace(URL_QUERY_RE, '$1?…')
    .slice(0, maxLen);
  import('@tauri-apps/api/core')
    .then(({ invoke }) => invoke('plugin:log|log', { level: fileLevel, message }))
    .catch(() => { /* logging must never throw */ });
};

const write = (level: LogLevel, tag: string, msg: string, args: unknown[]) => {
  if (!enabled) return;
  if (LEVEL_ORDER[level] < LEVEL_ORDER[currentLevel]) return;
  if (level === 'warn' || level === 'debug') {
    let fingerprint = '';
    try {
      fingerprint = `${level}:${tag}:${msg}:${JSON.stringify(args).slice(0, 200)}`;
    } catch {
      fingerprint = `${level}:${tag}:${msg}`;
    }
    const now = Date.now();
    const last = recentLogs.get(fingerprint);
    if (last !== undefined && now - last < DEDUPE_WINDOW_MS) return;
    recentLogs.set(fingerprint, now);
    if (recentLogs.size > 200) {
      const oldest = recentLogs.keys().next().value;
      if (oldest !== undefined) recentLogs.delete(oldest);
    }
  }
  const method =
    level === 'error' ? console.error
    : level === 'warn' ? console.warn
    : level === 'info' ? console.info
    : console.debug;

  if (args.length === 0) {
    (method as (...a: unknown[]) => void).call(console, fmt(level, tag, msg), LEVEL_STYLE[level]);
  } else {
    (method as (...a: unknown[]) => void).call(console, fmt(level, tag, msg), LEVEL_STYLE[level], ...args);
  }
  forwardToFileLog(level, tag, msg, args);
};

/**
 * Write a (possibly long, multi-line) block straight to sadda.log without
 * echoing it to the console. Used for full diagnostic reports, which print
 * to the console themselves in a collapsible group.
 */
export const writeFileLogBlock = (level: Exclude<LogLevel, 'debug' | 'silent'>, tag: string, text: string): void => {
  if (!enabled) return;
  forwardToFileLog(level, tag, text, [], 24000);
};

export interface TaggedLogger {
  debug: (msg: string, ...args: unknown[]) => void;
  info: (msg: string, ...args: unknown[]) => void;
  warn: (msg: string, ...args: unknown[]) => void;
  error: (msg: string, ...args: unknown[]) => void;
  time: (label: string) => void;
  timeEnd: (label: string) => void;
}

export const createLogger = (tag: string): TaggedLogger => ({
  debug: (msg, ...args) => write('debug', tag, msg, args),
  info: (msg, ...args) => write('info', tag, msg, args),
  warn: (msg, ...args) => write('warn', tag, msg, args),
  error: (msg, ...args) => write('error', tag, msg, args),
  time: (label) => {
    if (enabled && LEVEL_ORDER['debug'] >= LEVEL_ORDER[currentLevel]) {
      console.time(`[Sadda][${tag}] ${label}`);
    }
  },
  timeEnd: (label) => {
    if (enabled && LEVEL_ORDER['debug'] >= LEVEL_ORDER[currentLevel]) {
      console.timeEnd(`[Sadda][${tag}] ${label}`);
    }
  },
});

export const logger = {
  setLevel(level: LogLevel): void {
    currentLevel = level;
    try {
      if (level === 'silent') localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, level);
    } catch { /* storage unavailable */ }
    console.info(`[Sadda][Logger] Log level set to "${level}"`);
  },
  getLevel(): LogLevel {
    return currentLevel;
  },
  setEnabled(value: boolean): void {
    enabled = value;
    console.info(`[Sadda][Logger] Logging ${value ? 'enabled' : 'disabled'}`);
  },
};

// Expose runtime controls on the window object for DevTools use
if (typeof window !== 'undefined') {
  (window as unknown as { SaddaLog: typeof logger }).SaddaLog = logger;
}

/**
 * Strip the query string and fragment from a URL before logging it. Stream
 * URLs carry credentials (Subsonic `u`/`t`/`s`) and signed tokens (YouTube),
 * and logs end up in bug reports.
 */
export function redactUrl(url: string | null | undefined): string {
  if (!url) return 'N/A';
  const cut = url.search(/[?#]/);
  const base = cut === -1 ? url : url.slice(0, cut);
  const trimmed = base.length > 120 ? `${base.slice(0, 120)}…` : base;
  return cut === -1 ? trimmed : `${trimmed}?…`;
}
