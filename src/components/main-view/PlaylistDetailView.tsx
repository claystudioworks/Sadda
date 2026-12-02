import { FrameModal } from '../ui/FrameModal';
import { SpotifyProfilePanel } from './SpotifyBrowse';
import React, { useState, useEffect, useRef, useMemo, useDeferredValue } from 'react';

import { motion, AnimatePresence } from 'framer-motion';

import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';

import { usePlayerStatic } from '../../context/PlayerContext';

import { useUser } from '../../context/UserContext';

import { palette } from '../../data';

import { Track, Playlist } from '../../types';

import type { SharedPlaylistResult } from '../../services/saddaCloud';



import { createLogger } from '../../utils/logger';
import { isTrackLiked } from '../../utils/identity';

import { SFSymbol } from '../icons/SFSymbol';

import { Art } from '../common/Art';
import { PlaylistArtwork } from '../common/PlaylistArtwork';
import { PopoverMenu, PopoverMenuItem } from '../common/PopoverMenu';

import { SearchInput } from '../common/SearchInput';

import { TrackRow, TRACK_ROW_HEIGHT, trackSortableId } from '../TrackRow';

import { VirtualList } from '../common/VirtualList';

import { useTrackListHandlers } from '../../hooks/useTrackListHandlers';

import { totalDurationSeconds } from '../../lib/format';

import { sortAndFilterTracks, type PlaylistSortField } from './playlistSort';

import { useSelectionActions } from '../../context/SelectionContext';

import { extractTracksFromDragEvent } from '../dnd/DropZone';

import { ExtractedColor, getCachedDominantColor, extractDominantColor } from '../../utils/colorExtractor';

import { useMainViewActions } from './viewHelpers';

const log = createLogger('PlaylistDetailView');

const EMPTY_TRACKS: Track[] = [];
const EMPTY_IDS: string[] = [];


interface PlaylistDetailViewProps {
  activePlaylist: Playlist;
  tracks: Track[];
  readOnly?: boolean;
}

export const PlaylistDetailView: React.FC<PlaylistDetailViewProps> = ({ activePlaylist, tracks, readOnly = false }) => {
  const { playlists, playPlaylist, playTrack, currentTrack, isPlaying, openEditPlaylistModal, deletePlaylist, likedTrackIds, language, t, addTracksToPlaylist, downloadedTracks, downloadSelectedTracks, toggleShuffle, isShuffled, copyPlaylistLink, togglePlaylistPrivacy, createPlaylistInvite, togglePlayPause, openAddToPlaylistPalette, setCurrentView } = usePlayerStatic();
  const { clearSelection, selectAll } = useSelectionActions();
  const { user } = useUser();
  const { isPlayingTrack } = useMainViewActions();
  const [spotifyContributor, setSpotifyContributor] = useState<Track['addedBy']>();
  const showSpotifyCredits = tracks.some((track) => Boolean(track.addedBy));
  const [playlistGlowColor, setPlaylistGlowColor] = useState<ExtractedColor | null>(null);
  const [playlistSortField, setPlaylistSortField] = useState<PlaylistSortField>('custom');
  const [playlistSortDirection, setPlaylistSortDirection] = useState<'asc' | 'desc'>('asc');
  const [playlistSearchQuery, setPlaylistSearchQuery] = useState('');
  const [showPlaylistSearch, setShowPlaylistSearch] = useState(false);
  const [showPlaylistMoreMenu, setShowPlaylistMoreMenu] = useState(false);
  const [showSortDropdown, setShowSortDropdown] = useState(false);
  const sortDropdownRef = useRef<HTMLDivElement>(null);
  const playlistMoreMenuRef = useRef<HTMLDivElement>(null);
  const toggleSortDropdown = () => {
    setShowSortDropdown((prev) => !prev);
  };
  const closeSortDropdown = () => {
    setShowSortDropdown(false);
  };
  const [isPlaylistDropTarget, setIsPlaylistDropTarget] = useState(false);
  const playlistDragCounterRef = useRef(0);
  const handleSortClick = (field: PlaylistSortField) => {
    if (playlistSortField === field) {
      setPlaylistSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setPlaylistSortField(field);
      setPlaylistSortDirection('asc');
    }
  };
  const logEditPlaylist = (p: Playlist) => {
    log.debug('Edit playlist', { playlistId: p.id });
    openEditPlaylistModal(p);
  };
  const logDeletePlaylist = (pId: string) => {
    log.debug('Delete playlist', { playlistId: pId });
    deletePlaylist(pId);
  };
  const handlePlaylistViewDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    playlistDragCounterRef.current += 1;
    if (playlistDragCounterRef.current === 1) {
      setIsPlaylistDropTarget(true);
    }
  };
  const handlePlaylistViewDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    if (!isPlaylistDropTarget) setIsPlaylistDropTarget(true);
  };
  const handlePlaylistViewDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    playlistDragCounterRef.current = Math.max(0, playlistDragCounterRef.current - 1);
    if (playlistDragCounterRef.current === 0) {
      setIsPlaylistDropTarget(false);
    }
  };
  const handlePlaylistViewDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    playlistDragCounterRef.current = 0;
    setIsPlaylistDropTarget(false);
    if (!activePlaylist) return;

    try {
      const tracksToAdd = extractTracksFromDragEvent(e);
      if (tracksToAdd.length > 0) {
        log.info('Drop tracks into active playlist', { playlistId: activePlaylist.id, count: tracksToAdd.length });
        addTracksToPlaylist(activePlaylist.id, tracksToAdd);
        clearSelection();
      }
    } catch (err) {
      log.warn('Playlist view drop failed', err);
    }
  };
  const userName = user.displayName || user.username || 'PinnCV';
  const activeTracks = useMemo<Track[]>(() => {
    if (readOnly) return tracks;
    if (activePlaylist.id === 'downloaded_tracks') return downloadedTracks;
    if (Array.isArray(activePlaylist.customTracks) && activePlaylist.customTracks.length > 0) {
      return activePlaylist.customTracks;
    }
    if (Array.isArray(activePlaylist.tracks) && activePlaylist.tracks.length > 0) {
      // Legacy index playlists: their indices pointed into a track pool that no longer exists.
      return EMPTY_TRACKS;
    }
    return activePlaylist.customTracks || EMPTY_TRACKS;
  }, [activePlaylist, downloadedTracks, readOnly, tracks]);
  // Typing in the in-playlist search must never wait on re-filtering thousands of rows.
  const deferredSearchQuery = useDeferredValue(playlistSearchQuery);
  const isSearchFiltering = Boolean(deferredSearchQuery.trim());
  // Rendered order + each row's index in the stored playlist, so row actions
  // (remove, context menu) target the right track when sorted or filtered.
  const { tracks: processedPlaylistTracks, sourceIndices } = useMemo(
    () => sortAndFilterTracks(activeTracks, deferredSearchQuery, playlistSortField, playlistSortDirection, activePlaylist.createdAt),
    [activeTracks, deferredSearchQuery, playlistSortField, playlistSortDirection, activePlaylist.createdAt]
  );
  const totalSeconds = useMemo(() => totalDurationSeconds(activeTracks), [activeTracks]);
  const totalDurationLabel = useMemo(() => {
    if (totalSeconds === 0) return '';
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    return hrs > 0 ? `${hrs} hr ${mins} min` : `${mins} min`;
  }, [totalSeconds]);
  const playlistTotalMinutes = Math.max(1, Math.round(totalSeconds / 60));
  // Only the first four covers are ever shown (collage); don't map the whole list.
  const trackCovers = useMemo(() => {
    const covers: string[] = [];
    for (const tr of activeTracks) {
      if (tr.coverUrl) covers.push(tr.coverUrl);
      if (covers.length === 4) break;
    }
    return covers;
  }, [activeTracks]);
  const playlistDateLine = useMemo(() => {
    const d = activePlaylist?.createdAt ? new Date(activePlaylist.createdAt) : null;
    if (d && !isNaN(d.getTime())) {
      return d.toLocaleDateString(language === 'ar' ? 'ar-EG' : 'en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      });
    }
    return '';
  }, [activePlaylist?.createdAt, language]);
  const playlistGlowCover = activePlaylist?.coverUrl || (activeTracks[0]?.coverUrl || '');
  // Extract ONE dominant color from the playlist cover for the ambient glow
  // (solid single-hue glow — no multi-color gradient from the artwork)
  useEffect(() => {
    if (!playlistGlowCover) {
      setPlaylistGlowColor(null);
      return;
    }
    let isMounted = true;
    const cached = getCachedDominantColor(playlistGlowCover);
    if (cached) {
      setPlaylistGlowColor(cached);
      return;
    }
    extractDominantColor(playlistGlowCover).then((col) => {
      if (isMounted) setPlaylistGlowColor(col);
    });
    return () => {
      isMounted = false;
    };
  }, [playlistGlowCover]);
  const isPlaylistPlaying = useMemo(
    () => Boolean(isPlaying && currentTrack && activeTracks.some((tr) => tr.t === currentTrack.t && tr.a === currentTrack.a)),
    [isPlaying, currentTrack, activeTracks]
  );
  const playFromStart = () => {
    if (readOnly) {
      if (activeTracks.length) playTrack(activeTracks[0], activeTracks, 0);
    } else {
      playPlaylist(activePlaylist.id);
    }
  };
  const listId = `playlist_${activePlaylist.id}`;
  const isSortable = !readOnly && playlistSortField === 'custom' && !isSearchFiltering;
  const sortableItems = useMemo(
    () => (isSortable ? processedPlaylistTracks.map((tr, idx) => trackSortableId(activePlaylist.id, tr, idx)) : EMPTY_IDS),
    [isSortable, processedPlaylistTracks, activePlaylist.id]
  );
  const rowHandlers = useTrackListHandlers({
    playQueue: processedPlaylistTracks,
    playlistId: readOnly ? undefined : activePlaylist.id,
    toSourceIndex: (rowIndex) => sourceIndices[rowIndex] ?? rowIndex,
  });
  useEffect(() => {
    if (!showSortDropdown && !showPlaylistMoreMenu) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (showSortDropdown && sortDropdownRef.current && !sortDropdownRef.current.contains(e.target as Node)) {
        setShowSortDropdown(false);
      }
      if (showPlaylistMoreMenu && playlistMoreMenuRef.current && !playlistMoreMenuRef.current.contains(e.target as Node)) {
        setShowPlaylistMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [showSortDropdown, showPlaylistMoreMenu]);
  useEffect(() => {
    setPlaylistSearchQuery('');
    setShowPlaylistSearch(false);
    setShowSortDropdown(false);
    setShowPlaylistMoreMenu(false);
    clearSelection();
  }, [activePlaylist.id, clearSelection]);
  return (
    <>
            <section
              onDragEnter={readOnly ? undefined : handlePlaylistViewDragEnter}
              onDragOver={readOnly ? undefined : handlePlaylistViewDragOver}
              onDragLeave={readOnly ? undefined : handlePlaylistViewDragLeave}
              onDrop={readOnly ? undefined : handlePlaylistViewDrop}
              className={`relative min-h-full pb-16 select-none animate-fade-in ${isPlaylistDropTarget
                ? 'ring-2 ring-link/30 dark:ring-link/40 bg-black/[0.03] dark:bg-white/[0.04] rounded'
                : ''
                }`}
            >
              {/* ===================== Header ===================== */}
              {(() => {
                const showCollage = activePlaylist.id !== 'liked_songs' && activePlaylist.id !== 'downloaded_tracks' && (!activePlaylist.coverUrl || activePlaylist.coverUrl === '') && trackCovers.length >= 4;
                const primaryCoverUrl = activePlaylist.coverUrl || (showCollage ? trackCovers[0] : (trackCovers[0] || ''));
                const playlistTitle = language === 'ar' && activePlaylist.titleAr ? activePlaylist.titleAr : activePlaylist.title;
                const playlistDescription = language === 'ar' && activePlaylist.descAr ? activePlaylist.descAr : activePlaylist.desc;

                return (
                  <div className="relative">
                    <div className="relative flex flex-col sm:flex-row gap-8 sm:gap-9 pt-3 pb-6">
                      {/* Playlist Artwork with surrounding ambient glow: 270x270 */}
                      <div className="relative w-[270px] h-[270px] shrink-0 self-start select-none">
                        {/* Ambient Glow: single dominant color, same size/shape as before */}
                        {primaryCoverUrl && playlistGlowColor && (
                          <div
                            aria-hidden="true"
                            className="ambient-glow-container"
                          >
                            <div
                              className="ambient-glow-image"
                              style={{ background: playlistGlowColor.rgb }}
                            />
                          </div>
                        )}

                        {/* Sharp Artwork Card: Exact 270x270 */}
                        <div
                          className="relative z-10 w-[270px] h-[270px] rounded overflow-hidden shadow-artwork border border-line cursor-pointer bg-surface-hover"
                        >
                          {showCollage ? (
                            <div className="w-full h-full grid grid-cols-2 grid-rows-2">
                              <Art src={trackCovers[0]} alt="Cover 1" className="w-full h-full object-cover" />
                              <Art src={trackCovers[1]} alt="Cover 2" className="w-full h-full object-cover" />
                              <Art src={trackCovers[2]} alt="Cover 3" className="w-full h-full object-cover" />
                              <Art src={trackCovers[3]} alt="Cover 4" className="w-full h-full object-cover" />
                            </div>
                          ) : (
                            <PlaylistArtwork
                              id={activePlaylist.id}
                              title={activePlaylist.title}
                              coverUrl={activePlaylist.coverUrl}
                              fallbackColor={palette[Math.max(0, playlists.findIndex((p) => p.id === activePlaylist.id)) % palette.length]}
                              size="hero"
                              preferCover
                            />
                          )}
                        </div>
                      </div>

                      {/* Text stack: title → creator → metadata → description → buttons */}
                      <div className="min-w-0 flex-1 pt-9 text-center sm:text-start rtl:sm:text-end">
                        <h1
                          className="text-2xl-plus font-display-regular leading-tight tracking-tight truncate text-ink"
                          title={playlistTitle}
                        >
                          {playlistTitle}
                        </h1>

                        {/* Creator — this is always the signed-in user, so open their in-app profile
                            (it used to open the public web page /u/<name> in the browser). */}
                        {readOnly ? (activePlaylist.author && <p className="mt-3 text-2xl text-ink-muted">{activePlaylist.author}</p>) : <button
                          type="button"
                          onClick={() => {
                            log.debug('Open own profile from playlist header');
                            setCurrentView('profile');
                          }}
                          className="mt-3 block text-2xl font-display-regular hover:underline cursor-pointer mx-auto sm:mx-0 w-fit text-primary"
                          title={language === 'ar' ? 'ملفك الشخصي' : 'Your profile'}
                        >
                          {userName}
                        </button>}

                        {/* Metadata line: Playlist · {count} songs · {duration} · Privacy Badge */}
                        <div className="mt-2 text-xs-plus flex items-center justify-center sm:justify-start rtl:sm:justify-end gap-2 flex-wrap text-ink-faint">
                          <span>
                            {language === 'ar' ? 'قائمة تشغيل' : 'Playlist'} · {activeTracks.length} {language === 'ar' ? 'أغنية' : 'songs'}
                            {totalDurationLabel ? ` · ${totalDurationLabel}` : ''}
                          </span>
                          {!readOnly && activePlaylist.id !== 'liked_songs' && activePlaylist.id !== 'downloaded_tracks' && (
                            <span
                              className={`inline-flex items-center gap-1 text-2xs font-medium px-2 py-0.5 rounded-full border transition select-none ${activePlaylist.isPublic
                                  ? 'bg-link/10 text-link border-link/30'
                                  : 'bg-surface-hover text-ink-muted border-line'
                                }`}
                            >
                              <SFSymbol name={activePlaylist.isPublic ? 'globe' : 'lock.fill'} className="w-3 h-3" />
                              <span>{activePlaylist.isPublic ? (language === 'ar' ? 'عامة' : 'Public') : (language === 'ar' ? 'خاصة' : 'Private')}</span>
                            </span>
                          )}
                        </div>

                        {/* Description paragraph (3-line clamp) */}
                        {playlistDescription && (
                          <p
                            className={`mt-9 text-sm leading-[18px] line-clamp-3 max-w-xl text-ink-muted ${language === 'ar' ? 'font-text-ar' : 'font-text'}`}
                          >
                            {playlistDescription}
                          </p>
                        )}

                        {/* Action row: 32px rounded-rect buttons left, Search/Sort/+ Add/… right */}
                        <div className="mt-10 flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => {
                                if (isPlaylistPlaying) {
                                  togglePlayPause();
                                } else {
                                  playFromStart();
                                }
                              }}
                              className="inline-flex items-center justify-center gap-1.5 h-8 w-[87px] rounded bg-primary text-white text-xs-plus font-semibold hover:opacity-90 active:scale-98 transition cursor-pointer border-0"
                            >
                              <SFSymbol name={isPlaylistPlaying ? 'pause.fill' : 'play.fill'} className="w-3.5 h-3.5 fill-current" />
                              <span>{isPlaylistPlaying ? (language === 'ar' ? 'إيقاف' : 'Pause') : (language === 'ar' ? 'تشغيل' : 'Play')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const nextShuffled = !isShuffled;
                                toggleShuffle();
                                if (!isPlaylistPlaying && activeTracks.length > 0) {
                                  if (nextShuffled) {
                                    const randomIndex = Math.floor(Math.random() * activeTracks.length);
                                    playTrack(activeTracks[randomIndex], activeTracks, randomIndex);
                                  } else {
                                    playFromStart();
                                  }
                                }
                              }}
                              className={`inline-flex items-center justify-center gap-1.5 h-8 w-[112px] rounded text-xs-plus font-semibold active:scale-98 transition cursor-pointer border ${
                                isShuffled
                                  ? 'bg-primary text-white border-primary hover:opacity-90 shadow-sm'
                                  : 'bg-surface-hover text-ink border-line hover:border-ink-faint'
                              }`}
                            >
                              <SFSymbol name="shuffle" className="w-3.5 h-3.5" />
                              <span>{language === 'ar' ? 'عشوائي' : 'Shuffle'}</span>
                            </button>
                          </div>

                          {/* Right Controls: In-playlist Search & Custom Order Sort Selector */}
                          <div className="flex items-center gap-1">
                            {/* In-playlist Search Toggle & Input */}
                            {showPlaylistSearch ? (
                              <div className="relative flex items-center gap-1">
                                <SearchInput
                                  autoFocus
                                  inputSize="sm"
                                  value={playlistSearchQuery}
                                  onChange={(e) => setPlaylistSearchQuery(e.target.value)}
                                  onClear={() => {
                                    setPlaylistSearchQuery('');
                                    setShowPlaylistSearch(false);
                                  }}
                                  placeholder={language === 'ar' ? 'بحث في القائمة' : 'Search playlist'}
                                  showShortcut={false}
                                  wrapperClassName="w-44 sm:w-56 !rounded-xl"
                                />
                                <button
                                  onClick={() => {
                                    setPlaylistSearchQuery('');
                                    setShowPlaylistSearch(false);
                                  }}
                                  className="w-8 h-8 rounded-xl hover:bg-surface-hover text-ink-faint hover:text-ink flex items-center justify-center transition-colors cursor-pointer shrink-0"
                                  aria-label={language === 'ar' ? 'إغلاق البحث' : 'Close search'}
                                  title={language === 'ar' ? 'إغلاق البحث' : 'Close search'}
                                >
                                  <SFSymbol name="xmark" className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                onClick={() => setShowPlaylistSearch(true)}
                                className="h-8 w-8 rounded-xl flex items-center justify-center text-ink-faint hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                                aria-label={language === 'ar' ? 'بحث في القائمة' : 'Search in playlist'}
                                title={language === 'ar' ? 'بحث في القائمة' : 'Search in playlist'}
                              >
                                <SFSymbol name="magnifyingglass" className="w-3.5 h-3.5" />
                              </button>
                            )}

                            {/* Sorting Selector Dropdown ("Custom order ≡") */}
                            <div className="relative" ref={sortDropdownRef}>
                              <button
                                onClick={toggleSortDropdown}
                                className="flex items-center gap-1.5 px-3 h-8 rounded-xl hover:bg-surface-hover text-xs-plus text-ink-faint hover:text-ink transition-colors cursor-pointer font-medium"
                              >
                                <span>
                                  {playlistSortField === 'custom'
                                    ? (language === 'ar' ? 'ترتيب مخصص' : 'Custom order')
                                    : playlistSortField === 'title'
                                      ? (language === 'ar' ? 'العنوان' : 'Title')
                                      : playlistSortField === 'artist'
                                        ? (language === 'ar' ? 'الفنان' : 'Artist')
                                        : playlistSortField === 'album'
                                          ? (language === 'ar' ? 'الألبوم' : 'Album')
                                          : playlistSortField === 'date'
                                            ? (language === 'ar' ? 'تاريخ الإضافة' : 'Date added')
                                            : (language === 'ar' ? 'المدة' : 'Duration')}
                                </span>
                                <SFSymbol name="line.3.horizontal.decrease" className="w-3.5 h-3.5" />
                              </button>

                              <AnimatePresence>
                                {showSortDropdown && (
                                  <PopoverMenu
                                    label={language === 'ar' ? 'ترتيب حسب' : 'Sort by'}
                                    align={language === 'ar' ? 'left' : 'right'}
                                    width="sm"
                                    className="z-50"
                                  >
                                    <div className="px-2.5 py-1.5 text-2xs font-semibold text-ink-faint border-b border-line mb-1">
                                      {language === 'ar' ? 'ترتيب حسب' : 'Sort by'}
                                    </div>
                                    {([
                                      { field: 'custom', label: language === 'ar' ? 'ترتيب مخصص' : 'Custom order' },
                                      { field: 'title', label: language === 'ar' ? 'العنوان' : 'Title' },
                                      { field: 'artist', label: language === 'ar' ? 'الفنان' : 'Artist' },
                                      { field: 'album', label: language === 'ar' ? 'الألبوم' : 'Album' },
                                      { field: 'date', label: language === 'ar' ? 'تاريخ الإضافة' : 'Date added' },
                                      { field: 'duration', label: language === 'ar' ? 'المدة' : 'Duration' },
                                    ] as const).map((opt) => (
                                      <PopoverMenuItem
                                        key={opt.field}
                                        onClick={() => {
                                          if (playlistSortField === opt.field) {
                                            setPlaylistSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
                                          } else {
                                            setPlaylistSortField(opt.field);
                                            setPlaylistSortDirection('asc');
                                          }
                                          closeSortDropdown();
                                        }}
                                        selected={playlistSortField === opt.field}
                                        trailing={playlistSortField === opt.field ? (
                                          <span className="text-2xs text-link font-semibold">
                                            {playlistSortDirection === 'asc' ? '↑' : '↓'}
                                          </span>
                                        ) : undefined}
                                      >
                                        {opt.label}
                                      </PopoverMenuItem>
                                    ))}
                                  </PopoverMenu>
                                )}
                              </AnimatePresence>
                            </div>

                            {/* + Add (quick-add all tracks to another playlist) */}
                            <button
                              type="button"
                              onClick={() => openAddToPlaylistPalette(activeTracks)}
                              className="inline-flex items-center gap-1 h-8 px-3 rounded-xl text-xs-plus font-semibold hover:bg-white/5 transition-colors cursor-pointer border-0 text-primary"
                              title={language === 'ar' ? 'إضافة إلى قائمة تشغيل' : 'Add to playlist'}
                            >
                              <SFSymbol name="plus" className="w-3.5 h-3.5" />
                              <span>{language === 'ar' ? 'إضافة' : 'Add'}</span>
                            </button>

                            {/* Overflow / More Options Menu (`•••`) */}
                            <div className="relative" ref={playlistMoreMenuRef}>
                              <button
                                onClick={() => setShowPlaylistMoreMenu((prev) => !prev)}
                                className="h-8 w-8 rounded-xl flex items-center justify-center text-ink-faint hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                                aria-label={language === 'ar' ? 'خيارات إضافية' : 'More Options'}
                                aria-expanded={showPlaylistMoreMenu}
                                title={language === 'ar' ? 'خيارات إضافية' : 'More Options'}
                              >
                                <SFSymbol name="ellipsis" className="w-4 h-4" />
                              </button>

                              <AnimatePresence>
                                {showPlaylistMoreMenu && (
                                  <PopoverMenu label={language === 'ar' ? 'خيارات إضافية' : 'More options'} origin={language === 'ar' ? 'left' : 'right'} className="z-30">
                                    {!readOnly && activePlaylist.id !== 'liked_songs' && activePlaylist.id !== 'downloaded_tracks' && (
                                      <>
                                        <PopoverMenuItem
                                          onClick={() => {
                                            logEditPlaylist(activePlaylist);
                                            setShowPlaylistMoreMenu(false);
                                          }}
                                          leading={<SFSymbol name="pencil" className="w-4 h-4 text-ink-faint" />}
                                        >
                                          {language === 'ar' ? 'تعديل قائمة التشغيل' : 'Edit Playlist'}
                                        </PopoverMenuItem>
                                        <PopoverMenuItem
                                          onClick={async () => {
                                            setShowPlaylistMoreMenu(false);
                                            await togglePlaylistPrivacy(activePlaylist.id);
                                          }}
                                          leading={<SFSymbol name={activePlaylist.isPublic ? 'lock.fill' : 'globe'} className="w-4 h-4 text-ink-faint" />}
                                        >
                                          {activePlaylist.isPublic
                                            ? (language === 'ar' ? 'جعل القائمة خاصة' : 'Make Private')
                                            : (language === 'ar' ? 'جعل القائمة عامة' : 'Make Public')}
                                        </PopoverMenuItem>
                                        <PopoverMenuItem
                                          onClick={async () => {
                                            setShowPlaylistMoreMenu(false);
                                            await copyPlaylistLink(activePlaylist.id);
                                          }}
                                          leading={<SFSymbol name="link" className="w-4 h-4 text-link" />}
                                        >
                                          {language === 'ar' ? 'نسخ رابط القائمة' : 'Copy Playlist Link'}
                                        </PopoverMenuItem>
                                        {playlists.length > 1 && (
                                          <PopoverMenuItem
                                            onClick={() => {
                                              logDeletePlaylist(activePlaylist.id);
                                              setShowPlaylistMoreMenu(false);
                                            }}
                                            destructive
                                            leading={<SFSymbol name="trash" className="w-4 h-4 text-danger" />}
                                          >
                                            {language === 'ar' ? 'حذف قائمة التشغيل' : 'Delete Playlist'}
                                          </PopoverMenuItem>
                                        )}
                                      </>
                                    )}
                                  <PopoverMenuItem
                                    onClick={() => {
                                      selectAll(`playlist_${activePlaylist?.id || ''}`, activeTracks);
                                      setShowPlaylistMoreMenu(false);
                                    }}
                                    leading={<SFSymbol name="checkmark.circle.fill" className="w-4 h-4 text-link" />}
                                  >
                                    {language === 'ar' ? 'تحديد الكل' : 'Select All Tracks'}
                                  </PopoverMenuItem>
                                  <PopoverMenuItem
                                    onClick={() => {
                                      downloadSelectedTracks(activeTracks);
                                      setShowPlaylistMoreMenu(false);
                                    }}
                                    leading={<SFSymbol name="arrow.down.circle" className="w-4 h-4 text-ink-faint" />}
                                  >
                                    {language === 'ar' ? 'تحميل جميع المقاطع' : 'Download All Tracks'}
                                  </PopoverMenuItem>
                                  {!readOnly && <PopoverMenuItem
                                    onClick={async () => {
                                      setShowPlaylistMoreMenu(false);
                                      if (activePlaylist) {
                                        await createPlaylistInvite(activePlaylist.id, 'editor');
                                      }
                                    }}
                                    leading={<SFSymbol name="person.2.fill" className="w-4 h-4 text-ink-faint" />}
                                  >
                                    {language === 'ar' ? 'دعوة متعاونين' : 'Invite Collaborators'}
                                  </PopoverMenuItem>}
                                  </PopoverMenu>
                              )}
                            </AnimatePresence>
                          </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* ===================== Modern Track Table Header ===================== */}
              <div className="flex items-center px-3 py-2 text-xs font-semibold select-none border-b border-tint mb-1 text-ink-faint">
                {/* Song Column */}
                <div
                  onClick={() => handleSortClick('title')}
                  className="flex items-center gap-2 min-w-0 flex-[2_2_0%] pe-4 cursor-pointer hover:text-ink transition-colors"
                >
                  <span>{language === 'ar' ? 'الأغنية' : 'Song'}</span>
                  {playlistSortField === 'title' && (
                    <span className="text-3xs text-primary font-semibold">
                      {playlistSortDirection === 'asc' ? '▲' : '▼'}
                    </span>
                  )}
                </div>

                {/* Artist Column */}
                <div
                  onClick={() => handleSortClick('artist')}
                  className="flex-[1.2_1.2_0%] min-w-0 pe-4 hidden sm:flex items-center gap-2 cursor-pointer hover:text-ink transition-colors"
                >
                  <span>{language === 'ar' ? 'الفنان' : 'Artist'}</span>
                  {playlistSortField === 'artist' && (
                    <span className="text-3xs text-primary font-semibold">
                      {playlistSortDirection === 'asc' ? '▲' : '▼'}
                    </span>
                  )}
                </div>

                {/* Album Column */}
                <div
                  onClick={() => handleSortClick('album')}
                  className="flex-[1.2_1.2_0%] min-w-0 pe-4 hidden md:flex items-center gap-2 cursor-pointer hover:text-ink transition-colors"
                >
                  <span>{language === 'ar' ? 'الألبوم' : 'Album'}</span>
                  {playlistSortField === 'album' && (
                    <span className="text-3xs text-primary font-semibold">
                      {playlistSortDirection === 'asc' ? '▲' : '▼'}
                    </span>
                  )}
                </div>

                {showSpotifyCredits && (
                  <div className="w-20 sm:w-28 md:w-36 shrink-0 pe-3">
                    {language === 'ar' ? 'أضافها' : 'Added by'}
                  </div>
                )}

                {/* Time Column */}
                <div
                  onClick={() => handleSortClick('duration')}
                  className="w-24 shrink-0 flex items-center justify-end gap-1 cursor-pointer hover:text-ink transition-colors text-end pe-2"
                >
                  <span>{language === 'ar' ? 'المدة' : 'Time'}</span>
                  {playlistSortField === 'duration' && (
                    <span className="text-3xs text-primary font-semibold">
                      {playlistSortDirection === 'asc' ? '▲' : '▼'}
                    </span>
                  )}
                </div>
              </div>

              {/* Track List Rows */}
              <div>
                {processedPlaylistTracks.length === 0 ? (
                  <div
                    className={`p-12 text-center text-sm text-ink-faint ${language === 'ar' ? 'font-text-ar' : 'font-text'}`}
                  >
                    {isSearchFiltering
                      ? (language === 'ar' ? 'لا توجد نتائج' : 'No matches')
                      : (language === 'ar' ? 'لا توجد أغانٍ بعد' : 'No songs yet')}
                  </div>
                ) : (
                  <SortableContext items={sortableItems} strategy={verticalListSortingStrategy}>
                    <VirtualList
                      items={processedPlaylistTracks}
                      rowHeight={TRACK_ROW_HEIGHT}
                      gap={2}
                      getKey={(tr, idx) => `pl_${activePlaylist.id}_tr_${tr.id || `${tr.t}_${tr.a}`}_${idx}`}
                      renderItem={(tr, idx) => (
                        <TrackRow
                          track={tr}
                          index={idx}
                          listId={listId}
                          trackList={processedPlaylistTracks}
                          isPlaying={isPlayingTrack(tr, idx)}
                          isCurrentTrack={Boolean(currentTrack && currentTrack.t === tr.t && currentTrack.a === tr.a)}
                          isLiked={isTrackLiked(likedTrackIds, tr)}
                          isSortable={isSortable}
                          playlistId={readOnly ? undefined : activePlaylist.id}
                          onInspectContributor={showSpotifyCredits ? setSpotifyContributor : undefined}
                          {...rowHandlers}
                        />
                      )}
                    />
                  </SortableContext>
                )}
              </div>

              {/* ===================== Footer ===================== */}
              <div className="release-meta pt-8">
                {playlistDateLine && <p className="date">{playlistDateLine}</p>}
                <p>
                  {activeTracks.length} {language === 'ar' ? 'أغنية' : 'songs'}, {playlistTotalMinutes} {language === 'ar' ? 'دقيقة' : 'minutes'}
                </p>
                {!readOnly && <p>
                  {activePlaylist.id === 'liked_songs' || activePlaylist.id === 'downloaded_tracks'
                    ? 'Sadda Library'
                    : `${userName}'s playlist`}
                </p>}
              </div>
            </section>
      {spotifyContributor && (
        <FrameModal
          isOpen
          onClose={() => setSpotifyContributor(undefined)}
          title={language === 'ar' ? 'ملف Spotify' : 'Spotify profile'}
          glass
        >
          <SpotifyProfilePanel
            key={spotifyContributor.id}
            userId={spotifyContributor.id}
            contributor={spotifyContributor}
            onOpenPlaylist={() => setSpotifyContributor(undefined)}
          />
        </FrameModal>
      )}
    </>
  );
};
