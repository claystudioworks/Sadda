import React, { useCallback } from 'react';

import { Track, Playlist } from '../../types';

import { getSessionUser, publishPlaylist, playlistUrl, createCollabInvite } from '../../services/saddaCloud';

import { useNavigation } from '../NavigationContext';
import type { LibraryValue } from '../LibraryContext';
import { newPlaylistId } from './playlistId';
import { languageForToast, showToast } from './toast';
import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

function playlistCreatedToast(): void {
  const isAr = languageForToast() === 'ar';
  showToast(isAr ? 'تم إنشاء قائمة التشغيل' : 'Playlist created', 'success');
}

export function usePlaylistCrud({ playlists, setPlaylists }: { playlists: LibraryValue['playlists']; setPlaylists: React.Dispatch<React.SetStateAction<LibraryValue['playlists']>> }) {
  const { openPlaylist } = useNavigation();
  const createPlaylist = useCallback((data?: { id?: string; title?: string; titleAr?: string; desc?: string; descAr?: string; coverUrl?: string; isPublic?: boolean; initialCustomTracks?: Track[]; silent?: boolean; folderId?: string | null }): string => {
    const num = playlists.length + 1;
    const nowIso = new Date().toISOString();
    const sanitizedTracks = (data?.initialCustomTracks || []).map((tr, idx) => ({
      ...tr,
      id: tr.id || `pl_tr_${Date.now()}_${idx}_${Math.random().toString(36).substring(2, 6)}`,
      dateAdded: tr.dateAdded || nowIso,
    }));

    const newPl: Playlist = {
      id: data?.id || newPlaylistId(),
      title: data?.title || `New Playlist #${num}`,
      titleAr: data?.titleAr || `قائمة جديدة رقم ${num}`,
      desc: data?.desc || 'Empty playlist ready for your favorite sounds',
      descAr: data?.descAr || data?.desc || 'قائمة تشغيل فارغة جاهزة لمقاطعك المفضلة',
      coverUrl: data?.coverUrl || '',
      isPublic: data?.isPublic ?? false,
      tracks: [],
      customTracks: sanitizedTracks,
      folderId: data?.folderId !== undefined ? (data.folderId || undefined) : undefined,
      createdAt: new Date().toISOString()
    };
    setPlaylists((prev) => [...prev, newPl]);
    if (!data?.silent) {
      openPlaylist(newPl.id);
    }
    log.info('Playlist created', { id: newPl.id, title: newPl.title, trackCount: (newPl.customTracks || []).length, folderId: newPl.folderId, silent: Boolean(data?.silent) });

    if (!data?.silent) {
      playlistCreatedToast();
    }

    return newPl.id;
  }, [playlists.length, openPlaylist]);

  const copyPlaylistLink = useCallback(async (id: string): Promise<string | null> => {
    const playlist = playlists.find((p) => p.id === id);
    if (!playlist) {
      return null;
    }
    const resolved = [
      ...(playlist.customTracks || []),
    ] as Track[];
    if (resolved.length === 0) {
      return null;
    }
    const user = await getSessionUser();
    if (!user) {
      return null;
    }
    try {
      const remoteId = await publishPlaylist({ ...playlist, isPublic: true }, resolved);
      setPlaylists((prev) => prev.map((p) => (p.id === id ? { ...p, isPublic: true } : p)));

      const link = playlistUrl(remoteId);
      try {
        await navigator.clipboard.writeText(link);
      } catch (clipErr) {
        log.warn('Clipboard write failed', clipErr);
      }
      log.info('Playlist link copied', { localId: id, remoteId, link });
      return link;
    } catch (err) {
      log.warn('copyPlaylistLink failed', err);
      return null;
    }
  }, [playlists]);

  const togglePlaylistPrivacy = useCallback(async (id: string): Promise<boolean> => {
    const playlist = playlists.find((p) => p.id === id);
    if (!playlist) {
      return false;
    }
    const nextPrivacy = !playlist.isPublic;
    const ar = languageForToast() === 'ar';

    if (nextPrivacy) {
      // "Public" only means something once the playlist is published, so a
      // failure must leave it private and say why (it used to flip anyway).
      const user = await getSessionUser();
      if (!user) {
        showToast(ar ? 'سجّل الدخول لنشر قوائم التشغيل' : 'Sign in to make playlists public', 'info');
        return false;
      }
      const resolved = [
        ...(playlist.customTracks || []),
      ] as Track[];
      if (resolved.length > 0) {
        try {
          await publishPlaylist({ ...playlist, isPublic: true }, resolved);
        } catch (e) {
          log.warn('Publish on toggle privacy failed', e);
          showToast(ar ? 'تعذر نشر قائمة التشغيل' : "Couldn't publish the playlist. Try again later.", 'error');
          return false;
        }
      }
    }
    setPlaylists((prev) => prev.map((p) => (p.id === id ? { ...p, isPublic: nextPrivacy } : p)));
    log.info('Playlist privacy toggled', { id, isPublic: nextPrivacy });
    return true;
  }, [playlists]);

  const createPlaylistInvite = useCallback(async (id: string, role: 'editor' | 'viewer' = 'editor'): Promise<string | null> => {
    const playlist = playlists.find((p) => p.id === id);
    if (!playlist) {
      return null;
    }
    const resolved = [
      ...(playlist.customTracks || []),
    ] as Track[];
    if (resolved.length === 0) {
      return null;
    }
    const user = await getSessionUser();
    if (!user) {
      return null;
    }
    try {
      const link = await createCollabInvite(playlist, resolved, role);
      try {
        await navigator.clipboard.writeText(link);
      } catch (clipErr) {
        log.warn('Clipboard write failed', clipErr);
      }
      log.info('Playlist invite copied', { localId: id, link });
      return link;
    } catch (err) {
      log.warn('createPlaylistInvite failed', err);
      return null;
    }
  }, [playlists]);

  const bulkCreatePlaylists = useCallback((
    playlistList: Array<{
      title: string;
      titleAr?: string;
      desc?: string;
      descAr?: string;
      coverUrl?: string;
      initialCustomTracks?: Track[];
      folderId?: string | null;
    }>,
    defaultFolderId?: string | null
  ): number => {
    if (!playlistList || playlistList.length === 0) return 0;
    const nowIso = new Date().toISOString();

    const mergeInto = (base: Playlist[]): { deduped: Playlist[]; count: number } => {
      let count = 0;
      const existingMap = new Map<string, Playlist>();
      base.forEach((p) => existingMap.set(p.title.trim().toLowerCase(), { ...p, customTracks: [...(p.customTracks || [])] }));
      const newPlaylists: Playlist[] = [];

      for (let i = 0; i < playlistList.length; i++) {
        const item = playlistList[i];
        if (!item || !item.title) continue;
        const normTitle = item.title.trim().toLowerCase();
        const targetFolderId = item.folderId !== undefined ? (item.folderId || undefined) : (defaultFolderId || undefined);

        const incomingTracks = (item.initialCustomTracks || []).map((tr, idx) => ({
          ...tr,
          id: tr.id || `pl_tr_${Date.now()}_${i}_${idx}_${Math.random().toString(36).substring(2, 6)}`,
          dateAdded: tr.dateAdded || nowIso,
        }));

        if (existingMap.has(normTitle)) {
          const existingPl = existingMap.get(normTitle)!;
          if (targetFolderId && !existingPl.folderId) {
            existingPl.folderId = targetFolderId;
          }
          const existingTracks = existingPl.customTracks || [];
          const existingKeys = new Set(
            existingTracks.map((t) => `${t.t.trim().toLowerCase()}::${t.a.trim().toLowerCase()}`)
          );
          const tracksToAdd = incomingTracks.filter(
            (t) => !existingKeys.has(`${t.t.trim().toLowerCase()}::${t.a.trim().toLowerCase()}`)
          );

          if (tracksToAdd.length > 0) {
            existingPl.customTracks = [...existingTracks, ...tracksToAdd];
            if (!existingPl.coverUrl && item.coverUrl) {
              existingPl.coverUrl = item.coverUrl;
            }
            count++;
          }
        } else {
          const newPl: Playlist = {
            id: newPlaylistId(i),
            title: item.title,
            titleAr: item.titleAr || item.title,
            desc: item.desc || 'Imported playlist',
            descAr: item.descAr || item.desc || 'قائمة تشغيل مستوردة',
            coverUrl: item.coverUrl || '',
            tracks: [],
            customTracks: incomingTracks,
            folderId: targetFolderId,
            createdAt: new Date().toISOString(),
          };
          existingMap.set(normTitle, newPl);
          newPlaylists.push(newPl);
          count++;
        }
      }

      const updatedExisting = base.map((p) => existingMap.get(p.title.trim().toLowerCase()) || p);
      const combined = [...updatedExisting, ...newPlaylists];
      const seenIds = new Set<string>();
      const deduped = combined.filter((p) => {
        if (!p || !p.id || seenIds.has(p.id)) return false;
        seenIds.add(p.id);
        return true;
      });
      return { deduped, count };
    };

    const optimistic = mergeInto(playlists);
    setPlaylists((prev) => mergeInto(prev).deduped);

    log.info('Bulk created/merged playlists', { count: optimistic.count, totalPlaylists: optimistic.deduped.length });
    return optimistic.count;
  }, [playlists]);

  const getOrCreateFolder = useCallback((name: string, nameAr?: string): string => {
    const norm = name.trim().toLowerCase();
    const normAr = (nameAr || name).trim().toLowerCase();

    const existing = playlists.find(
      (p) =>
        p.isFolder &&
        (p.title.trim().toLowerCase() === norm ||
          (p.titleAr && p.titleAr.trim().toLowerCase() === normAr))
    );
    if (existing) {
      return existing.id;
    }

    const newFolderId = `folder_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const newFolder: Playlist = {
      id: newFolderId,
      title: name,
      titleAr: nameAr || name,
      desc: `${name} Folder`,
      descAr: `مجلد ${nameAr || name}`,
      tracks: [],
      customTracks: [],
      isFolder: true,
      createdAt: new Date().toISOString(),
    };

    setPlaylists((prev) => {
      const alreadyInPrev = prev.find(
        (p) =>
          p.isFolder &&
          (p.title.trim().toLowerCase() === norm ||
            (p.titleAr && p.titleAr.trim().toLowerCase() === normAr))
      );
      if (alreadyInPrev) return prev;
      return [...prev, newFolder];
    });

    log.info('Created or retrieved folder', { id: newFolderId, title: name });
    return newFolderId;
  }, [playlists]);

  return { createPlaylist, copyPlaylistLink, togglePlaylistPrivacy, createPlaylistInvite, bulkCreatePlaylists, getOrCreateFolder };
}
