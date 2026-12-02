import * as React from 'react';
import { ContextMenuItem } from './primitives';

import { SFSymbol } from '../../icons/SFSymbol';


import { usePlayerStatic } from '../../../context/PlayerContext';

import { getPinnedPlaylistIds, togglePinnedPlaylist,  } from '../../../utils/playlistStorage';

import { useOptionalUser } from '../../../context/UserContext';
import type { ContextMenuState } from './types';

interface PlaylistMenuProps {
  menu: ContextMenuState;
  onClose: () => void;
  folderSubmenuOpen: boolean;
  openFolderSubmenu: (e: React.MouseEvent) => void;
  closeFolderSubmenuSoon: () => void;
}

const isPlaylistPinned = (userId: string | null | undefined, playlistId: string): boolean => {
  try {
    return getPinnedPlaylistIds(userId).includes(playlistId);
  } catch {
    return false;
  }
};
export const PlaylistMenu: React.FC<PlaylistMenuProps> = ({ menu, onClose, folderSubmenuOpen, openFolderSubmenu, closeFolderSubmenuSoon }) => {
  const { playPlaylist, playlists, openEditPlaylistModal, openCreatePlaylistModal, deletePlaylist, copyPlaylistLink, togglePlaylistPrivacy, deletePlaylistFolder, renamePlaylistFolder, language, requestConfirm } = usePlayerStatic();
  const playlist = menu.playlist;
  const userContext = useOptionalUser();
  const user = userContext?.user;
  if (!playlist) return null;

  const folderTrigger = (
    <div onMouseEnter={openFolderSubmenu} onMouseLeave={closeFolderSubmenuSoon}>
      <button type="button" aria-haspopup="menu" aria-expanded={folderSubmenuOpen}
        onClick={(e) => { if (folderSubmenuOpen) closeFolderSubmenuSoon(); else openFolderSubmenu(e); }}
        className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-ink hover:bg-surface-hover transition-colors cursor-pointer text-start">
        <span className="flex items-center gap-2.5"><SFSymbol name="folder.fill" className="w-4 h-4 text-ink-muted" />{language === 'ar' ? 'نقل إلى مجلد' : 'Move to Folder'}</span>
        <SFSymbol name={language === 'ar' ? 'chevron.left' : 'chevron.right'} className="w-3.5 h-3.5 opacity-50" />
      </button>
    </div>
  );

  return (
    <>
      {(() => {
                const isMultiPlaylist = Boolean(menu.selectedPlaylists && menu.selectedPlaylists.length > 1);
                const multiPlaylistCount = menu.selectedPlaylists?.length || 1;
                const selectedPlaylists = menu.selectedPlaylists || [playlist];

                if (isMultiPlaylist) {
                  return (
                    <div className="space-y-0.5">
                      {/* Header Info */}
                      <div className="px-2.5 py-1.5 border-b border-line mb-1 truncate">
                        <p className="font-semibold truncate text-link">
                          {language === 'ar'
                            ? `تم تحديد ${multiPlaylistCount} قوائم`
                            : `${multiPlaylistCount} items selected`}
                        </p>
                        <p className="text-2xs truncate text-ink-muted">
                          {language === 'ar' ? 'خيارات التحديد المتعدد' : 'Batch actions'}
                        </p>
                      </div>

                      {folderTrigger}

                      {/* Delete multiple playlists / folders */}
                      <ContextMenuItem
                        destructive
                        icon={<SFSymbol name="trash.fill" className="w-4 h-4 text-danger" />}
                        onSelect={() => {
                          const deletable = selectedPlaylists.filter((p) => p.id !== 'liked_songs' && p.id !== 'downloaded_tracks');
                          const runDelete = () => {
                            deletable.forEach((p) => {
                              if (p.isFolder) deletePlaylistFolder(p.id, true);
                              else deletePlaylist(p.id, true);
                            });
                          };
                          // Nothing is lost by deleting empty folders: skip the warning.
                          const onlyEmptyFolders = deletable.every(
                            (p) => p.isFolder && !playlists.some((c) => c.folderId === p.id),
                          );
                          if (onlyEmptyFolders) {
                            runDelete();
                            onClose();
                            return;
                          }
                          void requestConfirm({
                            title: language === 'ar' ? 'حذف العناصر المحددة' : 'Delete selected items',
                            message: language === 'ar'
                              ? `هل أنت متأكد من حذف ${multiPlaylistCount} من العناصر المحددة؟`
                              : `Are you sure you want to delete ${multiPlaylistCount} selected items?`,
                            confirmLabel: language === 'ar' ? 'حذف' : 'Delete',
                            danger: true,
                          }).then((ok) => {
                            if (ok) {
                              selectedPlaylists.forEach((p) => {
                                if (p.id !== 'liked_songs' && p.id !== 'downloaded_tracks') {
                                  if (p.isFolder) {
                                    deletePlaylistFolder(p.id, true);
                                  } else {
                                    deletePlaylist(p.id, true);
                                  }
                                }
                              });
                            }
                          });
                          onClose();
                        }}
                      >
                        {language === 'ar' ? `حذف ${multiPlaylistCount} عناصر` : `Delete ${multiPlaylistCount} Items`}
                      </ContextMenuItem>
                    </div>
                  );
                }

                return (
                  <div className="space-y-0.5">
                    {playlist.isFolder ? (
                      <>
                        <div className="px-2.5 py-1.5 border-b border-line mb-1 flex items-center gap-2">
                          <SFSymbol name="folder.fill" className="w-4 h-4 text-primary shrink-0" />
                          <p className="font-semibold truncate text-ink">{playlist.title}</p>
                        </div>

                        <ContextMenuItem
                          icon={<SFSymbol name="plus" className="w-4 h-4 text-primary" />}
                          onSelect={() => {
                            openCreatePlaylistModal?.();
                            onClose();
                          }}
                        >
                          {language === 'ar' ? 'إنشاء قائمة بالداخل' : 'New Playlist Inside'}
                        </ContextMenuItem>

                        <ContextMenuItem
                          icon={<SFSymbol name="pencil" className="w-4 h-4 text-ink-muted" />}
                          onSelect={() => {
                            if (playlist) {
                              const next = window.prompt(
                                language === 'ar' ? 'أدخل اسم المجلد الجديد:' : 'Enter new folder name:',
                                playlist?.title || ''
                              );
                              // NOTE: kept as a fallback — primary rename path is now
                              // inline in the Sidebar (double-click the folder title).
                              if (next && playlist) {
                                renamePlaylistFolder(playlist.id, next);
                              }
                            }
                            onClose();
                          }}
                        >
                          {language === 'ar' ? 'إعادة تسمية المجلد' : 'Rename Folder'}
                        </ContextMenuItem>

                        <ContextMenuItem
                          icon={<SFSymbol name="checkmark.circle.fill" className="w-4 h-4 text-ink-muted" />}
                          onSelect={() => {
                            window.dispatchEvent(new CustomEvent('sadda-sidebar-select', { detail: { id: playlist.id } }));
                            onClose();
                          }}
                        >
                          {language === 'ar' ? 'تحديد' : 'Select'}
                        </ContextMenuItem>

                        <ContextMenuItem
                          destructive
                          icon={<SFSymbol name="trash.fill" className="w-4 h-4 text-danger" />}
                          onSelect={() => {
                            if (playlist) deletePlaylistFolder(playlist.id);
                            onClose();
                          }}
                        >
                          {language === 'ar' ? 'حذف المجلد' : 'Delete Folder'}
                        </ContextMenuItem>
                      </>
                    ) : (
                      <>
                        <div className="px-2.5 py-1.5 border-b border-line mb-1 truncate">
                          <p className="font-semibold truncate text-ink">{playlist.title}</p>
                        </div>

                        <ContextMenuItem
                          icon={<SFSymbol name="play.fill" className="w-4 h-4 text-ink" />}
                          onSelect={() => {
                            if (playlist) playPlaylist(playlist.id);
                            onClose();
                          }}
                        >
                          {language === 'ar' ? 'تشغيل القائمة' : 'Play Playlist'}
                        </ContextMenuItem>

                        {/* Sidebar pin (Sonora pins parity) */}
                        {(() => {
                          const pinned = playlist ? isPlaylistPinned(user?.id, playlist.id) : false;
                          return (
                            <ContextMenuItem
                              icon={<SFSymbol name={pinned ? 'pin.fill' : 'pin'} className="w-4 h-4 text-ink-muted" />}
                              onSelect={() => {
                                if (playlist) togglePinnedPlaylist(user?.id, playlist.id);
                                onClose();
                              }}
                            >
                              {pinned
                                ? (language === 'ar' ? 'إلغاء التثبيت' : 'Unpin from top')
                                : (language === 'ar' ? 'تثبيت في الأعلى' : 'Pin to top')}
                            </ContextMenuItem>
                          );
                        })()}

                        <ContextMenuItem
                          icon={<SFSymbol name="pencil" className="w-4 h-4 text-ink-muted" />}
                          onSelect={() => {
                            if (playlist) openEditPlaylistModal(playlist);
                            onClose();
                          }}
                        >
                          {language === 'ar' ? 'تعديل التفاصيل' : 'Edit Playlist'}
                        </ContextMenuItem>

                        {/* Make Public / Private Toggle */}
                        {playlist.id !== 'liked_songs' && playlist.id !== 'downloaded_tracks' && (
                          <ContextMenuItem
                            icon={<SFSymbol name={playlist.isPublic ? 'lock.fill' : 'globe'} className="w-4 h-4 text-ink-muted" />}
                            onSelect={async () => {
                              if (playlist) await togglePlaylistPrivacy(playlist.id);
                              onClose();
                            }}
                          >
                            {playlist.isPublic
                              ? (language === 'ar' ? 'جعل القائمة خاصة' : 'Make Private')
                              : (language === 'ar' ? 'جعل القائمة عامة' : 'Make Public')}
                          </ContextMenuItem>
                        )}

                        {/* Publish-on-share: the only path that creates a server row */}
                        {playlist.id !== 'liked_songs' && playlist.id !== 'downloaded_tracks' && (
                          <ContextMenuItem
                            icon={<SFSymbol name="link" className="w-4 h-4 text-link" />}
                            onSelect={() => {
                              if (playlist) copyPlaylistLink(playlist.id);
                              onClose();
                            }}
                          >
                            {language === 'ar' ? 'نسخ رابط القائمة' : 'Copy Playlist Link'}
                          </ContextMenuItem>
                        )}

                        {playlist.id !== 'liked_songs' && playlist.id !== 'downloaded_tracks' && folderTrigger}

                        {playlist.id !== 'liked_songs' && playlist.id !== 'downloaded_tracks' && (
                          <ContextMenuItem
                            icon={<SFSymbol name="checkmark.circle.fill" className="w-4 h-4 text-ink-muted" />}
                            onSelect={() => {
                              window.dispatchEvent(new CustomEvent('sadda-sidebar-select', { detail: { id: playlist.id } }));
                              onClose();
                            }}
                          >
                            {language === 'ar' ? 'تحديد' : 'Select'}
                          </ContextMenuItem>
                        )}
                        {playlist.id !== 'liked_songs' && playlist.id !== 'downloaded_tracks' && (
                          <ContextMenuItem
                            destructive
                            icon={<SFSymbol name="trash.fill" className="w-4 h-4 text-danger" />}
                            onSelect={() => {
                              if (playlist) deletePlaylist(playlist.id);
                              onClose();
                            }}
                          >
                            {language === 'ar' ? 'حذف القائمة' : 'Delete Playlist'}
                          </ContextMenuItem>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}
    </>
  );
};
