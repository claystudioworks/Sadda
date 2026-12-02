import { useEffect, useMemo, useState } from 'react';

import type { Track } from '../types';
import { getPlayEvents, type StoredPlayEvent } from '../services/recommendation/playEventsService';

export interface TrackListenStat {
  plays: number;
  /** Newest listen timestamp (ms since epoch), 0 when never played. */
  lastPlayedMs: number;
  totalMs: number;
}

function norm(s: string | undefined | null): string {
  return (s || '').trim().toLowerCase();
}

/** Key used to match an event to a library track (title + artist, both normalized). */
export function listenKeyFor(title: string, artist: string): string {
  return `${norm(artist)}:::${norm(title)}`;
}

export function listenKeyForTrack(track: Track): string {
  return listenKeyFor(track.t, track.a);
}

/**
 * Sonora-style per-song listening stats for song listings.
 *
 * Loads the granular play-event log once (SQLite → Supabase → localStorage)
 * and aggregates per song: play count + newest listen timestamp + total ms.
 * Matching is by normalized `artist ::: title` plus raw `track_id`, so
 * re-imported library copies still accumulate onto the same row.
 */
export function useTrackListeningStats(depsKey = '') {
  const [events, setEvents] = useState<StoredPlayEvent[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoaded(false);
    getPlayEvents(365, 2000)
      .then((rows) => {
        if (!cancelled) {
          setEvents(Array.isArray(rows) ? rows : []);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEvents([]);
          setLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [depsKey]);

  const statsByKey = useMemo(() => {
    const map = new Map<string, TrackListenStat>();
    for (const e of events) {
      if (!e) continue;
      // Skipped previews (<30s and <50% completion) don't count as listens.
      if (e.skipped) continue;
      const ts = new Date(e.started_at).getTime();
      if (isNaN(ts)) continue;
      const keys = new Set<string>();
      if (e.track_title || e.artist_name) keys.add(listenKeyFor(e.track_title, e.artist_name));
      if (e.track_id) keys.add(`id:${norm(e.track_id)}`);
      for (const k of keys) {
        const cur = map.get(k);
        if (!cur) {
          map.set(k, {
            plays: 1,
            lastPlayedMs: ts,
            totalMs: Math.max(0, e.ms_played || 0),
          });
        } else {
          cur.plays += 1;
          if (ts > cur.lastPlayedMs) cur.lastPlayedMs = ts;
          cur.totalMs += Math.max(0, e.ms_played || 0);
        }
      }
    }
    return map;
  }, [events]);

  const getStats = useMemo(() => {
    return (track: Track): TrackListenStat | undefined => {
      const byTitle = statsByKey.get(listenKeyForTrack(track));
      if (byTitle) return byTitle;
      if (track.id) return statsByKey.get(`id:${norm(track.id)}`);
      return undefined;
    };
  }, [statsByKey]);

  return { statsByKey, getStats, loaded };
}

/** Compact relative label for a last-played timestamp ("2h ago", "Yesterday", "Oct 12"). */
export function formatLastPlayed(ms: number | null | undefined, language: 'en' | 'ar' = 'en'): string {
  const isAr = language === 'ar';
  if (!ms || ms <= 0) return isAr ? '—' : '—';
  const diffMs = Math.max(0, Date.now() - ms);
  const diffMin = Math.floor(diffMs / 60000);
  const diffHrs = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHrs / 24);
  if (diffMin < 1) return isAr ? 'الآن' : 'Just now';
  if (diffMin < 60) return isAr ? `منذ ${diffMin} د` : `${diffMin}m ago`;
  if (diffHrs < 24) return isAr ? `منذ ${diffHrs} س` : `${diffHrs}h ago`;
  if (diffDays === 1) return isAr ? 'أمس' : 'Yesterday';
  if (diffDays < 7) return isAr ? `منذ ${diffDays} أيام` : `${diffDays}d ago`;
  const d = new Date(ms);
  if (isNaN(d.getTime())) return isAr ? '—' : '—';
  return d.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', { month: 'short', day: 'numeric' });
}
