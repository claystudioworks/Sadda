/**
 * Provider contract — mirrors Sonora `crates/music/src/lib.rs::LyricsProvider`.
 */
import type { LyricsHit, LyricsQuery } from '../types';

export interface LyricsProvider {
  readonly name: string;
  search(query: LyricsQuery): Promise<LyricsHit[]>;
}

/** Sonora user-agent shared by the catalogue providers. */
export const SONORA_AGENT = 'sadda/1.0.2 (https://github.com/sonorahq/sonora)';
