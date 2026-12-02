import React, { useState, useCallback } from 'react';

import { Playlist } from '../../types';

import { uiBridge } from '../bridges';


import type { LibraryValue } from '../LibraryContext';
import { languageForToast } from './toast';
import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

export function usePlaylistFolders({ playlists, setPlaylists }: { playlists: LibraryValue['playlists']; setPlaylists: React.Dispatch<React.SetStateAction<LibraryValue['playlists']>> }) {
  const [collapsedFolderIds, setCollapsedFolderIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('sadda_collapsed_folders');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const toggleFolderCollapse = useCallback((folderId: string) => {
    const next = collapsedFolderIds.includes(folderId)
      ? collapsedFolderIds.filter((id) => id !== folderId)
      : [...collapsedFolderIds, folderId];
    setCollapsedFolderIds(next);
    try {
      localStorage.setItem('sadda_collapsed_folders', JSON.stringify(next));
    } catch {}
  }, [collapsedFolderIds]);

  const createPlaylistFolder = useCallback((name?: string, nameAr?: string): string => {
    const folderNum = playlists.filter((p) => p.isFolder).length + 1;
    const lang = languageForToast();
    const newFolder: Playlist = {
      id: `folder_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
      title: name || (lang === 'ar' ? `مجلد جديد رقم ${folderNum}` : `New Folder #${folderNum}`),
      titleAr: nameAr || `مجلد جديد رقم ${folderNum}`,
      desc: 'Playlist Folder',
      descAr: 'مجلد قوائم التشغيل',
      tracks: [],
      customTracks: [],
      isFolder: true,
      createdAt: new Date().toISOString(),
    };
    setPlaylists((prev) => [...prev, newFolder]);
    log.info('Playlist folder created', { id: newFolder.id, title: newFolder.title });
    return newFolder.id;
  }, [playlists]);


  const movePlaylistToFolder = useCallback((playlistId: string, folderId: string | null) => {
    setPlaylists((prev) => prev.map((p) => (p.id === playlistId ? { ...p, folderId: folderId || undefined } : p)));
    log.info('Moved playlist to folder', { playlistId, folderId });
  }, []);

  const deletePlaylistFolder = useCallback((folderId: string, skipConfirm: boolean = false) => {
    const target = playlists.find((p) => p.id === folderId && p.isFolder);
    const lang = languageForToast();
    if (!target) return;
    const doDelete = () => {
      setPlaylists((prev) =>
        prev
          .filter((p) => p.id !== folderId)
          .map((p) => (p.folderId === folderId ? { ...p, folderId: undefined } : p))
      );
      log.info('Deleted playlist folder', { folderId });
    };
    // An empty folder loses nothing when deleted, so don't ask.
    const isEmpty = !playlists.some((p) => p.folderId === folderId);
    if (!skipConfirm && !isEmpty) {
      void uiBridge.current?.requestConfirm({
        title: lang === 'ar' ? 'حذف المجلد' : 'Delete folder',
        message: lang === 'ar'
          ? `هل أنت متأكد من حذف المجلد "${target.title}"؟ سيتم نقل قوائم التشغيل للخارج.`
          : `Are you sure you want to delete the folder "${target.title}"? Playlists inside will be moved out.`,
        confirmLabel: lang === 'ar' ? 'حذف' : 'Delete',
        danger: true,
      })?.then((ok) => { if (ok) doDelete(); });
      return;
    }
    doDelete();
  }, [playlists]);

  const renamePlaylistFolder = useCallback((folderId: string, name: string) => {
    if (!name.trim()) return;
    setPlaylists((prev) => prev.map((p) => (p.id === folderId ? { ...p, title: name.trim(), titleAr: name.trim() } : p)));
    log.info('Renamed playlist folder', { folderId, name });
  }, []);


  return { collapsedFolderIds, toggleFolderCollapse, createPlaylistFolder, movePlaylistToFolder, deletePlaylistFolder, renamePlaylistFolder };
}
