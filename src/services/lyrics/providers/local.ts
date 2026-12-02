/**
 * Local provider — mirrors Sonora `crates/music/src/local/lyrics.rs`.
 *
 * Sonora reads the `.lrc` sidecar beside the file, else the file's own tags
 * (trust 100: wins a tie against most services without outranking a better
 * kind of sheet). There is no file path in this web client, so the embedded
 * lyrics riding on the track (`track.lyrics` / `track.syncedLyrics`, already
 * parsed) are the tags equivalent; sidecars/tags on disk stay covered by the
 * Tauri Rust chain. The store mints the LOCAL hit (see `store.ts`); this
 * provider answers nothing further for any other track.
 */
import type { LyricsHit, LyricsQuery } from '../types';
import { LOCAL } from '../types';
import type { LyricsProvider } from './types';

export const LOCAL_TRUST = 100;

export class LocalLyricsProvider implements LyricsProvider {
  readonly name = LOCAL;

  async search(_query: LyricsQuery): Promise<LyricsHit[]> {
    return [];
  }
}
