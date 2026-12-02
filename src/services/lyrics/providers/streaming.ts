/**
 * Spotify + YouTube Music providers — mirror Sonora
 * `crates/music/src/spotify/lyrics.rs` and
 * `crates/music/src/youtube/lyrics.rs`.
 *
 * Both need privileged sessions in Sonora (librespot restore / InnerTube
 * guest client). In this web client the Spotify direct-id path delegates to
 * the Tauri `spotify_sonora_lyrics` command the app already ships (Premium
 * syllable sheets); catalogue search needs a session, so it yields nothing
 * here. YouTube sheets ride the Tauri Rust chain (`fetch_lyrics` takes the
 * video id); the web provider yields nothing rather than guessing.
 */
import type { LyricsHit, LyricsQuery } from '../types';
import { catalogHit } from '../catalog';
import type { LyricsProvider } from './types';

export const SPOTIFY_SOURCE = 'Spotify';
export const YOUTUBE_SOURCE = 'YouTube Music';

interface LegacySyncedLine {
  time: number;
  text: string;
  end?: number;
  secondary?: string;
  words?: Array<{ start: number; end: number; text: string }>;
}

interface LegacyLyricsResult {
  plainLyrics?: string;
  syncedLyrics?: LegacySyncedLine[];
  instrumental?: boolean;
  writers?: string[];
}

function toHit(source: string, query: LyricsQuery, res: LegacyLyricsResult): LyricsHit | undefined {
  if (res.syncedLyrics && res.syncedLyrics.length > 0) {
    return {
      ...catalogHit(source, query, {
        kind: 'synced',
        lines: res.syncedLyrics.map((l) => ({
          start: l.time,
          end: l.end,
          text: l.text,
          words: l.words,
          secondary: l.secondary
            ? [{ start: l.time, end: l.end, text: l.secondary }]
            : [],
          voice: 'lead' as const,
        })),
      }),
      instrumental: !!res.instrumental,
      writers: res.writers ?? [],
    };
  }
  if (res.plainLyrics?.trim()) {
    return {
      ...catalogHit(source, query, { kind: 'plain', text: res.plainLyrics.trim() }),
      instrumental: !!res.instrumental,
      writers: res.writers ?? [],
    };
  }
  if (res.instrumental) {
    return {
      ...catalogHit(source, query, { kind: 'plain', text: '' }),
      instrumental: true,
      writers: res.writers ?? [],
    };
  }
  return undefined;
}

async function tauriInvoke<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

function isTauri(): boolean {
  try {
    return typeof window !== 'undefined' &&
      ( '__TAURI_INTERNALS__' in window || '__TAURI__' in window);
  } catch {
    return false;
  }
}

export class SpotifyLyricsProvider implements LyricsProvider {
  readonly name = SPOTIFY_SOURCE;

  async search(query: LyricsQuery): Promise<LyricsHit[]> {
    const id = query.track && query.track.provider === 'spotify' ? query.track.id : undefined;
    if (!id || !isTauri()) return [];
    const trackId = id.startsWith('sp_') ? id : `sp_${id}`;
    try {
      const res = await tauriInvoke<LegacyLyricsResult | null>('spotify_sonora_lyrics', { trackId });
      if (!res) return [];
      const hit = toHit(SPOTIFY_SOURCE, query, res);
      return hit ? [hit] : [];
    } catch {
      return [];
    }
  }
}

export class YouTubeLyricsProvider implements LyricsProvider {
  readonly name = YOUTUBE_SOURCE;

  async search(_query: LyricsQuery): Promise<LyricsHit[]> {
    return [];
  }
}
