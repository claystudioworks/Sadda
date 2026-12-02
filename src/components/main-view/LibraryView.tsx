import { PlaylistArtwork } from '../common/PlaylistArtwork';
import { LibraryTrackRow } from './LibraryTrackRow';
import React, { useState } from 'react';

import { usePlayerStatic } from '../../context/PlayerContext';

import { palette } from '../../data';


import { createLogger } from '../../utils/logger';

import { SFSymbol } from '../icons/SFSymbol';
import { promptFolderName } from '../ui/folderPrompt';

import { Button } from '@pikoloo/darwin-ui';

import type { Track } from '../../types';

import { useSelectionActions } from '../../context/SelectionContext';

import { extractTracksFromDragEvent } from '../dnd/DropZone';

import { useLocalLibrary } from '../../hooks/useLocalLibrary';
import { useMainViewActions } from './viewHelpers';
import { VirtualList } from '../common/VirtualList';
import { useStableCallback } from '../../hooks/useStableCallback';

const log = createLogger('LibraryView');

/** Row height in px: h-9 artwork + py-2.5. */
const LIBRARY_ROW_HEIGHT = 56;

export const LibraryView: React.FC = () => {
  const { playlists, openCreatePlaylistModal, openContextMenu, language, t, addTracksToPlaylist, downloadedTracks, removeDownload, createPlaylistFolder, requestConfirm } = usePlayerStatic();
  const { clearSelection } = useSelectionActions();
  const { logTrackRowClick, logOpenPlaylist, handleTrackDragStart, isPlayingTrack } = useMainViewActions();
  // Stable row callbacks so memoized rows skip re-rendering when this view does.
  const onRowSelect = useStableCallback(logTrackRowClick);
  const onRowDragStart = useStableCallback(handleTrackDragStart);
  const onRowContextMenu = useStableCallback((e: React.MouseEvent, tr: Track) => openContextMenu(e, 'track', tr));
  const onRemoveDownload = useStableCallback((tr: Track) => removeDownload(tr.id || tr.t));
  const { tracks: localTracks, folders: localFolders, scanning: localScanning, error: localError, addFolder, removeFolder } = useLocalLibrary();
  const [libTab, setLibTab] = useState<'all' | 'playlists' | 'downloaded' | 'local'>('all');
  const [libDragTargetId, setLibDragTargetId] = useState<string | null>(null);
  const handleLibDragOver = (e: React.DragEvent, pId: string) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    if (libDragTargetId !== pId) {
      setLibDragTargetId(pId);
    }
  };
  const handleLibDragLeave = (e: React.DragEvent, pId: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (libDragTargetId === pId) {
      setLibDragTargetId(null);
    }
  };
  const handleLibDrop = (e: React.DragEvent, pId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setLibDragTargetId(null);
    try {
      const tracksToAdd = extractTracksFromDragEvent(e);
      if (tracksToAdd.length > 0) {
        log.debug('Drop add-to-playlist', { playlistId: pId, count: tracksToAdd.length });
        addTracksToPlaylist(pId, tracksToAdd);
        clearSelection();
      }
    } catch (err) {
      log.warn('Library drop failed', err);
    }
  };
  return (
    <>
            <section className="space-y-6">
              <div className="page-heading-row">
                <div>
                  <h1 className="page-title font-special">
                    {t.library}
                  </h1>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => openCreatePlaylistModal()}
                    leftIcon={<SFSymbol name="plus" className="w-3.5 h-3.5" />}
                  >
                    <span>{language === 'ar' ? 'إنشاء قائمة' : 'Create playlist'}</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      void promptFolderName(requestConfirm, language).then((name) => {
                        if (name) createPlaylistFolder(name, name);
                      });
                    }}
                    leftIcon={<SFSymbol name="folder.badge.plus" className="w-4 h-4" />}
                  >
                    <span>{language === 'ar' ? 'إنشاء مجلد' : 'New folder'}</span>
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={localScanning}
                    onClick={async () => {
                      try {
                        const found = await addFolder();
                        if (found !== null) setLibTab('local');
                      } catch (err) {
                        log.warn('Failed to scan local folder', err);
                      }
                    }}
                    leftIcon={
                      <SFSymbol name="folder" className="w-3.5 h-3.5" />
                    }
                  >
                    <span>{language === 'ar' ? 'مجلد محلي' : 'Local folder'}</span>
                  </Button>
                </div>
              </div>

              {/* PLAYLISTS & FOLDERS GRID */}
              <div className="media-grid-5">
                {playlists.map((p, i) => {
                  const isFolder = Boolean(p.isFolder);
                  const childCount = isFolder
                    ? playlists.filter((child) => !child.isFolder && child.folderId === p.id).length
                    : (p.customTracks ? p.customTracks.length : p.tracks.length);

                  return (
                    <div
                      key={'lib_' + p.id}
                      onClick={() => {
                        if (!isFolder) {
                          logOpenPlaylist(p);
                        }
                      }}
                      onContextMenu={(e) => openContextMenu(e, 'playlist', p)}
                      onDragOver={(e) => handleLibDragOver(e, p.id)}
                      onDragEnter={(e) => handleLibDragOver(e, p.id)}
                      onDragLeave={(e) => handleLibDragLeave(e, p.id)}
                      onDrop={(e) => handleLibDrop(e, p.id)}
                      className={`cursor-pointer relative transition-colors group select-none ${libDragTargetId === p.id ? 'opacity-80' : ''
                        }`}
                    >
                      <div className="w-full aspect-square rounded overflow-hidden mb-2 shadow-md shrink-0 relative cursor-pointer bg-surface-hover flex items-center justify-center">
                        {isFolder ? (
                          <div className="w-full h-full bg-gradient-to-br from-primary/20 to-primary/10 border border-primary/20 flex flex-col items-center justify-center gap-2">
                            <SFSymbol name="folder.fill" className="w-12 h-12 text-primary" />
                            <span className="text-2xs font-semibold text-primary/90">
                              {language === 'ar' ? 'مجلد' : 'Folder'}
                            </span>
                          </div>
                        ) : (
                          <PlaylistArtwork id={p.id} title={p.title} coverUrl={p.coverUrl} fallbackColor={palette[i % palette.length]} size="card" />
                        )}
                      </div>
                      <p className="text-sm font-semibold truncate text-ink">
                        {language === 'ar' && p.titleAr ? p.titleAr : p.title}
                      </p>
                      <p className="text-xs truncate mt-0.5 text-ink-faint">
                        {isFolder
                          ? `${childCount} ${language === 'ar' ? 'قوائم' : 'playlists'}`
                          : `${childCount} ${language === 'ar' ? 'أغنية' : 'songs'}`}
                      </p>
                    </div>
                  );
                })}
              </div>

              {/* Local Files SECTION */}
              {downloadedTracks.length > 0 && (
                <div className="space-y-3 pt-4">
                  <div className="flex items-baseline justify-between">
                    <h2 className="text-lg font-special text-ink">
                      {language === 'ar' ? 'الأغاني المحملة (للتشغيل بدون إنترنت)' : 'Local Files (Offline)'}
                    </h2>
                    <span className="text-xs font-numeral text-ink-faint">
                      {downloadedTracks.length} {language === 'ar' ? 'أغنية' : 'tracks'}
                    </span>
                  </div>

                  <VirtualList
                    items={downloadedTracks}
                    rowHeight={LIBRARY_ROW_HEIGHT}
                    getKey={(tr, idx) => `downloaded_${tr.id || ''}_${idx}`}
                    renderItem={(tr, idx) => (
                      <LibraryTrackRow
                        track={tr}
                        index={idx}
                        list={downloadedTracks}
                        listId="downloaded_tracks"
                        variant="downloaded"
                        isCurrent={isPlayingTrack(tr, idx)}
                        onSelect={onRowSelect}
                        onDragStart={onRowDragStart}
                        onContextMenu={onRowContextMenu}
                        onRemove={onRemoveDownload}
                      />
                    )}
                  />
                </div>
              )}

              {/* LOCAL FOLDERS (remembered across restarts) */}
              {(localFolders.length > 0 || localScanning || localError) && (
                <div className="flex flex-wrap items-center gap-2 pt-4">
                  {localFolders.map((f) => (
                    <span key={f} className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs bg-surface-hover text-ink-muted">
                      <SFSymbol name="folder" className="w-3 h-3" />
                      <span className="max-w-[16rem] truncate" title={f}>{f}</span>
                      <button
                        type="button"
                        aria-label={language === 'ar' ? 'إزالة المجلد' : `Remove folder ${f}`}
                        onClick={() => { void removeFolder(f); }}
                        className="hit-expand -m-1 p-1 rounded-full cursor-pointer hover:text-ink"
                      >
                        <SFSymbol name="xmark" className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  {localScanning && (
                    <span className="text-xs text-ink-faint">
                      {language === 'ar' ? 'جارٍ فحص المجلدات…' : 'Scanning folders…'}
                    </span>
                  )}
                  {localError && <span className="text-xs text-amber-400">{localError}</span>}
                </div>
              )}

              {/* LOCAL FOLDER TRACKS SECTION */}
              {localTracks.length > 0 && (
                <div className="space-y-3 pt-4">
                  <div className="flex items-baseline justify-between">
                    <h2 className="text-lg font-special text-ink">
                      {language === 'ar' ? 'أغاني المجلد المحلي' : 'Local Folder Tracks'}
                    </h2>
                    <span className="text-xs font-numeral text-ink-faint">
                      {localTracks.length} {language === 'ar' ? 'ملفات' : 'files'}
                    </span>
                  </div>
                  <VirtualList
                    items={localTracks}
                    rowHeight={LIBRARY_ROW_HEIGHT}
                    getKey={(tr, idx) => `local_${tr.id || ''}_${idx}`}
                    renderItem={(tr, idx) => (
                      <LibraryTrackRow
                        track={tr}
                        index={idx}
                        list={localTracks}
                        listId="main_view"
                        variant="local"
                        isCurrent={isPlayingTrack(tr, idx)}
                        onSelect={onRowSelect}
                        onContextMenu={onRowContextMenu}
                      />
                    )}
                  />
                </div>
              )}
            </section>
    </>
  );
};
