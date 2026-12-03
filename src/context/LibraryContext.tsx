import React, { useMemo, createContext, useContext } from 'react';

import { Track, Playlist } from '../types';


import { useOptionalUser } from './UserContext';

import { getStoredAuthUserId,  } from '../utils/playlistStorage';

import { libraryBridge, LibraryBridgeApi } from './bridges';



import { usePlaylistStore } from './library/usePlaylistStore';
import { useRecentlyPlayed } from './library/useRecentlyPlayed';
import { useLibraryLikes } from './library/useLibraryLikes';
import { usePlaylistModals } from './library/usePlaylistModals';
import { usePlaylistCrud } from './library/usePlaylistCrud';
import { usePlaylistImports } from './library/usePlaylistImports';
import { usePlaylistFolders } from './library/usePlaylistFolders';
import { useUndoStack } from './library/useUndoStack';
import { usePlaylistTracks } from './library/usePlaylistTracks';
import { useTrackSelection } from './library/useTrackSelection';
import { useDownloads } from './library/useDownloads';
import { useMetadataEditing } from './library/useMetadataEditing';
import { useLibrarySync } from './library/useLibrarySync';
import { useSharedPlaylists } from './library/useSharedPlaylists';
export interface LibraryValue {
  playlists: Playlist[];
  createPlaylist: (data?: { id?: string; title?: string; titleAr?: string; desc?: string; descAr?: string; coverUrl?: string; isPublic?: boolean; initialCustomTracks?: Track[]; silent?: boolean; folderId?: string | null }) => string;
  copyPlaylistLink: (id: string) => Promise<string | null>;
  togglePlaylistPrivacy: (id: string) => Promise<boolean>;
  createPlaylistInvite: (id: string, role?: 'editor' | 'viewer') => Promise<string | null>;
  bulkCreatePlaylists: (playlistList: Array<{ title: string; titleAr?: string; desc?: string; descAr?: string; coverUrl?: string; initialCustomTracks?: Track[]; folderId?: string | null }>, defaultFolderId?: string | null) => number;
  importSoundCloudPlaylist: (url: string, openAfterImport?: boolean) => Promise<boolean>;
  importYouTubePlaylist: (url: string, openAfterImport?: boolean) => Promise<boolean>;
  importSpotifyPlaylist: (url: string, openAfterImport?: boolean) => Promise<boolean>;
  updatePlaylist: (id: string, updates: Partial<Playlist>) => void;
  deletePlaylist: (id: string, skipConfirm?: boolean) => void;
  createPlaylistFolder: (name?: string, nameAr?: string) => string;
  getOrCreateFolder: (name: string, nameAr?: string) => string;
  movePlaylistToFolder: (playlistId: string, folderId: string | null) => void;
  deletePlaylistFolder: (folderId: string, skipConfirm?: boolean) => void;
  renamePlaylistFolder: (folderId: string, name: string) => void;
  collapsedFolderIds: string[];
  toggleFolderCollapse: (folderId: string) => void;
  addTrackToPlaylist: (playlistId: string, track: Track) => void;
  addTracksToPlaylist: (
    playlistId: string,
    tracks: Track[]
  ) => { addedCount: number; skippedCount: number; addedTrackIds: string[]; undo: () => void };
  reorderPlaylistTracks: (playlistId: string, fromIndex: number, toIndex: number) => void;
  removeTrackFromPlaylist: (playlistId: string, trackIndex: number) => void;
  removeTracksFromPlaylist: (playlistId: string, trackIndices: number[]) => { removedCount: number; undo: () => void };
  copiedTracks: Track[];
  copyTracks: (tracks: Track[]) => void;
  pushUndo: (undoAction: () => void, label?: string) => void;
  triggerUndo: () => boolean;
  openCreatePlaylistModal: (options?: { initialTracks?: Track[] }) => void;
  openEditPlaylistModal: (playlist: Playlist) => void;

  likedTracks: Track[];
  likedTrackIds: Set<string>;
  toggleLike: (target: Track | string) => void;
  bulkAddLikedTracks: (tracks: Track[]) => void;
  syncSoundCloudLikes: (manualInput?: string) => Promise<number>;
  isSyncingSoundCloud: boolean;
  syncSpotifyLibrary: (manualToken?: string) => Promise<{ likesCount: number; playlistsCount: number }>;
  isSyncingSpotify: boolean;

  recentlyPlayed: Track[];
  clearRecentlyPlayed: () => void;

  downloadedTracks: Track[];
  downloadingTrackKeys: Set<string>;
  downloadTrack: (track: Track, silentToast?: boolean) => Promise<void>;
  downloadSelectedTracks: (trackList: Track[], playlistName?: string) => Promise<void>;
  removeDownload: (trackIdOrKey: string) => void;

  selectedTrackKeys: Set<string>;
  handleTrackClick: (e: React.MouseEvent, track: Track, trackList: Track[], index: number) => void;
  clearTrackSelection: () => void;
  selectAllTracks: (trackList: Track[]) => void;
  getSelectedTracks: (trackList: Track[]) => Track[];
  addSelectedToPlaylist: (playlistId: string, trackList: Track[]) => void;
  likeSelectedTracks: (trackList: Track[]) => void;
  playSelectedTracks: (trackList: Track[]) => void;
  removeSelectedFromPlaylist: (playlistId: string, trackList: Track[]) => void;
  getTrackKey: (track: Track, index?: number) => string;

  editMetadataModalState: { isOpen: boolean; tracks: Track[]; playlistId?: string | null };
  openEditMetadataModal: (tracks: Track[] | Track, playlistId?: string | null) => void;
  closeEditMetadataModal: () => void;
  updateTrackMetadata: (
    targetTrack: Track,
    updates: { title?: string; artist?: string; album?: string; coverUrl?: string },
    playlistId?: string | null
  ) => void;
  batchUpdateTracksMetadata: (
    targetTracks: Track[],
    updates: { artist?: string; album?: string },
    playlistId?: string | null
  ) => void;
  updatePlaylistTrackMetadata: (
    playlistId: string,
    targetTrack: Track,
    updates: { title?: string; artist?: string; album?: string; coverUrl?: string }
  ) => void;

  // Modal state consumed by PlayerContext's global modals.
  isPlaylistModalOpen: boolean;
  editingPlaylist: Playlist | null;
  pendingInitialTracks: Track[] | null;
  closePlaylistModal: () => void;
}

const LibraryContext = createContext<LibraryValue | undefined>(undefined);

export function useLibrary(): LibraryValue {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error('useLibrary must be used within a LibraryProvider');
  return ctx;
}

export const LibraryProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // ── Active user (same formula as the original combined provider) ────────
  const optionalUserCtx = useOptionalUser();
  const activeUserId: string | null = (() => {
    if (optionalUserCtx) {
      const ctxUser = optionalUserCtx.user;
      if (ctxUser && ctxUser.isAuthenticated && ctxUser.id && ctxUser.id !== 'user_default') {
        return ctxUser.id;
      }
      return null;
    }
    return getStoredAuthUserId();
  })();
  const activeUserIdKey = optionalUserCtx?.user?.id ?? 'boot';
  const { playlists, setPlaylists, savePlaylistsToStorage, getPlaylistArtworkCache, setCachedPlaylistArtwork, removeCachedPlaylistArtwork } = usePlaylistStore({ activeUserId, activeUserIdKey });
  const { recentlyPlayed, setRecentlyPlayed, addToRecentlyPlayed, clearRecentlyPlayed, activeRecentUserIdRef } = useRecentlyPlayed({ activeUserId });
  const { likedTracks, setLikedTracks, likedTrackIds, toggleLike, bulkAddLikedTracks } = useLibraryLikes({ activeUserId, activeUserIdKey });
  const { isPlaylistModalOpen, editingPlaylist, pendingInitialTracks, openCreatePlaylistModal, openEditPlaylistModal, closePlaylistModal } = usePlaylistModals();
  const { createPlaylist, copyPlaylistLink, togglePlaylistPrivacy, createPlaylistInvite, bulkCreatePlaylists, getOrCreateFolder } = usePlaylistCrud({ playlists, setPlaylists });
  const { importSoundCloudPlaylist, importYouTubePlaylist, importSpotifyPlaylist, updatePlaylist, deletePlaylist } = usePlaylistImports({ playlists, setPlaylists, createPlaylist, bulkCreatePlaylists, getOrCreateFolder, setCachedPlaylistArtwork, removeCachedPlaylistArtwork });
  const { collapsedFolderIds, toggleFolderCollapse, createPlaylistFolder, movePlaylistToFolder, deletePlaylistFolder, renamePlaylistFolder } = usePlaylistFolders({ playlists, setPlaylists });
  const { pushUndo, triggerUndo } = useUndoStack();
  const { copiedTracks, copyTracks, addTracksToPlaylist, addTrackToPlaylist, reorderPlaylistTracks, removeTrackFromPlaylist, removeTracksFromPlaylist } = usePlaylistTracks({ playlists, setPlaylists, likedTracks, setLikedTracks, pushUndo });
  const { selectedTrackKeys, getTrackKey, clearTrackSelection, selectAllTracks, handleTrackClick, getSelectedTracks, addSelectedToPlaylist, likeSelectedTracks, playSelectedTracks, removeSelectedFromPlaylist } = useTrackSelection({ setPlaylists, likedTracks, toggleLike, addTrackToPlaylist });
  const { downloadedTracks, setDownloadedTracks, downloadingTrackKeys, downloadTrack, downloadSelectedTracks, removeDownload } = useDownloads({ clearTrackSelection, getSelectedTracks });
  const { editMetadataModalState, openEditMetadataModal, closeEditMetadataModal, updateTrackMetadata, batchUpdateTracksMetadata, updatePlaylistTrackMetadata } = useMetadataEditing({ playlists, setPlaylists, recentlyPlayed, setRecentlyPlayed, likedTracks, setLikedTracks, pushUndo, downloadedTracks, setDownloadedTracks });
  const { isSyncingSoundCloud, syncSoundCloudLikes, isSyncingSpotify, syncSpotifyLibrary, autoSyncLikes } = useLibrarySync({ playlists, setLikedTracks, bulkCreatePlaylists, getOrCreateFolder });
  const downloadedTracksPlaylist: Playlist = useMemo(() => ({
    id: 'downloaded_tracks',
    title: 'Local Files',
    titleAr: 'الأغاني المحملة',
    desc: 'Tracks saved locally on your device',
    descAr: 'مجموعتك من الأغاني المحملة للتشغيل بدون إنترنت',
    coverUrl: '',
    tracks: [],
    customTracks: downloadedTracks,
    isSystem: true
  }), [downloadedTracks]);

  const likedSongsPlaylist: Playlist = useMemo(() => ({
    id: 'liked_songs',
    title: 'Liked Songs',
    titleAr: 'الأغاني المفضلة',
    desc: 'Your collection of saved favorite tracks',
    descAr: 'مجموعتك الشخصية من الأغاني المفضلة',
    coverUrl: '',
    tracks: [],
    customTracks: likedTracks,
    isSystem: true
  }), [likedTracks]);

  const combinedPlaylists = useMemo(() => {
    const artworkCache = getPlaylistArtworkCache();
    return [
      likedSongsPlaylist,
      downloadedTracksPlaylist,
      ...playlists.filter((p) => p.id !== 'liked_songs' && p.id !== 'downloaded_tracks')
    ].map((pl) => {
      if (pl.id === 'liked_songs' || pl.id === 'downloaded_tracks') return pl;

      let cover = pl.coverUrl || artworkCache[pl.id] || '';

      if (!cover) {
        const firstTrack = (pl.customTracks && pl.customTracks[0]) || null;
        if (firstTrack && firstTrack.coverUrl) {
          cover = firstTrack.coverUrl;
        }
      }

      if (cover) {
        if (artworkCache[pl.id] !== cover) {
          setCachedPlaylistArtwork(pl.id, cover);
        }
        if (pl.coverUrl !== cover) {
          return { ...pl, coverUrl: cover };
        }
      }

      return pl;
    });
  }, [likedSongsPlaylist, downloadedTracksPlaylist, playlists, getPlaylistArtworkCache, setCachedPlaylistArtwork]);

  // ── Metadata editing ────────────────────────────────────────────────────
  const { ensureSharedPlaylist } = useSharedPlaylists({ setPlaylists });

  libraryBridge.current = {
    playlistsRef: { current: combinedPlaylists },
    activeRecentUserIdRef,
    addToRecentlyPlayed,
    ensureSharedPlaylist,
    autoSyncLikes,
  } satisfies LibraryBridgeApi;
  void libraryBridge;

  const libraryValue = useMemo<LibraryValue>(() => ({
    playlists: combinedPlaylists,
    createPlaylist,
    copyPlaylistLink,
    togglePlaylistPrivacy,
    createPlaylistInvite,
    bulkCreatePlaylists,
    importSoundCloudPlaylist,
    importYouTubePlaylist,
    importSpotifyPlaylist,
    updatePlaylist,
    deletePlaylist,
    createPlaylistFolder,
    getOrCreateFolder,
    movePlaylistToFolder,
    deletePlaylistFolder,
    renamePlaylistFolder,
    collapsedFolderIds,
    toggleFolderCollapse,
    addTrackToPlaylist,
    addTracksToPlaylist,
    reorderPlaylistTracks,
    removeTrackFromPlaylist,
    removeTracksFromPlaylist,
    copiedTracks,
    copyTracks,
    pushUndo,
    triggerUndo,
    openCreatePlaylistModal,
    openEditPlaylistModal,
    likedTracks,
    likedTrackIds,
    toggleLike,
    bulkAddLikedTracks,
    syncSoundCloudLikes,
    isSyncingSoundCloud,
    syncSpotifyLibrary,
    isSyncingSpotify,
    recentlyPlayed,
    clearRecentlyPlayed,
    downloadedTracks,
    downloadingTrackKeys,
    downloadTrack,
    downloadSelectedTracks,
    removeDownload,
    selectedTrackKeys,
    handleTrackClick,
    clearTrackSelection,
    selectAllTracks,
    getSelectedTracks,
    addSelectedToPlaylist,
    likeSelectedTracks,
    playSelectedTracks,
    removeSelectedFromPlaylist,
    getTrackKey,
    editMetadataModalState,
    openEditMetadataModal,
    closeEditMetadataModal,
    updateTrackMetadata,
    batchUpdateTracksMetadata,
    updatePlaylistTrackMetadata,
    isPlaylistModalOpen,
    editingPlaylist,
    pendingInitialTracks,
    closePlaylistModal,
  }), [
    combinedPlaylists, createPlaylist, copyPlaylistLink, togglePlaylistPrivacy,
    createPlaylistInvite, bulkCreatePlaylists, importSoundCloudPlaylist,
    importYouTubePlaylist, importSpotifyPlaylist, updatePlaylist, deletePlaylist,
    createPlaylistFolder, getOrCreateFolder, movePlaylistToFolder,
    deletePlaylistFolder, renamePlaylistFolder, collapsedFolderIds,
    toggleFolderCollapse, addTrackToPlaylist, addTracksToPlaylist,
    reorderPlaylistTracks, removeTrackFromPlaylist, removeTracksFromPlaylist,
    copiedTracks, copyTracks, pushUndo, triggerUndo, openCreatePlaylistModal,
    openEditPlaylistModal, likedTracks, likedTrackIds, toggleLike,
    bulkAddLikedTracks, syncSoundCloudLikes, isSyncingSoundCloud,
    syncSpotifyLibrary, isSyncingSpotify, recentlyPlayed, clearRecentlyPlayed,
    downloadedTracks, downloadingTrackKeys, downloadTrack, downloadSelectedTracks,
    removeDownload, selectedTrackKeys, handleTrackClick, clearTrackSelection,
    selectAllTracks, getSelectedTracks, addSelectedToPlaylist, likeSelectedTracks,
    playSelectedTracks, removeSelectedFromPlaylist, getTrackKey,
    editMetadataModalState, openEditMetadataModal, closeEditMetadataModal,
    updateTrackMetadata, batchUpdateTracksMetadata, updatePlaylistTrackMetadata,
    isPlaylistModalOpen, editingPlaylist, pendingInitialTracks, closePlaylistModal,
  ]);

  return <LibraryContext.Provider value={libraryValue}>{children}</LibraryContext.Provider>;
};
