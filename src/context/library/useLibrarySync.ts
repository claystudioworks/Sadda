import React, { useState, useEffect, useRef, useCallback } from 'react';

import { Track } from '../../types';

import { TauriBackendService } from '../../utils/tauriBackend';


import type { LibraryValue } from '../LibraryContext';
import { useUser } from '../UserContext';
import { accountQueryKey, fetchTransientQuery } from '../../services/queryClient';
import { showToast, languageForToast } from './toast';
import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

export function useLibrarySync({ playlists, setLikedTracks, bulkCreatePlaylists, getOrCreateFolder }: { playlists: LibraryValue['playlists']; setLikedTracks: React.Dispatch<React.SetStateAction<LibraryValue['likedTracks']>>; bulkCreatePlaylists: LibraryValue['bulkCreatePlaylists']; getOrCreateFolder: LibraryValue['getOrCreateFolder'] }) {
  const { user } = useUser();
  const currentAccount = useRef(user.id);
  currentAccount.current = user.id;
  const readSync = useCallback(<T,>(provider: string, load: () => Promise<T>) => {
    if (currentAccount.current !== user.id) return Promise.reject(new Error('Account changed during library sync'));
    return fetchTransientQuery(accountQueryKey(user.id, 'library', 'sync', provider), load);
  }, [user.id]);
  const [isSyncingSoundCloud, setIsSyncingSoundCloud] = useState<boolean>(false);
  const lastSoundCloudSyncRef = useRef<number>(0);

  const syncSoundCloudLikes = useCallback(async (manualInput?: string): Promise<number> => {
    setIsSyncingSoundCloud(true);
    const lang = languageForToast();
    try {
      let target = manualInput ? manualInput.trim() : undefined;
      if (!target) {
        target = (await TauriBackendService.getAppSetting('soundcloud_oauth_token')) || undefined;
      }
      if (!target) {
        try {
          const rawUser = localStorage.getItem('sadda_user_profile_v1');
          if (rawUser) {
            const parsed = JSON.parse(rawUser);
            if (parsed.soundcloudUsername) {
              target = parsed.soundcloudUsername;
            }
          }
        } catch { }
      }

      if (!target) {
        log.info('No SoundCloud credentials found to sync likes from');
        return 0;
      }

      log.info('Syncing SoundCloud likes...');
      const libraryData = await readSync('soundcloud', () => TauriBackendService.fetchMySoundCloudLibrary(target));
      if (currentAccount.current !== user.id) return 0;
      if (!libraryData) {
        log.info('No SoundCloud library data returned');
        return 0;
      }

      const likesList: Track[] = Array.isArray(libraryData.likes) ? libraryData.likes : [];
      const repostsList: Track[] = Array.isArray(libraryData.reposts) ? libraryData.reposts : [];
      const userPlaylistsList: Array<{ title?: string; description?: string; artwork_url?: string; tracks?: Track[] }> = Array.isArray(libraryData.playlists) ? libraryData.playlists : [];

      if (likesList.length === 0 && repostsList.length === 0 && userPlaylistsList.length === 0) {
        log.info('No SoundCloud items returned');
        return 0;
      }

      const scFolderId = getOrCreateFolder('SoundCloud', 'ساوند كلاود');

      const allToCreate: Array<{
        title: string;
        titleAr?: string;
        desc?: string;
        descAr?: string;
        coverUrl?: string;
        initialCustomTracks?: Track[];
        folderId?: string | null;
      }> = [];

      if (likesList.length > 0) {
        allToCreate.push({
          title: 'SoundCloud Likes',
          titleAr: 'إعجابات ساوند كلاود',
          desc: 'Your SoundCloud liked tracks',
          descAr: 'الأغاني المفضلة من حسابك على ساوند كلاود',
          coverUrl: likesList[0]?.coverUrl || '',
          initialCustomTracks: likesList,
          folderId: scFolderId,
        });
      }

      if (repostsList.length > 0) {
        allToCreate.push({
          title: 'SoundCloud Reposts',
          titleAr: 'إعادات نشر ساوند كلاود',
          desc: 'Your SoundCloud reposted tracks and stream',
          descAr: 'المقاطع المعاد نشرها من حسابك على ساوند كلاود',
          coverUrl: repostsList[0]?.coverUrl || '',
          initialCustomTracks: repostsList,
          folderId: scFolderId,
        });
      }

      for (const pl of userPlaylistsList) {
        if (pl.title) {
          allToCreate.push({
            title: pl.title,
            desc: pl.description || 'Imported from SoundCloud',
            coverUrl: pl.artwork_url || undefined,
            initialCustomTracks: pl.tracks || [],
            folderId: scFolderId,
          });
        }
      }

      if (allToCreate.length > 0) {
        bulkCreatePlaylists(allToCreate, scFolderId);
      }

      let addedCount = 0;
      // Only real likes go to Liked Songs. Reposts keep their own "SoundCloud
      // Reposts" playlist: mixing them in filled Liked Songs (and every
      // "songs you like" home section) with tracks the user never liked.
      const allNewTracks = [...likesList];
      if (allNewTracks.length > 0) {
        setLikedTracks((prev) => {
          const existingKeys = new Set(
            prev.map((t) => `${t.t.trim().toLowerCase()}::${t.a.trim().toLowerCase()}`)
          );
          prev.forEach((t) => {
            if (t.id) existingKeys.add(t.id);
          });

          const newTracks = allNewTracks.filter((t: Track) => {
            if (!t || !t.t) return false;
            const key = `${t.t.trim().toLowerCase()}::${t.a.trim().toLowerCase()}`;
            const hasKey = existingKeys.has(key);
            const hasId = t.id ? existingKeys.has(t.id) : false;
            return !hasKey && !hasId;
          });

          addedCount = newTracks.length;
          if (addedCount === 0) return prev;
          log.info('Synced new SoundCloud liked tracks', { count: addedCount });
          return [...newTracks, ...prev];
        });
      }

      lastSoundCloudSyncRef.current = Date.now();

      const totalItems = likesList.length + repostsList.length + userPlaylistsList.length;
      if (totalItems > 0) {
        showToast(
          lang === 'ar'
            ? `تمت مزامنة مجلد SoundCloud بنجاح (${likesList.length} إعجاب، ${repostsList.length} إعادة نشر)!`
            : `Synced SoundCloud folder (${likesList.length} likes, ${repostsList.length} reposts)!`,
          'success'
        );
      }
      return totalItems;
    } catch (err) {
      log.warn('SoundCloud likes sync error:', err);
      return 0;
    } finally {
      setIsSyncingSoundCloud(false);
    }
  }, [getOrCreateFolder, bulkCreatePlaylists, readSync, user.id]);

  const [isSyncingSpotify, setIsSyncingSpotify] = useState<boolean>(false);
  const lastSpotifySyncRef = useRef<number>(0);

  const syncSpotifyLibrary = useCallback(async (manualToken?: string): Promise<{ likesCount: number; playlistsCount: number }> => {
    setIsSyncingSpotify(true);
    const lang = languageForToast();
    try {
      let target = manualToken ? manualToken.trim() : undefined;
      if (!target) {
        target = (await TauriBackendService.getAppSetting('spotify_oauth_token')) || undefined;
      }
      if (!target) {
        log.info('No Spotify credentials found to sync from');
        return { likesCount: 0, playlistsCount: 0 };
      }

      log.info('Syncing Spotify library...', { hasTarget: Boolean(target) });
      let libraryData = await readSync('spotify', () => TauriBackendService.fetchSpotifyUserLibrary(target));
      const isEmptyLibrary = !libraryData || ((libraryData.likes?.length || 0) === 0 && (libraryData.playlists?.length || 0) === 0 && (libraryData.savedAlbums?.length || 0) === 0);
      if (isEmptyLibrary) {
        try {
          const refreshToken = await TauriBackendService.getAppSetting('spotify_refresh_token');
          const clientId = await TauriBackendService.getAppSetting('spotify_client_id');
          if (refreshToken && clientId) {
            log.info('Spotify library empty, attempting token refresh...');
            const refreshed = await TauriBackendService.refreshSpotifyToken(clientId, refreshToken);
            if (currentAccount.current !== user.id) return { likesCount: 0, playlistsCount: 0 };
            if (refreshed && (refreshed.access_token || refreshed.accessToken)) {
              const newToken = refreshed.access_token || refreshed.accessToken;
              if (!newToken) return { likesCount: 0, playlistsCount: 0 };
              await TauriBackendService.saveAppSetting('spotify_oauth_token', newToken);
              if (refreshed.refresh_token || refreshed.refreshToken) {
                const newRefreshToken = refreshed.refresh_token || refreshed.refreshToken;
                if (newRefreshToken) await TauriBackendService.saveAppSetting('spotify_refresh_token', newRefreshToken);
              }
              if (refreshed.expires_in) {
                const expAt = Math.floor(Date.now() / 1000) + Number(refreshed.expires_in);
                await TauriBackendService.saveAppSetting('spotify_token_expires_at', String(expAt));
              }
              log.info('Spotify token refreshed, retrying library fetch...');
              const retryData = await readSync('spotify', () => TauriBackendService.fetchSpotifyUserLibrary(newToken));
              if (retryData && ((retryData.likes?.length || 0) > 0 || (retryData.playlists?.length || 0) > 0)) {
                libraryData = retryData;
              }
            }
          }
        } catch (refreshErr) {
          log.warn('Spotify refresh failed, user needs to re-authenticate', refreshErr);
        }
      }
      if (currentAccount.current !== user.id) return { likesCount: 0, playlistsCount: 0 };
      if (!libraryData) {
        log.info('No Spotify library data returned');
        return { likesCount: 0, playlistsCount: 0 };
      }

      const spotifyFolderId = getOrCreateFolder('Spotify', 'سبوتيفاي');

      let addedLikes = 0;
      const likesList = Array.isArray(libraryData.likes) ? libraryData.likes : [];
      if (likesList.length > 0) {
        const nowIso = new Date().toISOString();
        setLikedTracks((prev) => {
          const existingKeys = new Set(
            prev.map((t) => `${t.t.trim().toLowerCase()}::${t.a.trim().toLowerCase()}`)
          );
          prev.forEach((t) => {
            if (t.id) existingKeys.add(t.id);
          });

          const newTracks = likesList.filter((t: Track) => {
            if (!t || !t.t) return false;
            const key = `${t.t.trim().toLowerCase()}::${t.a.trim().toLowerCase()}`;
            const hasKey = existingKeys.has(key);
            const hasId = t.id ? existingKeys.has(t.id) : false;
            return !hasKey && !hasId;
          }).map(t => ({
            ...t,
            dateAdded: t.dateAdded || nowIso,
          }));

          addedLikes = newTracks.length;
          if (addedLikes === 0) return prev;
          log.info('Synced new Spotify liked tracks', { count: addedLikes });
          return [...newTracks, ...prev];
        });
      }

      const allToCreate: Array<{
        title: string;
        titleAr?: string;
        desc?: string;
        descAr?: string;
        coverUrl?: string;
        initialCustomTracks?: Track[];
        folderId?: string | null;
      }> = [];

      if (likesList.length > 0) {
        allToCreate.push({
          title: 'Spotify Liked Songs',
          titleAr: 'أغاني سبوتيفاي المفضلة',
          desc: 'Your Spotify liked tracks',
          descAr: 'الأغاني المفضلة من حسابك على سبوتيفاي',
          coverUrl: likesList[0]?.coverUrl || undefined,
          initialCustomTracks: likesList,
          folderId: spotifyFolderId,
        });
      }

      if (libraryData.playlists && Array.isArray(libraryData.playlists)) {
        for (const pl of libraryData.playlists) {
          if (pl.title) {
            allToCreate.push({
              title: pl.title,
              desc: pl.description || 'Imported from Spotify',
              coverUrl: pl.coverUrl || undefined,
              initialCustomTracks: pl.tracks || [],
              folderId: spotifyFolderId,
            });
          }
        }
      }

      if (libraryData.savedAlbums && Array.isArray(libraryData.savedAlbums)) {
        for (const alb of libraryData.savedAlbums) {
          if (alb.title) {
            allToCreate.push({
              title: `[Album] ${alb.title}`,
              desc: alb.description || 'Saved Album imported from Spotify',
              coverUrl: alb.coverUrl || undefined,
              initialCustomTracks: alb.tracks || [],
              folderId: spotifyFolderId,
            });
          }
        }
      }

      const addedPlaylists = bulkCreatePlaylists(allToCreate, spotifyFolderId);

      lastSpotifySyncRef.current = Date.now();

      if (addedLikes > 0 || addedPlaylists > 0) {
        showToast(
          lang === 'ar'
            ? `تمت مزامنة ${addedLikes} أغنية و ${addedPlaylists} قائمة داخل مجلد Spotify!`
            : `Synced ${addedLikes} liked tracks & ${addedPlaylists} playlists under Spotify folder!`,
          'success'
        );
      }
      return { likesCount: addedLikes, playlistsCount: addedPlaylists };
    } catch (err) {
      log.warn('Spotify sync error:', err);
      return { likesCount: 0, playlistsCount: 0 };
    } finally {
      setIsSyncingSpotify(false);
    }
  }, [getOrCreateFolder, bulkCreatePlaylists, readSync, user.id]);

  const autoSyncLikes = useCallback(() => {
    const now = Date.now();
    if (now - lastSoundCloudSyncRef.current > 2 * 60 * 1000) {
      syncSoundCloudLikes();
    }
    if (now - lastSpotifySyncRef.current > 2 * 60 * 1000) {
      syncSpotifyLibrary();
    }
  }, [syncSoundCloudLikes, syncSpotifyLibrary]);

  // On initial app mount, sync if credentials are available for the active account.
  const syncSpotifyRef = useRef(syncSpotifyLibrary);
  syncSpotifyRef.current = syncSpotifyLibrary;
  useEffect(() => {
    const timer = setTimeout(() => { void syncSpotifyRef.current(); }, 2500);
    return () => clearTimeout(timer);
  }, []);

  return { isSyncingSoundCloud, syncSoundCloudLikes, isSyncingSpotify, syncSpotifyLibrary, autoSyncLikes };
}
