import React, { useCallback } from 'react';

import { Track, Playlist } from '../../types';

import { TauriBackendService } from '../../utils/tauriBackend';

import { SoundCloudService } from '../../services/soundcloudService';

import { YouTubeService } from '../../services/youtubeService';

import { cleanTrackMetadata } from '../../utils/artistFilter';

import { enrichTracksWithArtwork } from '../../services/catalogService';

import { uiBridge } from '../bridges';

import { useNavigation } from '../NavigationContext';
import { useUser } from '../UserContext';
import { accountQueryKey, fetchTransientQuery } from '../../services/queryClient';
import type { LibraryValue } from '../LibraryContext';
import { languageForToast } from './toast';
import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

export function usePlaylistImports({ playlists, setPlaylists, createPlaylist, bulkCreatePlaylists, getOrCreateFolder, setCachedPlaylistArtwork, removeCachedPlaylistArtwork }: { playlists: LibraryValue['playlists']; setPlaylists: React.Dispatch<React.SetStateAction<LibraryValue['playlists']>>; createPlaylist: LibraryValue['createPlaylist']; bulkCreatePlaylists: LibraryValue['bulkCreatePlaylists']; getOrCreateFolder: LibraryValue['getOrCreateFolder']; setCachedPlaylistArtwork: (playlistId: string, coverUrl: string) => void; removeCachedPlaylistArtwork: (playlistId: string) => void }) {
  const { setCurrentView, setActivePlaylistId, activePlaylistId, openPlaylist } = useNavigation();
  const { user } = useUser();
  const readImport = useCallback(<T,>(load: () => Promise<T>) =>
    fetchTransientQuery(accountQueryKey(user.id, 'library', 'playlist-import'), load), [user.id]);
  const importSoundCloudPlaylist = useCallback(async (url: string, openAfterImport = false): Promise<boolean> => {
    log.info('Importing SoundCloud playlist', { url });
    try {
      const scData = await readImport(() => SoundCloudService.resolveSoundCloudLink(url));
      if (scData && scData.tracks.length > 0) {
        const scFolderId = getOrCreateFolder('SoundCloud', 'ساوند كلاود');
        const playlistId = createPlaylist({
          title: scData.title,
          desc: scData.description || 'Imported from SoundCloud',
          coverUrl: scData.artwork_url || '',
          initialCustomTracks: scData.tracks,
          folderId: scFolderId,
        });
        if (openAfterImport) openPlaylist(playlistId);
        log.info('SoundCloud playlist import succeeded', { url, result: true, folderId: scFolderId });
        return true;
      }
    } catch (e) {
      log.warn('Failed to import SoundCloud playlist', e);
    }
    log.info('SoundCloud playlist import failed', { url, result: false });
    return false;
  }, [getOrCreateFolder, createPlaylist, openPlaylist, readImport]);

  const importYouTubePlaylist = useCallback(async (url: string, openAfterImport = false): Promise<boolean> => {
    log.info('Importing YouTube playlist', { url });
    try {
      const ytData = await readImport(() => YouTubeService.resolveYouTubeLink(url));
      if (ytData && ytData.tracks.length > 0) {
        const playlistId = createPlaylist({
          title: ytData.title,
          desc: ytData.description || 'Imported from YouTube Music',
          coverUrl: ytData.artwork_url || '',
          initialCustomTracks: ytData.tracks
        });
        if (openAfterImport) openPlaylist(playlistId);
        log.info('YouTube playlist import succeeded', { url, result: true });
        return true;
      }
    } catch (e) {
      log.warn('Failed to import YouTube playlist', e);
    }
    log.info('YouTube playlist import failed', { url, result: false });
    return false;
  }, [createPlaylist, openPlaylist, readImport]);

  const importSpotifyPlaylist = useCallback(async (url: string, openAfterImport = false): Promise<boolean> => {
    log.info('Importing Spotify link (track, playlist, user, or album)', { url });
    try {
      const trimmedUrl = url.trim();
      const spotifyFolderId = getOrCreateFolder('Spotify', 'سبوتيفاي');

      if (trimmedUrl.includes('/user/') || trimmedUrl.includes('spotify:user:')) {
        const libData = await readImport(() => TauriBackendService.fetchSpotifyUserLibrary(trimmedUrl));
        if (libData) {
          const toCreate: Array<{ title: string; desc?: string; coverUrl?: string; initialCustomTracks?: Track[]; folderId?: string | null }> = [];
          if (libData.playlists && Array.isArray(libData.playlists)) {
            for (const pl of libData.playlists) {
              if (pl.title && pl.tracks && pl.tracks.length > 0) {
                toCreate.push({
                  title: pl.title,
                  desc: pl.description || 'Imported from Spotify',
                  coverUrl: pl.coverUrl || undefined,
                  initialCustomTracks: pl.tracks,
                  folderId: spotifyFolderId,
                });
              }
            }
          }
          if (toCreate.length > 0) {
            bulkCreatePlaylists(toCreate, spotifyFolderId);
            if (openAfterImport) setCurrentView('library');
            return true;
          }
        }
      }

      const details = await readImport(() => TauriBackendService.fetchSpotifyPlaylistDetails(trimmedUrl));

      let spTracks = details?.tracks || [];
      let playlistTitle = details?.title;
      let playlistCover = details?.coverUrl;
      let playlistDesc = details?.description;

      if (spTracks.length === 0 && (trimmedUrl.includes('/track/') || trimmedUrl.includes('spotify:track:'))) {
        const trackId = trimmedUrl.split(/\/track\//i)[1]?.split('?')[0]?.split('/')[0] || trimmedUrl.replace('spotify:track:', '');
        if (trackId) {
          const singleTrack = await readImport(() => TauriBackendService.resolveSpotifyWebTrack(trackId));
          if (singleTrack) {
            spTracks = [singleTrack];
            playlistTitle = `${singleTrack.t} - ${singleTrack.a}`;
            playlistCover = singleTrack.coverUrl || '';
            playlistDesc = 'Imported Spotify song';
          }
        }
      }

      if (spTracks && spTracks.length > 0) {
        const isAlbum = trimmedUrl.includes('/album/') || trimmedUrl.includes('spotify:album:');
        const rawPlaylistTitle = (playlistTitle || '').trim().toLowerCase();

        const cleanedTracks = spTracks.map(cleanTrackMetadata).map(tr => {
          if (!isAlbum && rawPlaylistTitle && tr.album && tr.album.trim().toLowerCase() === rawPlaylistTitle) {
            return { ...tr, album: undefined };
          }
          return tr;
        });

        const first = cleanedTracks[0];
        const isTrack = cleanedTracks.length === 1 && (trimmedUrl.includes('/track/') || trimmedUrl.includes('spotify:track:'));

        const title = playlistTitle || (isTrack
          ? `${first.t} - ${first.a}`
          : 'Imported Spotify Playlist');

        const coverUrl = isTrack ? (first.coverUrl || '') : (playlistCover || '');

        const desc = playlistDesc || (isTrack
          ? 'Imported Spotify song'
          : `Imported Spotify playlist with ${cleanedTracks.length} tracks`);

        const trackFallbackCover = (isTrack || isAlbum) ? coverUrl : undefined;
        const enrichedTracks = await readImport(() => enrichTracksWithArtwork(cleanedTracks, trackFallbackCover));

        const playlistId = createPlaylist({
          title,
          desc,
          coverUrl,
          initialCustomTracks: enrichedTracks,
          folderId: spotifyFolderId,
        });
        if (openAfterImport) openPlaylist(playlistId);

        log.info('Spotify import succeeded', { url: trimmedUrl, title, count: spTracks.length, coverUrl, folderId: spotifyFolderId });
        return true;
      }
    } catch (e) {
      log.warn('Failed to import Spotify item', e);
    }
    log.info('Spotify import failed', { url });
    return false;
  }, [getOrCreateFolder, createPlaylist, bulkCreatePlaylists, openPlaylist, setCurrentView, readImport]);

  const updatePlaylist = useCallback((id: string, updates: Partial<Playlist>) => {
    if (updates.coverUrl) {
      setCachedPlaylistArtwork(id, updates.coverUrl);
    }
    setPlaylists((prev) => prev.map(p => p.id === id ? { ...p, ...updates } : p));
    log.info('Playlist updated', { id, trackCount: playlists.find(p => p.id === id)?.customTracks?.length ?? 0 });
  }, [playlists, setCachedPlaylistArtwork]);

  const deletePlaylist = useCallback((id: string, skipConfirm: boolean = false) => {
    const target = playlists.find((p) => p.id === id);
    const lang = languageForToast();
    if (!target) return;

    const doDelete = () => {
      removeCachedPlaylistArtwork(id);
      setPlaylists((prev) => prev.filter(p => p.id !== id));
      log.info('Playlist deleted', { id });
      if (activePlaylistId === id) {
        const remaining = playlists.filter(p => p.id !== id);
        setActivePlaylistId(remaining[0]?.id || null);
        setCurrentView('home');
      }
    };

    // Styled confirm dialog (replaces window.confirm).
    if (!skipConfirm) {
      void uiBridge.current?.requestConfirm({
        title: lang === 'ar' ? 'حذف قائمة التشغيل' : 'Delete playlist',
        message: lang === 'ar'
          ? `هل أنت متأكد من أنك تريد حذف قائمة التشغيل "${target.title}"؟`
          : `Are you sure you want to delete the playlist "${target.title}"?`,
        confirmLabel: lang === 'ar' ? 'حذف' : 'Delete',
        danger: true,
      })?.then((ok) => { if (ok) doDelete(); });
      return;
    }

    doDelete();
  }, [playlists, activePlaylistId, removeCachedPlaylistArtwork, setActivePlaylistId, setCurrentView]);


  return { importSoundCloudPlaylist, importYouTubePlaylist, importSpotifyPlaylist, updatePlaylist, deletePlaylist };
}
