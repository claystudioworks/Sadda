import { useState, useEffect, useCallback } from 'react';

import { Track } from '../../types';

import { TauriBackendService } from '../../utils/tauriBackend';

import type { LibraryValue } from '../LibraryContext';
import { showToast, languageForToast } from './toast';
import { createLogger, redactUrl } from '../../utils/logger';
import { playbackTrackKey } from '../../utils/identity';

const log = createLogger('Library');

export function useDownloads({ clearTrackSelection, getSelectedTracks }: { clearTrackSelection: LibraryValue['clearTrackSelection']; getSelectedTracks: LibraryValue['getSelectedTracks'] }) {
  const [downloadedTracks, setDownloadedTracks] = useState<Track[]>(() => {
    try {
      const saved = localStorage.getItem('sadda_downloaded_tracks');
      if (saved) return JSON.parse(saved);
    } catch { }
    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem('sadda_downloaded_tracks', JSON.stringify(downloadedTracks));
    } catch { }
  }, [downloadedTracks]);

  const [downloadingTrackKeys, setDownloadingTrackKeys] = useState<Set<string>>(new Set());

  const downloadTrack = useCallback(async (track: Track, silentToast: boolean = false) => {
    if (!track) return;
    const trackKey = playbackTrackKey(track);
    if (downloadingTrackKeys.has(trackKey)) return;
    const lang = languageForToast();

    log.info('Download started', { title: track.t, artist: track.a });
    setDownloadingTrackKeys((prev) => new Set(prev).add(trackKey));
    if (!silentToast) {
      showToast(
        lang === 'ar' ? `جاري تحميل "${track.t}"...` : `Downloading "${track.t}"...`,
        'info'
      );
    }

    try {
      let streamUrl = track.audioUrl;
      if (!streamUrl) {
        streamUrl = (await TauriBackendService.resolveDownloadStream(track)) || '';
      }

      if (!streamUrl) {
        if (!silentToast) {
          showToast(
            lang === 'ar' ? `تعذر العثور على رابط لـ "${track.t}"` : `Could not resolve audio for "${track.t}"`,
            'error'
          );
        }
        setDownloadingTrackKeys((prev) => {
          const next = new Set(prev);
          next.delete(trackKey);
          return next;
        });
        return;
      }

      const filePath = await TauriBackendService.downloadTrack(track, streamUrl);

      const downloadedTrack: Track = {
        ...track,
        id: track.id || `dl_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        audioUrl: filePath && (filePath.includes('/') || filePath.includes('\\')) ? filePath : streamUrl,
      };

      setDownloadedTracks((prev) => {
        const exists = prev.some(
          (t) => (t.id && downloadedTrack.id && t.id === downloadedTrack.id) ||
            (t.t.toLowerCase() === downloadedTrack.t.toLowerCase() && t.a.toLowerCase() === downloadedTrack.a.toLowerCase())
        );
        if (exists) return prev;
        return [downloadedTrack, ...prev];
      });

      log.info('Download succeeded', { title: track.t, filePath: filePath || redactUrl(streamUrl) });

      if (!silentToast) {
        showToast(
          lang === 'ar' ? `تم حفظ "${track.t}" في الأغاني المحملة!` : `Saved "${track.t}" to Local Files!`,
          'success'
        );
      }
    } catch (err) {
      log.error('Download failed', { title: track.t }, err);
      if (!silentToast) {
        showToast(
          lang === 'ar' ? `فشل تحميل "${track.t}"` : `Failed to download "${track.t}"`,
          'error'
        );
      }
    } finally {
      setDownloadingTrackKeys((prev) => {
        const next = new Set(prev);
        next.delete(trackKey);
        return next;
      });
    }
  }, [downloadingTrackKeys]);

  const downloadSelectedTracks = useCallback(async (trackList: Track[], playlistName?: string) => {
    const selected = getSelectedTracks(trackList);
    const targetTracks = selected.length > 0 ? selected : trackList;
    if (!targetTracks || targetTracks.length === 0) return;
    const lang = languageForToast();

    const total = targetTracks.length;
    let completed = 0;

    showToast(
      lang === 'ar'
        ? `جاري تحميل ${total} أغانٍ...`
        : `Downloading ${total} tracks${playlistName ? ` from "${playlistName}"` : ''}...`,
      'info'
    );

    for (const tr of targetTracks) {
      try {
        await downloadTrack(tr, true);
        completed++;
      } catch (err) {
        log.warn('Failed batch item download', err);
      }
    }
    clearTrackSelection();
    showToast(
      lang === 'ar'
        ? `تم تحميل ${completed} من أصل ${total} أغانٍ`
        : `Downloaded ${completed} of ${total} tracks${playlistName ? ` from "${playlistName}"` : ''}`,
      completed === total ? 'success' : 'info'
    );
  }, [getSelectedTracks, downloadTrack, clearTrackSelection]);

  const removeDownload = useCallback((trackIdOrKey: string) => {
    setDownloadedTracks((prev) => prev.filter((t) => t.id !== trackIdOrKey && t.t !== trackIdOrKey));
  }, []);

  // ── Dynamic system playlists + combined list ─────────────────────────────

  return { downloadedTracks, setDownloadedTracks, downloadingTrackKeys, downloadTrack, downloadSelectedTracks, removeDownload };
}
