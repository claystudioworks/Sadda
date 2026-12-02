// Extracted verbatim from PlaybackProvider (PlaybackContext.tsx): one slice of the
// provider body, hook order unchanged.
import type { LyricsStore } from '../../services/lyrics/index';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { type LyricsResult } from '../../services/metadata/lyrics';
import { hitToLegacy, sharedLyricsStore, type LyricsHit, type LyricsState } from '../../services/lyrics/index';

export function usePlaybackLyrics(): { currentLyrics: LyricsResult | null; setCurrentLyrics: (value: React.SetStateAction<LyricsResult | null>) => void; lyricsStoreRef: React.RefObject<LyricsStore>; lyricsState: { kind: 'idle'; } | { kind: 'loading'; } | { kind: 'ready'; } | { kind: 'instrumental'; } | { kind: 'missing'; } | { kind: 'failed'; reason: string; }; setLyricsState: (value: React.SetStateAction<LyricsState>) => void; lyricHits: LyricsHit[]; setLyricHits: (value: React.SetStateAction<LyricsHit[]>) => void; currentLyricHit: LyricsHit | undefined; setCurrentLyricHit: (value: React.SetStateAction<LyricsHit | undefined>) => void; lyricsRevision: number; chooseLyric: (index: number) => void } {
  const [currentLyrics, setCurrentLyrics] = useState<LyricsResult | null>(null);
  // ── Lyrics engine (Sonora `state::Lyrics` port) ─────────────────────────
  // The shared store owns follow/prefetch/paint/remember; this effect mirrors
  // its current hit into the legacy `currentLyrics` shape existing UI reads.
  const lyricsStoreRef = useRef(sharedLyricsStore());
  const [lyricsState, setLyricsState] = useState<LyricsState>(() => lyricsStoreRef.current.state);
  const [lyricHits, setLyricHits] = useState<LyricsHit[]>(() => lyricsStoreRef.current.hits);
  const [currentLyricHit, setCurrentLyricHit] = useState<LyricsHit | undefined>(() => lyricsStoreRef.current.current());
  const [lyricsRevision, setLyricsRevision] = useState<number>(() => lyricsStoreRef.current.revision);
  const chooseLyric = useCallback((index: number) => {
    lyricsStoreRef.current.choose(index);
  }, []);
  useEffect(() => {
    const store = lyricsStoreRef.current;
    store.setOnChange(() => {
      const hit = store.current();
      const state = store.state;
      setLyricsState(state);
      setLyricHits([...store.hits]);
      setCurrentLyricHit(hit);
      setLyricsRevision(store.revision);
      if (hit) {
        const legacy = hitToLegacy(hit);
        if (state.kind === 'instrumental' && !legacy.plainLyrics && !(legacy.syncedLyrics?.length)) {
          setCurrentLyrics({ ...legacy, plainLyrics: '♪ Instrumental ♪', instrumental: true });
        } else {
          setCurrentLyrics(legacy);
        }
      } else if (state.kind === 'loading') {
        setCurrentLyrics((prev) => (prev === null ? prev : null));
      } else if (state.kind === 'instrumental') {
        setCurrentLyrics({ plainLyrics: '♪ Instrumental ♪', instrumental: true });
      } else {
        setCurrentLyrics({});
      }
    });
    return () => { store.setOnChange(undefined); };
  }, []);

  return { currentLyrics, setCurrentLyrics, lyricsStoreRef, lyricsState, setLyricsState, lyricHits, setLyricHits, currentLyricHit, setCurrentLyricHit, lyricsRevision, chooseLyric };
}
