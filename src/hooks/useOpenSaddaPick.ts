import { useCallback, useState } from 'react';
import { usePlayerStatic } from '../context/PlayerContext';
import { SaddaPick, fetchSaddaPickTracks } from '../data/saddaPicks';
import { createLogger } from '../utils/logger';

const log = createLogger('SaddaPicks');

/**
 * Opens a Sadda Pick as a real playlist page (the same playlist detail view
 * used for user playlists). On first open the artist's tracks are fetched
 * and a local playlist is created with the pick's designed cover; later
 * opens just navigate to the existing playlist.
 */
export function useOpenSaddaPick() {
  const { playlists, createPlaylist, openPlaylist, showToast, language } = usePlayerStatic();
  const [openingId, setOpeningId] = useState<string | null>(null);

  const openPick = useCallback(async (pick: SaddaPick) => {
    // Already created before? Just navigate to it like any user playlist.
    if (playlists.some((p) => p.id === pick.id)) {
      openPlaylist(pick.id);
      return;
    }

    if (openingId) return;
    setOpeningId(pick.id);
    try {
      const tracks = await fetchSaddaPickTracks(pick);
      if (!tracks || tracks.length === 0) {
        showToast(
          language === 'ar'
            ? `تعذر تحميل قائمة "${pick.artist}" حالياً، حاول مجدداً`
            : `Could not load the "${pick.artist}" playlist right now, please try again`,
          { duration: 4000 }
        );
        return;
      }
      // createPlaylist opens the new playlist page automatically
      createPlaylist({
        id: pick.id,
        title: `Sadda Picks · ${pick.artist}`,
        titleAr: `اختيارات سعدا · ${pick.artist}`,
        desc: language === 'ar' ? pick.descriptionAr : pick.descriptionEn,
        coverUrl: pick.coverUrl,
        initialCustomTracks: tracks,
        silent: true,
      });
      openPlaylist(pick.id);
      log.info('Opened Sadda Pick as playlist', { pickId: pick.id, tracks: tracks.length });
    } finally {
      setOpeningId(null);
    }
  }, [playlists, openingId, createPlaylist, openPlaylist, showToast, language]);

  return { openPick, openingId };
}
