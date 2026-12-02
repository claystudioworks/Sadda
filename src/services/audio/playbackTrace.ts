/**
 * Per-track playback trace + failure report.
 *
 * Every load of a track opens a trace. Each step (resolve start, every
 * source tier tried, stream ready, audio element events, recovery steps,
 * watchdogs) is appended with a millisecond offset. When the track finally
 * plays, the trace is closed quietly. When it fails for good, one complete
 * report is written: to the console, to sadda.log (desktop) and to an
 * in-memory ring the user can read from DevTools:
 *
 *   SaddaLog.playbackFailures()      // all recent reports (newest first)
 *   SaddaLog.lastPlaybackFailure()   // the last one, as text
 *   copy(SaddaLog.lastPlaybackFailure())
 *
 * URLs are always redacted (query strings carry signed tokens / credentials).
 */
import type { Track } from '../../types';
import { redactUrl, writeFileLogBlock } from '../../utils/logger';

const MAX_EVENTS = 200;
const MAX_REPORTS = 20;
const STORAGE_KEY = 'sadda_playback_failures_v1';

export type TraceEventKind =
  | 'select'
  | 'resolve:start'
  | 'resolve:tier'
  | 'resolve:attempt'
  | 'resolve:ok'
  | 'resolve:fail'
  | 'src:set'
  | 'play:call'
  | 'play:ok'
  | 'play:rejected'
  | 'media'
  | 'media:error'
  | 'recovery:plan'
  | 'recovery:resolved'
  | 'recovery:fail'
  | 'watchdog'
  | 'note';

export interface TraceEvent {
  /** ms since the trace opened. */
  t: number;
  kind: TraceEventKind;
  msg: string;
  data?: Record<string, unknown>;
}

export type FailureVerdict =
  | 'no-source'
  | 'resolve-timeout'
  | 'play-rejected'
  | 'recovery-exhausted'
  | 'stopped-after-failures'
  | 'unexpected-throw';

export interface PlaybackFailureReport {
  id: string;
  at: string;
  verdict: FailureVerdict;
  likelyCause: string;
  track: Record<string, unknown>;
  environment: Record<string, unknown>;
  summary: Record<string, unknown>;
  events: TraceEvent[];
}

interface Trace {
  seq: number;
  startedAt: number;
  track: Track;
  events: TraceEvent[];
  closed: boolean;
}

let seqCounter = 0;
let active: Trace | null = null;
let reports: PlaybackFailureReport[] = loadReports();

function loadReports(): PlaybackFailureReport[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_REPORTS) : [];
  } catch {
    return [];
  }
}

function saveReports(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(reports));
  } catch { /* quota: in-memory copy is still there */ }
}

const URL_IN_TEXT = /(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/g;

/** Deep-ish redaction: strings that look like URLs lose their query. */
function scrub(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[…]';
  if (typeof value === 'string') {
    if (value.startsWith('blob:') || value.startsWith('data:')) return `${value.slice(0, 24)}…`;
    return value.replace(URL_IN_TEXT, '$1?…').slice(0, 600);
  }
  if (value instanceof Error) return `${value.name}: ${String(value.message).replace(URL_IN_TEXT, '$1?…')}`;
  if (Array.isArray(value)) return value.slice(0, 30).map((v) => scrub(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrub(v, depth + 1);
    return out;
  }
  return value;
}

export function describeError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`.replace(URL_IN_TEXT, '$1?…');
  if (err && typeof err === 'object') {
    try { return JSON.stringify(err).replace(URL_IN_TEXT, '$1?…').slice(0, 400); } catch { /* fallthrough */ }
  }
  return String(err);
}

/** Open a new trace for `track` (closes any previous one silently). */
export function beginPlaybackTrace(track: Track): number {
  seqCounter += 1;
  active = { seq: seqCounter, startedAt: performance.now(), track, events: [], closed: false };
  traceEvent('select', 'Track selected', {
    title: track.t,
    artist: track.a,
    id: track.id ?? null,
  });
  return seqCounter;
}

function sameTrack(track?: Track | null): boolean {
  if (!active || !track) return !!active;
  return active.track === track || (active.track.id === track.id && active.track.t === track.t);
}

/** Append a step to the active trace. No-op when no trace is open. */
export function traceEvent(
  kind: TraceEventKind,
  msg: string,
  data?: Record<string, unknown>,
  forTrack?: Track | null
): void {
  if (!active || active.closed || !sameTrack(forTrack)) return;
  if (active.events.length >= MAX_EVENTS) active.events.shift();
  active.events.push({
    t: Math.round(performance.now() - active.startedAt),
    kind,
    msg,
    data: data ? (scrub(data) as Record<string, unknown>) : undefined,
  });
}

/**
 * The track is audibly playing. The trace stays open on purpose: a stream
 * that dies mid-song (expired URL, stall) then reports with its full
 * history. Recorded once per (re)start so pause/resume does not spam it.
 */
export function markPlaybackTraceOk(forTrack?: Track | null, data?: Record<string, unknown>): void {
  if (!active || active.closed || !sameTrack(forTrack)) return;
  const last = [...active.events].reverse().find((e) => e.kind === 'play:ok' || e.kind === 'media:error' || e.kind === 'src:set');
  if (last?.kind === 'play:ok') return;
  traceEvent('play:ok', 'Audio is playing', data);
}

/** Snapshot of the audio element for the report. */
export function describeAudioElement(audio: HTMLAudioElement | null | undefined): Record<string, unknown> {
  if (!audio) return { present: false };
  const NETWORK = ['EMPTY', 'IDLE', 'LOADING', 'NO_SOURCE'];
  const READY = ['HAVE_NOTHING', 'HAVE_METADATA', 'HAVE_CURRENT_DATA', 'HAVE_FUTURE_DATA', 'HAVE_ENOUGH_DATA'];
  let buffered: string[] = [];
  try {
    for (let i = 0; i < audio.buffered.length; i++) {
      buffered.push(`${audio.buffered.start(i).toFixed(1)}-${audio.buffered.end(i).toFixed(1)}`);
    }
  } catch { buffered = ['?']; }
  return {
    src: redactUrl(audio.currentSrc || audio.src),
    paused: audio.paused,
    ended: audio.ended,
    currentTime: Number.isFinite(audio.currentTime) ? +audio.currentTime.toFixed(2) : null,
    duration: Number.isFinite(audio.duration) ? +audio.duration.toFixed(2) : String(audio.duration),
    networkState: `${audio.networkState}:${NETWORK[audio.networkState] ?? '?'}`,
    readyState: `${audio.readyState}:${READY[audio.readyState] ?? '?'}`,
    buffered,
    volume: audio.volume,
    muted: audio.muted,
    error: audio.error ? { code: audio.error.code, message: audio.error.message || null } : null,
  };
}

function describeTrack(track: Track): Record<string, unknown> {
  const audioUrl = track.audioUrl;
  let audioUrlKind: string | null = null;
  if (audioUrl) {
    if (audioUrl.startsWith('file:') || /^[a-zA-Z]:[\\/]/.test(audioUrl) || audioUrl.startsWith('/')) audioUrlKind = 'local-file';
    else if (audioUrl.startsWith('blob:')) audioUrlKind = 'blob';
    else if (/preview|itunes|deezer|mzstatic/i.test(audioUrl)) audioUrlKind = 'preview';
    else audioUrlKind = 'remote';
  }
  return scrub({
    title: track.t,
    artist: track.a,
    album: track.album ?? null,
    id: track.id ?? null,
    sourceTrackId: track.sourceTrackId ?? null,
    originalTitle: track.originalTitle ?? null,
    originalArtist: track.originalArtist ?? null,
    durationSec: track.durationSec ?? null,
    displayDuration: track.d ?? null,
    explicit: track.explicit ?? null,
    audioUrl: audioUrl ? redactUrl(audioUrl) : null,
    audioUrlKind,
    hasCover: !!track.coverUrl,
  }) as Record<string, unknown>;
}

function describeEnvironment(): Record<string, unknown> {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const conn = (nav as unknown as { connection?: { effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean } } | null)?.connection;
  return {
    online: nav?.onLine ?? null,
    tauri: typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window,
    userAgent: nav?.userAgent ?? null,
    connection: conn ? { type: conn.effectiveType, downlinkMbps: conn.downlink, rttMs: conn.rtt, saveData: conn.saveData } : null,
    visibility: typeof document !== 'undefined' ? document.visibilityState : null,
  };
}

/**
 * Best-effort plain-language guess at the root cause, from the verdict and
 * what the trace saw. Shown first in the report so a reader does not have
 * to decode MediaError codes.
 */
function guessCause(verdict: FailureVerdict, events: TraceEvent[], env: Record<string, unknown>): string {
  if (env.online === false) return 'Device is offline: no network connection was available.';
  const attempts = events.filter((e) => e.kind === 'resolve:attempt');
  const errors = attempts.filter((e) => e.data?.result === 'error');
  const mediaErrors = events.filter((e) => e.kind === 'media:error');
  const lastMedia = mediaErrors[mediaErrors.length - 1]?.data;
  const failure = typeof lastMedia?.failure === 'string' ? lastMedia.failure : null;

  switch (verdict) {
    case 'resolve-timeout': {
      // The last tier that started without reporting back is the one
      // that held the deadline.
      const started = events.filter((e) => e.kind === 'resolve:tier');
      const stuck = started[started.length - 1];
      const answered = stuck && attempts.some((a) => a.t >= stuck.t && a.data?.tier === stuck.data?.tier);
      if (stuck && !answered) {
        return `Source resolution passed the deadline while the "${String(stuck.data?.tier)}" tier was still waiting (started at +${stuck.t}ms, never answered). That backend is slow or hanging; check the Rust side of sadda.log for the same timestamp.`;
      }
      return 'Source resolution took longer than the deadline. The backend (yt-dlp / YouTube Music / SoundCloud) is slow or hanging; check the Rust side of sadda.log for the same timestamp.';
    }
    case 'no-source': {
      if (attempts.length === 0) return 'No source tier ran at all (all tiers excluded, or the backend is unavailable).';
      if (errors.length === attempts.length) {
        const detail = String(errors[0]?.data?.detail ?? '');
        if (/sign in|login|age|confirm your age/i.test(detail)) return 'Every source errored; the video is age-restricted or needs sign-in.';
        if (/429|too many|rate/i.test(detail)) return 'Every source errored with rate limiting (HTTP 429). Wait and retry.';
        if (/403|forbidden|po.?token|bot/i.test(detail)) return 'Every source errored with 403 / bot check: YouTube rejected the request (stale PO token or blocked client).';
        if (/timed out|timeout/i.test(detail)) return 'Every source errored with a timeout: network or backend is slow.';
        return `Every source tier threw an error. First error: ${detail || 'unknown'}`;
      }
      return 'Every source tier answered but none found a match for this title/artist (catalog-only track, or the metadata does not match any upload).';
    }
    case 'play-rejected':
      return 'The audio element refused to start playback (play() was rejected) even though a stream URL was resolved.';
    case 'recovery-exhausted':
    case 'stopped-after-failures':
      if (failure === 'url-rejected') return 'Resolved stream URLs were refused by the server (expired signature, 403/404). Every refresh/fallback also failed.';
      if (failure === 'codec') return 'The stream downloaded but could not be decoded (unsupported codec/container or corrupt data).';
      if (failure === 'stall') return 'Streams started but data stopped arriving (stalled buffering) on every source tried.';
      if (failure === 'cache') return 'The cached copy was stale or corrupt, and fresh resolutions also failed.';
      if (failure === 'network') return 'The connection to the stream host failed (network error) on every attempt.';
      return 'Every recovery attempt (refresh + fallback tiers) failed.';
    case 'unexpected-throw':
      return 'A bug in the player: the load threw an exception. See the error in the events.';
  }
}

function formatReport(r: PlaybackFailureReport): string {
  const lines: string[] = [];
  lines.push(`════════ PLAYBACK FAILURE ${r.id} ════════`);
  lines.push(`When:      ${r.at}`);
  lines.push(`Verdict:   ${r.verdict}`);
  lines.push(`Cause:     ${r.likelyCause}`);
  lines.push(`Track:     ${JSON.stringify(r.track)}`);
  lines.push(`Env:       ${JSON.stringify(r.environment)}`);
  lines.push(`Summary:   ${JSON.stringify(r.summary)}`);
  lines.push('Timeline:');
  for (const e of r.events) {
    const t = `+${String(e.t).padStart(6, ' ')}ms`;
    lines.push(`  ${t}  ${e.kind.padEnd(18, ' ')} ${e.msg}${e.data ? `  ${JSON.stringify(e.data)}` : ''}`);
  }
  lines.push(`════════ END ${r.id} ════════`);
  return lines.join('\n');
}

/**
 * The track failed for good: write the full report. Safe to call more than
 * once per trace (only the first call reports).
 */
export function reportPlaybackFailure(
  verdict: FailureVerdict,
  extra?: Record<string, unknown>,
  forTrack?: Track | null
): PlaybackFailureReport | null {
  const trace = active;
  const track = forTrack ?? trace?.track ?? null;
  if (!track) return null;
  if (trace && trace.closed && sameTrack(track)) return null;

  const events = trace && sameTrack(track) ? [...trace.events] : [];
  if (trace && sameTrack(track)) trace.closed = true;

  const env = describeEnvironment();
  const attempts = events.filter((e) => e.kind === 'resolve:attempt');
  const recoveries = events.filter((e) => e.kind === 'recovery:plan');
  const mediaErrors = events.filter((e) => e.kind === 'media:error');
  const report: PlaybackFailureReport = {
    id: `PF-${Date.now().toString(36)}-${(trace?.seq ?? 0).toString(36)}`,
    at: new Date().toISOString(),
    verdict,
    likelyCause: guessCause(verdict, events, env),
    track: describeTrack(track),
    environment: env,
    summary: scrub({
      totalMs: events.length ? events[events.length - 1].t : 0,
      tiersTried: attempts.map((a) => `${a.data?.tier}:${a.data?.result}${a.data?.ms != null ? `(${a.data.ms}ms)` : ''}`),
      mediaErrors: mediaErrors.length,
      recoveryAttempts: recoveries.length,
      ...extra,
    }) as Record<string, unknown>,
    events,
  };

  reports = [report, ...reports].slice(0, MAX_REPORTS);
  saveReports();

  const text = formatReport(report);
  // Console: one collapsible group with the readable text + the raw object.
  try {
    console.groupCollapsed(`%c[Sadda][PlaybackFailure] ${report.verdict}: "${track.t}" by "${track.a}" — ${report.likelyCause}`, 'color:#ef4444;font-weight:bold;');
    console.log(text);
    console.log(report);
    console.groupEnd();
  } catch { /* console unavailable */ }
  // File log (desktop): the whole block, so bug reports carry it.
  writeFileLogBlock('error', 'PlaybackFailure', text);
  return report;
}

export function getPlaybackFailureReports(): PlaybackFailureReport[] {
  return [...reports];
}

export function getLastPlaybackFailureText(): string {
  return reports[0] ? formatReport(reports[0]) : 'No playback failures recorded.';
}

export function clearPlaybackFailureReports(): void {
  reports = [];
  saveReports();
}

if (typeof window !== 'undefined') {
  const w = window as unknown as { SaddaLog?: Record<string, unknown> };
  w.SaddaLog = w.SaddaLog ?? {};
  Object.assign(w.SaddaLog, {
    playbackFailures: getPlaybackFailureReports,
    lastPlaybackFailure: getLastPlaybackFailureText,
    clearPlaybackFailures: clearPlaybackFailureReports,
  });
}
