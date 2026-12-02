import * as React from 'react';
import { createLogger } from '../../../utils/logger';
import { isTrackLiked } from '../../../utils/identity';
import { ContextMenuItem, ContextMenuSeparator } from './primitives';

import { cn } from '../../../lib/utils';

import { SFSymbol } from '../../icons/SFSymbol';

import { Track, Playlist } from '../../../types';

import { usePlayerStatic } from '../../../context/PlayerContext';

import { getTrackSource, getTrackExternalUrl, getSourceBadgeLabel, isTrackFromRealAlbum, isSoundCloudTrack, isSoundCloudUnresolvedCreator,  } from '../../../utils/trackSource';

import { useSelection } from '../../../context/SelectionContext';
import type { ContextMenuState } from './types';
import { albumTargetFromTrack } from '../../../utils/trackArtists';

const log = createLogger('TrackMenu');

interface TrackMenuProps {
  menu: ContextMenuState;
  onClose: () => void;
  showPlaylistsSubmenu: boolean;
  setShowPlaylistsSubmenu: React.Dispatch<React.SetStateAction<boolean>>;
  scheduleSubmenuClose: () => void;
  handleSubmenuEnter: () => void;
  handleSubmenuLeave: () => void;
  isMulti: boolean;
  setCopiedMessage: React.Dispatch<React.SetStateAction<boolean>>;
}

export const TrackMenu: React.FC<TrackMenuProps> = ({ menu, onClose, showPlaylistsSubmenu, setShowPlaylistsSubmenu, scheduleSubmenuClose, handleSubmenuEnter, handleSubmenuLeave, isMulti, setCopiedMessage }) => {
  const { addToQueue, addTracksToQueue, removeFromQueue, toggleLike, likedTrackIds, playlists, inspectArtist, inspectAlbum, openTrackPage, currentView, activePlaylistId, removeTrackFromPlaylist, language, downloadTrack, downloadSelectedTracks, startTrackRadio, openEditMetadataModal, showToast } = usePlayerStatic();
  const { selectedTracks, selectedCount, clearSelection } = useSelection();
  const track = menu.track;
  const submenuButtonRef = React.useRef<HTMLButtonElement>(null);
  if (!track) return null;
  const isLiked = isTrackLiked(likedTrackIds, track);
  const multiCount = selectedCount;
  const handleAddToQueue = () => {
    if (!track) return;
    if (isMulti) {
      addTracksToQueue(selectedTracks);
      showToast(
        language === 'ar'
          ? `تمت إضافة ${selectedTracks.length} مقطع إلى قائمة الانتظار`
          : `Added ${selectedTracks.length} tracks to Queue`,
        'success'
      );
      clearSelection();
    } else {
      addToQueue(track);
      showToast(
        language === 'ar' ? `تمت الإضافة إلى قائمة الانتظار: ${track.t}` : `Added to Queue: ${track.t}`,
        'success'
      );
    }
    log.debug('Add to Queue', { isMulti, count: isMulti ? selectedTracks.length : 1 });
    onClose();
  };
  const handleToggleLike = () => {
    if (isMulti) {
      selectedTracks.forEach((t) => toggleLike(t));
      showToast(
        language === 'ar'
          ? `تمت إضافة ${selectedTracks.length} إلى المفضلة`
          : `Saved ${selectedTracks.length} tracks to Liked`,
        'success'
      );
      clearSelection();
    } else if (track) {
      const wasLiked = isTrackLiked(likedTrackIds, track);
      toggleLike(track);
      showToast(
        wasLiked
          ? (language === 'ar' ? `أُزيل "${track.t}" من المفضلة` : `Removed "${track.t}" from Liked`)
          : (language === 'ar' ? `أُضيف "${track.t}" إلى المفضلة` : `Saved "${track.t}" to Liked Songs`),
        wasLiked ? 'info' : 'success'
      );
    }
    onClose();
  };
  const removePlaylistId = menu?.trackPlaylistId || (currentView === 'playlist' ? activePlaylistId : undefined);
  const canRemoveFromPlaylist = Boolean(
    track && removePlaylistId && removePlaylistId !== 'liked_songs' && removePlaylistId !== 'downloaded_tracks'
  );
  const queueSlotId = track ? (track as unknown as { queueSlotId?: string }).queueSlotId : undefined;
  const handleCopyTrackLink = () => {
    if (!track) return;
    const url = getTrackExternalUrl(track);
    navigator.clipboard.writeText(url).catch(err => {
      log.warn('Clipboard write failed', err);
    });
    setCopiedMessage(true);
    setTimeout(() => {
      setCopiedMessage(false);
      onClose();
    }, 800);
  };
  return (
    <>
      {(() => {
                const isSoundCloudCreator = isSoundCloudUnresolvedCreator(track);

                return (
                  <div className="space-y-0.5">
                    {/* Header Info */}
                    <div className="px-2.5 py-1.5 border-b border-line mb-1">
                      {isMulti ? (
                        <>
                          <p className="font-semibold truncate text-link">
                            {language === 'ar' ? `تم تحديد ${multiCount} أغنية` : `${multiCount} tracks selected`}
                          </p>
                          <p className="text-2xs truncate text-ink-muted">
                            {language === 'ar' ? 'خيارات التحديد المتعدد' : 'Batch actions'}
                          </p>
                        </>
                      ) : (
                        <>
                          <div className="flex items-center gap-1.5">
                            <p className="font-semibold truncate text-ink flex-1 min-w-0">{track.t}</p>
                            {(() => {
                              const source = getTrackSource(track!);
                              return (
                                <span
                                  className="text-4xs font-semibold px-1.5 py-0.5 rounded-full shrink-0 capitalize"
                                  style={{ background: source.bgColor, color: source.color }}
                                >
                                  {getSourceBadgeLabel(track!)}
                                </span>
                              );
                            })()}
                          </div>
                          <p className="text-xs truncate text-ink-muted">{track.a}</p>
                        </>
                      )}
                    </div>

                    {/* Add to Queue */}
                    <ContextMenuItem
                      icon={<SFSymbol name="text.badge.plus" className="w-4 h-4 text-ink-muted" />}
                      onMouseEnter={scheduleSubmenuClose}
                      onSelect={handleAddToQueue}
                    >
                      {language === 'ar' ? 'إضافة إلى قائمة الانتظار' : 'Add to Queue'}
                    </ContextMenuItem>

                    {/* Start Radio */}
                    {track && (
                      <ContextMenuItem
                        icon={<SFSymbol name="dot.radiowaves.left.and.right" className="w-4 h-4 text-ink-muted" />}
                        onMouseEnter={scheduleSubmenuClose}
                        onSelect={() => {
                          if (track) {
                            startTrackRadio(track);
                          }
                          onClose();
                        }}
                      >
                        {language === 'ar' ? 'بدء راديو الأغنية' : 'Start Song Radio'}
                      </ContextMenuItem>
                    )}

                    {/* Like / Save Track */}
                    <ContextMenuItem
                      icon={
                        <SFSymbol
                          name={isLiked ? 'heart.fill' : 'heart'}
                          className={cn('w-4 h-4', isLiked ? 'text-primary' : 'text-ink-muted')}
                        />
                      }
                      onMouseEnter={scheduleSubmenuClose}
                      onSelect={handleToggleLike}
                    >
                      {isMulti
                        ? (language === 'ar' ? `إضافة ${multiCount} للمفضلة` : `Save ${multiCount} Tracks to Liked`)
                        : isLiked
                          ? (language === 'ar' ? 'إزالة من المفضلة' : 'Remove from Liked')
                          : (language === 'ar' ? 'إضافة إلى المفضلة' : 'Save to Liked Songs')}
                    </ContextMenuItem>

                    {/* Remove from Queue (when opened from a queued track) */}
                    {queueSlotId && (
                      <ContextMenuItem
                        icon={<SFSymbol name="xmark" className="w-4 h-4 text-ink-muted" />}
                        onMouseEnter={scheduleSubmenuClose}
                        onSelect={() => {
                          removeFromQueue(queueSlotId);
                          showToast(language === 'ar' ? 'أُزيل من قائمة الانتظار' : 'Removed from Queue', 'info');
                          onClose();
                        }}
                      >
                        {language === 'ar' ? 'إزالة من قائمة الانتظار' : 'Remove from Queue'}
                      </ContextMenuItem>
                    )}

                    {/* Remove from Playlist (playlist row context) */}
                    {canRemoveFromPlaylist && (
                      <ContextMenuItem
                        destructive
                        icon={<SFSymbol name="minus" className="w-4 h-4 text-danger" />}
                        onMouseEnter={scheduleSubmenuClose}
                        onSelect={() => {
                          const pid = removePlaylistId as string;
                          if (typeof menu?.trackIndex === 'number') {
                            removeTrackFromPlaylist(pid, menu.trackIndex);
                          } else if (track) {
                            const pl = playlists.find((p) => p.id === pid);
                            const list = pl?.customTracks && pl.customTracks.length > 0 ? pl.customTracks : undefined;
                            const idx = list?.findIndex((t) =>
                              (t.id && t.id === track?.id) || (t.t === track?.t && t.a === track?.a)
                            ) ?? -1;
                            if (idx >= 0) removeTrackFromPlaylist(pid, idx);
                          }
                          showToast(language === 'ar' ? 'أُزيل من قائمة التشغيل' : 'Removed from playlist', 'info');
                          onClose();
                        }}
                      >
                        {language === 'ar' ? 'إزالة من قائمة التشغيل' : 'Remove from Playlist'}
                      </ContextMenuItem>
                    )}

                    {/* Download Track */}
                    <ContextMenuItem
                      icon={<SFSymbol name="arrow.down.circle" className="w-4 h-4 text-ink-muted" />}
                      onMouseEnter={scheduleSubmenuClose}
                      onSelect={() => {
                        if (isMulti) {
                          downloadSelectedTracks(selectedTracks);
                        } else if (track) {
                          downloadTrack(track);
                        }
                        onClose();
                      }}
                    >
                      {isMulti
                        ? (language === 'ar' ? `تحميل ${multiCount} أغاني` : `Download ${multiCount} Tracks`)
                        : (language === 'ar' ? 'تحميل الأغنية' : 'Download Track')}
                    </ContextMenuItem>

                    {/* Add to Playlist Submenu Trigger */}
                    <div
                      className="relative"
                      onMouseEnter={handleSubmenuEnter}
                      onMouseLeave={handleSubmenuLeave}
                    >
                      <button
                        ref={submenuButtonRef}
                        type="button"
                        onMouseEnter={handleSubmenuEnter}
                        onClick={() => {
                          if (showPlaylistsSubmenu) {
                            setShowPlaylistsSubmenu(false);
                          } else {
                            handleSubmenuEnter();
                          }
                        }}
                        className="w-full flex items-center justify-between px-2.5 py-2 rounded-xl text-ink hover:bg-surface-hover hover:text-ink transition-colors cursor-pointer text-start"
                      >
                        <div className="flex items-center gap-2.5">
                          <SFSymbol name="plus.square" className="w-4 h-4 text-ink-muted shrink-0" />
                          <span>{language === 'ar' ? 'إضافة إلى قائمة تشغيل' : 'Add to Playlist'}</span>
                        </div>
                        <SFSymbol
                          name={language === 'ar' ? 'chevron.left' : 'chevron.right'}
                          className="w-3.5 h-3.5 opacity-50 shrink-0"
                        />
                      </button>
                    </div>

                    <ContextMenuSeparator />

                    {/* Inspect Artist / Creator Profile */}
                    <ContextMenuItem
                      icon={<SFSymbol name="person.crop.circle" className="w-4 h-4 text-ink-muted" />}
                      onMouseEnter={scheduleSubmenuClose}
                      onSelect={() => {
                        if (track) {
                          inspectArtist(track);
                        }
                        onClose();
                      }}
                    >
                      {isSoundCloudCreator || isSoundCloudTrack(track)
                        ? (language === 'ar' ? 'عرض حساب المنشئ' : 'Go to Creator Profile')
                        : (language === 'ar' ? 'عرض الفنان' : 'Go to Artist')}
                    </ContextMenuItem>

                    {/* Inspect Album */}
                    {track && isTrackFromRealAlbum(track) && (
                      <ContextMenuItem
                        icon={<SFSymbol name="opticaldisc" className="w-4 h-4 text-ink-muted" />}
                        onMouseEnter={scheduleSubmenuClose}
                        onSelect={() => {
                          if (track && track.album) {
                            inspectAlbum(albumTargetFromTrack(track));
                          }
                          onClose();
                        }}
                      >
                        {language === 'ar' ? 'عرض الألبوم' : 'Go to Album'}
                      </ContextMenuItem>
                    )}

                    {/* Edit Info / Metadata — playlist-aware */}
                    <ContextMenuItem
                      icon={<SFSymbol name="pencil" className="w-4 h-4 text-ink-muted" />}
                      onMouseEnter={scheduleSubmenuClose}
                      onSelect={() => {
                        const playlistContext = currentView === 'playlist' ? activePlaylistId : null;
                        if (isMulti) {
                          openEditMetadataModal(selectedTracks, playlistContext);
                          clearSelection();
                        } else if (track) {
                          openEditMetadataModal(track, playlistContext);
                        }
                        onClose();
                      }}
                    >
                      {language === 'ar' ? 'تعديل البيانات' : 'Edit Info'}
                    </ContextMenuItem>

                    {/* Song details */}
                    <ContextMenuItem
                      icon={<SFSymbol name="info.circle" className="w-4 h-4 text-ink-muted" />}
                      onMouseEnter={scheduleSubmenuClose}
                      onSelect={() => {
                        if (track) {
                          openTrackPage(track);
                        }
                        onClose();
                      }}
                    >
                      {language === 'ar' ? 'تفاصيل الأغنية' : 'Song details'}
                    </ContextMenuItem>

                    {/* Copy Track Link */}
                    <ContextMenuItem
                      icon={<SFSymbol name="link" className="w-4 h-4 text-ink-muted" />}
                      onMouseEnter={scheduleSubmenuClose}
                      onSelect={handleCopyTrackLink}
                    >
                      {language === 'ar' ? 'نسخ رابط الأغنية' : 'Copy Track Link'}
                    </ContextMenuItem>
                  </div>
                );
              })()}
    </>
  );
};
