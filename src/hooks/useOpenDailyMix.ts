import { useCallback } from 'react';
import { usePlayerStatic } from '../context/PlayerContext';
import { DailyMixData } from '../types';

/**
 * Opens a mix in the dedicated Mix view (own treatment — mixes are a
 * first-class entity like albums and playlists, never laundered into
 * fake playlists and never rendered as albums).
 */
export function useOpenDailyMix() {
  const { openMix } = usePlayerStatic();

  return useCallback(
    (mix: DailyMixData) => {
      openMix(mix);
    },
    [openMix]
  );
}
