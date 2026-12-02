import React, { useState, useRef, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { usePlayerStatic } from '../context/PlayerContext';
import { useLivePosition, usePlaybackDuration } from '../context/playback/positionClock';
import { canSkipNext } from '../context/queue/queueModel';
import { useJam } from '../context/JamContext';
import { palette, type I18nDict } from '../data';
import { createLogger } from '../utils/logger';
import { popoverUp } from '../lib/animation-config';
import { isTrackFromRealAlbum, isSoundCloudTrack, isSoundCloudUnresolvedCreator } from '../utils/trackSource';
import { isTrackLiked } from '../utils/identity';
import { PlayButton } from './PlayButton';
import { SFSymbol } from './icons/SFSymbol';
import { Art } from './common/Art';
import { Tooltip, TooltipTrigger, TooltipContent } from '@pikoloo/darwin-ui';
import { AccessibleSlider } from './common/AccessibleSlider';
import { DraggableTrackSource } from './dnd/DraggableTrackSource';
import { splitArtistNames } from '../utils/artistFilter';
import type { PlaybackError } from '../context/PlaybackContext';
import { albumTargetFromTrack, artistIdForName } from '../utils/trackArtists';

const log = createLogger('PlayerBar');

const fmtTime = (s: number): string => {
  const sec = Math.floor(s);
  const m = Math.floor(sec / 60);
  const rSec = sec % 60;
  return `${m}:${String(rSec).padStart(2, '0')}`;
};

/**
 * Elapsed label + seek slider. Reads the timestamped position clock at
 * 10 Hz while playing, so only this subtree re-renders on the clock — the
 * rest of PlayerBar renders on real state changes only.
 */
const PlayerSeekBar = React.memo(function PlayerSeekBar({
  onSeek,
  durationLabel,
}: {
  onSeek: (seconds: number) => void;
  durationLabel: string;
}) {
  const position = useLivePosition(10);
  const duration = usePlaybackDuration();
  const max = duration || 100;
  return (
    <>
      <span className="text-xs font-numeral w-9 text-end text-ink-muted">
        {fmtTime(position)}
      </span>
      <div className="relative flex-1 flex items-center playerbar-slider-hitarea">
        <AccessibleSlider
          label="Seek"
          min={0}
          max={max}
          step={1}
          size="sm"
          value={Math.min(position, max)}
          onChange={(value) => {
            log.debug('Seek', { seconds: value });
            onSeek(value);
          }}
          className="w-full"
        />
      </div>
      <span className="text-xs font-numeral w-9 text-ink-muted">
        {durationLabel}
      </span>
    </>
  );
});

/** One line for the player bar: what failed and, when known, why. */
function playbackErrorText(error: PlaybackError, t: I18nDict): string {
  if (error.kind === 'stopped-after-failures') return t.playerErrorStopped;
  if (error.kind === 'playback-failed') return t.playerErrorPlaybackFailed;
  const why =
    error.reason === 'timeout' ? t.playerReasonTimeout
    : error.reason === 'offline' ? t.playerReasonOffline
    : error.reason === 'error' ? t.playerReasonError
    : error.reason === 'no-match' ? t.playerReasonNoMatch
    : '';
  return why ? `${t.playerErrorNoSource}. ${why}` : t.playerErrorNoSource;
}

export const PlayerBar: React.FC = () => {
  const {
    currentTrack,
    isPlaying,
    loadPhase,
    playbackError,
    retryPlayback,
    dismissPlaybackError,
    t,
    audioRef,
    togglePlayPause,
    nextTrack,
    prevTrack,
    queue,
    queueIndex,
    playTrack,
    seekTrack,
    volume,
    setVolume,
    repeatMode,
    toggleRepeatMode,
    isShuffled,
    toggleShuffle,
    toggleQueuePanel,
    isQueueOpen,
    sleepTimer,
    sleepTimerRemaining,
    isSleepTriggered,
    setSleepTimer,
    language,
    inspectArtist,
    openArtistPage,
    inspectAlbum,
    openAlbumPage,
    openTrackPage,
    openArtworkModal,
    openSoundCloudUserProfile,
    openContextMenu,
    privateSession,
    togglePrivateSession,
    setFullscreenView,
    toggleLike,
    likedTrackIds,
    showToast,
  } = usePlayerStatic();

  const { isJamActive, openJamModal, toggleJamPanel, participants, joinCode } = useJam();

  const isCurrentLiked = isTrackLiked(likedTrackIds, currentTrack);

  const handleToggleCurrentLike = () => {
    if (!currentTrack) return;
    toggleLike(currentTrack);
    showToast(
      isCurrentLiked ? `Removed "${currentTrack.t}" from Liked` : `Saved "${currentTrack.t}" to Liked Songs`,
      isCurrentLiked ? 'info' : 'success'
    );
  };

  const handleJamEntry = () => {
    if (isJamActive) {
      // One-click entry to the live session (was 3 clicks deep via queue tab).
      toggleJamPanel();
    } else {
      openJamModal();
    }
  };



  const [showSleepMenu, setShowSleepMenu] = useState(false);
  const [prevVolume, setPrevVolume] = useState<number>(70);
  const sleepMenuRef = useRef<HTMLDivElement>(null);

  // Volume wheel control: React's onWheel is passive by default, so
  // preventDefault() inside it cannot stop page scroll — attach a native
  // listener with { passive:false } on the volume cluster instead.
  const volumeWheelRef = useRef<HTMLDivElement>(null);
  const liveVolumeRef = useRef(volume);
  liveVolumeRef.current = volume;
  React.useEffect(() => {
    const el = volumeWheelRef.current;
    if (!el) return;
    const onVolumeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 5 : -5;
      const newVol = Math.max(0, Math.min(100, liveVolumeRef.current + delta));
      setVolume(newVol);
      if (newVol > 0) setPrevVolume(newVol);
    };
    el.addEventListener('wheel', onVolumeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onVolumeWheel);
  }, [setVolume, setPrevVolume]);

  // "Next in queue" hover preview state — purely presentational, no playback side effects.
  const [isNextPreviewVisible, setIsNextPreviewVisible] = useState(false);
  const nextPreviewHideTimeout = useRef<number | null>(null);

  const showNextPreview = () => {
    if (nextPreviewHideTimeout.current !== null) {
      window.clearTimeout(nextPreviewHideTimeout.current);
      nextPreviewHideTimeout.current = null;
    }
    setIsNextPreviewVisible(true);
  };

  const hideNextPreviewDelayed = () => {
    if (nextPreviewHideTimeout.current !== null) {
      window.clearTimeout(nextPreviewHideTimeout.current);
    }
    nextPreviewHideTimeout.current = window.setTimeout(() => {
      setIsNextPreviewVisible(false);
      nextPreviewHideTimeout.current = null;
    }, 120);
  };

  useEffect(() => {
    return () => {
      if (nextPreviewHideTimeout.current !== null) {
        window.clearTimeout(nextPreviewHideTimeout.current);
      }
    };
  }, []);

  // The actual upcoming track from the live playback queue. Updates with queue/queueIndex/repeatMode.
  const nextQueued = useMemo(() => {
    if (!queue || queue.length === 0) return null as null | { track: (typeof queue)[number]; index: number };
    const directIdx = queueIndex + 1;
    if (directIdx < queue.length) return { track: queue[directIdx], index: directIdx };
    if (repeatMode === 'all' && queue.length > 1) return { track: queue[0], index: 0 };
    return null;
  }, [queue, queueIndex, repeatMode]);
  // Spotify-style restriction: grey out Next when there's nothing to skip to.
  const canNext = canSkipNext(queue, queueIndex, repeatMode, isShuffled);

  const nextQueuedCoverBg = nextQueued
    ? palette[Math.abs(nextQueued.track.t.split('').reduce((acc, c) => acc + c.charCodeAt(0), 0)) % palette.length]
    : '#1c1c1e';

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (sleepMenuRef.current && !sleepMenuRef.current.contains(e.target as Node)) {
        setShowSleepMenu(false);
      }
    };
    if (showSleepMenu) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showSleepMenu]);

  const getHighResCoverUrl = (url?: string) => {
    if (!url) return '';
    return url
      .replace(/=w\d+-h\d+-/, '=w800-h800-')
      .replace(/=s\d+-/, '=s800-')
      .replace(/100x100bb/, '800x800bb')
      .replace(/300x300bb/, '800x800bb');
  };

  const fmtSleepTimer = (sec: number): string => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };


  const isSoundCloud = Boolean(
    currentTrack && isSoundCloudTrack(currentTrack)
  );

  const hasAlbum = Boolean(
    currentTrack && !isSoundCloud && isTrackFromRealAlbum(currentTrack)
  );

  const handleTrackInfoClick = () => {
    if (!currentTrack) return;
    if (hasAlbum && currentTrack.album) {
      log.debug('Navigate to album from PlayerBar track click', {
        artist: currentTrack.a,
        album: currentTrack.album,
      });
      openAlbumPage(albumTargetFromTrack(currentTrack));
    } else {
      // For SoundCloud or standalone tracks, open the Track Single Page
      openTrackPage(currentTrack);
    }
  };

  const handleArtworkClick = () => {
    if (!currentTrack) return;
    if (hasAlbum && currentTrack.album) {
      log.debug('Navigate to album from PlayerBar artwork click', {
        artist: currentTrack.a,
        album: currentTrack.album,
      });
      openAlbumPage(albumTargetFromTrack(currentTrack));
    } else {
      openArtworkModal({
        title: currentTrack.t,
        coverUrl: currentTrack.coverUrl,
        fallbackLetter: currentTrack.t.slice(0, 1).toUpperCase(),
        bgColor: trackCoverBg
      });
    }
  };

  const trackCoverBg = currentTrack
    ? palette[
    Math.abs(
      currentTrack.t
        .split('')
        .reduce((acc, c) => acc + c.charCodeAt(0), 0)
    ) % palette.length
    ]
    : '#1c1c1e';

  // Below md (768px) the three groups don't fit in one row: the fixed-width
  // controls group (Fullscreen, Queue, Jam, Volume) ran off the right edge
  // of the clipped shell, out of reach. There the footer wraps and that
  // group takes a second row; md and up is unchanged.
  return (
    <footer
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (currentTrack) {
          openContextMenu(e, 'track', currentTrack);
        }
      }}
      className="min-h-[76px] py-2 flex-wrap gap-y-2 md:h-20 md:py-0 md:flex-nowrap px-3 sm:px-5 flex items-center justify-between border-t select-none shrink-0 relative z-30 transition-colors duration-300 border-line bg-surface"
    >
      {/* 1. Now Playing Info */}
      <div className="playerbar-nowplaying flex items-center gap-3 w-64 sm:w-72 lg:w-80 min-w-0 max-w-[32%] shrink-0">
        <DraggableTrackSource
          track={currentTrack}
          listId="playerbar_artwork"
          onClick={handleArtworkClick}
          className={`relative group shrink-0 ${currentTrack ? 'cursor-pointer' : ''}`}
          style={{ touchAction: 'none' }}
        >
          <div>
            <div className="w-12 h-12 rounded-control overflow-hidden shadow-sm transition-transform duration-200 bg-surface">
              <Art
                src={currentTrack?.coverUrl}
                alt={currentTrack?.t || ''}
                title={currentTrack?.t}
                artist={currentTrack?.a}
                album={currentTrack?.album}
                fallbackLetter={currentTrack ? currentTrack.t.slice(0, 1).toUpperCase() : undefined}
                fallbackColor={trackCoverBg}
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </DraggableTrackSource>
        <div className="min-w-0 flex-1 overflow-hidden flex flex-col justify-center">
          <div className="flex items-center gap-1.5 min-w-0 w-full">
            <DraggableTrackSource
              track={currentTrack}
              listId="playerbar_title"
              onClick={handleTrackInfoClick}
              className="min-w-0 flex-1 w-full overflow-hidden"
            >
              <span
                className={`block w-full min-w-0 truncate text-sm font-medium text-ink ${language === 'ar' ? 'font-text-ar' : 'font-text'} ${currentTrack ? 'cursor-pointer hover:underline' : ''}`}
              >
                {currentTrack ? currentTrack.t : language === 'ar' ? 'لا يوجد تشغيل' : 'Nothing playing'}
              </span>
            </DraggableTrackSource>
          </div>
          <div className="min-w-0 w-full overflow-hidden">
            <span className="block w-full min-w-0 truncate text-xs transition-colors cursor-default text-ink-muted">
                  {(() => {
                    if (!currentTrack || !currentTrack.a || currentTrack.a === '—') {
                      return <span>—</span>;
                    }
                    const artistList = currentTrack.artists && currentTrack.artists.length > 0
                      ? currentTrack.artists
                      : splitArtistNames(currentTrack.a);

                    if (artistList.length <= 1) {
                      return (
                        <span
                          onClick={() => inspectArtist(currentTrack)}
                          className="cursor-pointer hover:underline hover:text-ink"
                        >
                          {currentTrack.a}
                        </span>
                      );
                    }

                    return (
                      <span>
                        {artistList.map((art, idx) => (
                          <React.Fragment key={idx}>
                            <span
                              onClick={() => openArtistPage({ name: art, id: artistIdForName(currentTrack, art) })}
                              className="cursor-pointer hover:underline hover:text-ink"
                            >
                              {art}
                            </span>
                            {idx < artistList.length - 1 && (
                              <span className="text-ink-faint">, </span>
                            )}
                          </React.Fragment>
                        ))}
                      </span>
                    );
                  })()}
                  {!isSoundCloud && hasAlbum && currentTrack?.album && (
                    <>
                      {' · '}
                      <span
                        onClick={() => {
                          if (currentTrack?.album && currentTrack?.a) {
                            log.debug('Inspect album from PlayerBar', { artist: currentTrack.a, album: currentTrack.album });
                            openAlbumPage(albumTargetFromTrack(currentTrack));
                          }
                        }}
                        className="cursor-pointer hover:underline hover:text-ink"
                      >
                        {currentTrack.album}
                      </span>
                    </>
                  )}
            </span>
          </div>
        </div>
        {currentTrack && (
          <div className="flex items-center gap-1 shrink-0">
            {/* Like heart — mirrors TrackRow; Ctrl+L / right-click were the only paths */}
            <button
              onClick={handleToggleCurrentLike}
              aria-label={isCurrentLiked ? 'Remove from Liked' : 'Save to Liked Songs'}
              aria-pressed={isCurrentLiked}
              title={isCurrentLiked ? (language === 'ar' ? 'إزالة من المفضلة' : 'Remove from Liked') : (language === 'ar' ? 'إضافة إلى المفضلة' : 'Save to Liked Songs')}
              className={`p-1.5 rounded-control transition-colors cursor-pointer ${isCurrentLiked ? 'text-primary' : 'text-ink-faint hover:text-primary'}`}
            >
              <SFSymbol name={isCurrentLiked ? 'heart.fill' : 'heart'} className="w-4 h-4" />
            </button>
            {privateSession && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    onClick={togglePrivateSession}
                    className="flex items-center gap-1 px-2 py-0.5 rounded-control text-3xs font-semibold cursor-pointer transition-colors border border-tint bg-surface-hover text-ink-muted hover:text-ink"
                  >
                    <SFSymbol name="eye.slash" className="w-3 h-3" />
                    <span>{language === 'ar' ? 'جلسة خاصة' : 'Private'}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>
                  {language === 'ar'
                    ? 'جلسة الاستماع الخاصة مفعلة: لن يتم تسجيل نشاطك أو مشاركته مع Discord أو Last.fm.'
                    : 'Private Session active: listening activity is not broadcast or scrobbled.'}
                </TooltipContent>
              </Tooltip>
            )}
          </div>
        )}
      </div>

      {/* 2. Transport Controls & Progress Slider */}
      <div className="flex-1 flex flex-col items-center gap-1 max-w-xl mx-auto">
        <div className="flex items-center gap-4">
          {/* Shuffle Button */}
          <button
            aria-label={language === 'ar' ? 'خلط' : 'Shuffle'}
            aria-pressed={isShuffled}
            onClick={() => {
              log.debug('Toggle shuffle', { isShuffled: !isShuffled });
              toggleShuffle();
            }}
            className={`p-1.5 rounded-control transition-colors cursor-pointer ${isShuffled ? 'text-primary bg-surface-hover' : 'text-ink-faint hover:text-ink'
              }`}
          >
            <SFSymbol name="shuffle" className="w-4 h-4" />
          </button>

          {/* Previous Track */}
          <button aria-label={language === 'ar' ? 'المقطع السابق' : 'Previous track'} onClick={() => {
            log.debug('Previous');
            prevTrack();
          }} className="ak-frame ak-frame-control/1.5 text-ink-muted hover:text-ink cursor-pointer">
            <SFSymbol name="backward.fill" className="w-4 h-4 fill-current" />
          </button>

          {/* Play / Pause Toggle. The spinner only covers finding a source.
              While the stream buffers, the button stays usable (so a slow
              stream can be paused) and a static ring marks the wait. */}
          {loadPhase === 'resolving' ? (
            <div
              role="status"
              aria-label={t.playerResolving}
              title={t.playerResolving}
              className="w-9 h-9 flex items-center justify-center text-ink"
            >
              <span className="loading loading-spinner loading-xs"></span>
            </div>
          ) : (
            <div
              className="relative w-9 h-9 flex items-center justify-center"
              aria-busy={loadPhase === 'buffering'}
              title={loadPhase === 'buffering' ? t.playerBuffering : undefined}
            >
              <PlayButton
                isPlaying={isPlaying}
                onClick={() => {
                  log.debug('Play/pause', { isPlaying: !isPlaying });
                  togglePlayPause();
                }}
                size="md"
                variant="ghost"
                className="!w-9 !h-9 text-ink"
              />
              {loadPhase === 'buffering' && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 rounded-full border-2 border-ink-faint"
                />
              )}
            </div>
          )}

          {/* Next Track + live "Next in queue" preview */}
          <div
            className="relative flex items-center justify-center"
            onMouseEnter={showNextPreview}
            onMouseLeave={hideNextPreviewDelayed}
            onFocus={showNextPreview}
            onBlur={hideNextPreviewDelayed}
          >
            <button onClick={() => {
              log.debug('Next');
              nextTrack();
            }} disabled={!canNext} className="ak-frame ak-frame-control/1.5 text-ink-muted hover:text-ink cursor-pointer disabled:opacity-40 disabled:cursor-default disabled:hover:text-ink-muted" aria-describedby={isNextPreviewVisible && nextQueued ? 'next-in-queue-preview' : undefined} aria-label={language === 'ar' ? 'المقطع التالي' : 'Next track'}>
              <SFSymbol name="forward.fill" className="w-4 h-4 fill-current" />
            </button>

            <AnimatePresence>
              {isNextPreviewVisible && nextQueued && (
                <motion.div
                  initial={popoverUp.initial}
                  animate={popoverUp.animate}
                  exit={popoverUp.exit}
                  transition={popoverUp.transition}
                  className="absolute bottom-full left-1/2 -translate-x-1/2 pb-2 z-50"
                >
                  <div
                    id="next-in-queue-preview"
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      log.debug('Next preview select', { title: nextQueued.track.t, index: nextQueued.index });
                      playTrack(nextQueued.track, queue, nextQueued.index);
                      setIsNextPreviewVisible(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        playTrack(nextQueued.track, queue, nextQueued.index);
                        setIsNextPreviewVisible(false);
                      }
                    }}
                    className="w-64 overflow-hidden rounded-control border cursor-pointer transition-colors hover:bg-surface-hover"
                    style={{
                      background: 'var(--bg-base)',
                      borderColor: 'var(--line, rgba(255,255,255,0.08))',
                      boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
                    }}
                  >
                    <div className="px-3 pt-2 pb-1">
                      <span
                        className="text-3xs font-semibold text-ink-faint"
                      >
                        {language === 'ar' ? 'التالي في قائمة الانتظار' : 'Next in queue'}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 px-3 pb-2.5 pt-1">
                      <div className="w-10 h-10 rounded-control overflow-hidden shrink-0 bg-surface">
                        <Art
                          src={nextQueued.track.coverUrl}
                          alt={nextQueued.track.t}
                          title={nextQueued.track.t}
                          artist={nextQueued.track.a}
                          album={nextQueued.track.album}
                          fallbackLetter={nextQueued.track.t.slice(0, 1).toUpperCase()}
                          fallbackColor={nextQueuedCoverBg}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p
                          className={`truncate text-sm font-medium leading-tight text-ink ${language === 'ar' ? 'font-text-ar' : 'font-text'}`}
                        >
                          {nextQueued.track.t}
                        </p>
                        <p className="truncate text-xs leading-tight mt-0.5 text-ink-faint">
                          {nextQueued.track.a}
                        </p>
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Repeat Button */}
          <button
            aria-label={language === 'ar' ? 'تكرار' : 'Repeat'}
            aria-pressed={repeatMode !== 'off'}
            onClick={() => {
              log.debug('Toggle repeat', { repeatMode });
              toggleRepeatMode();
            }}
            className={`p-1.5 rounded-control transition-colors cursor-pointer ${repeatMode !== 'off' ? 'text-primary bg-surface-hover' : 'text-ink-faint hover:text-ink'
              }`}
          >
            <SFSymbol name={repeatMode === 'one' ? 'repeat.1' : 'repeat'} className="w-4 h-4" />
          </button>
        </div>

        {/* Playback error row: stays until retry, dismiss, or the next
            track (errors used to be short toasts only). Replaces the
            progress bar, which has nothing to show while nothing plays. */}
        {playbackError ? (
          <div role="alert" className="flex items-center justify-center gap-2 w-full min-w-0 text-xs text-ink-muted playerbar-progress">
            <SFSymbol name="exclamationmark.triangle.fill" className="w-3.5 h-3.5 shrink-0 text-ink-muted" />
            <span className="truncate min-w-0" title={playbackErrorText(playbackError, t)}>
              {playbackErrorText(playbackError, t)}
            </span>
            <button
              onClick={() => {
                log.debug('Retry playback', { kind: playbackError.kind });
                retryPlayback();
              }}
              className="shrink-0 px-2 py-0.5 rounded-control font-semibold text-ink hover:bg-surface-hover cursor-pointer"
            >
              {t.playerRetry}
            </button>
            <button
              aria-label={t.playerDismiss}
              onClick={dismissPlaybackError}
              className="shrink-0 ak-frame ak-frame-control/1 text-ink-faint hover:text-ink cursor-pointer"
            >
              <SFSymbol name="xmark" className="w-3 h-3" />
            </button>
          </div>
        ) : (
        <div className="group flex items-center gap-2.5 w-full playerbar-progress">
          <PlayerSeekBar onSeek={seekTrack} durationLabel={currentTrack?.d || '--:--'} />
        </div>
        )}
      </div>

      {/* 3. Sleep Timer, Volume & Queue Toggle */}
      <div className="flex items-center gap-3 w-full md:w-80 justify-end shrink-0">

        {/* Sleep Timer Selector Dropdown */}
        <div className="relative" ref={sleepMenuRef}>
          <button
            aria-label={language === 'ar' ? 'مؤقت النوم' : 'Sleep timer'}
            aria-expanded={showSleepMenu}
            onClick={() => setShowSleepMenu(!showSleepMenu)}
            className={`p-1.5 rounded-xl transition flex items-center gap-1 cursor-pointer text-xs ${sleepTimer
              ? 'bg-primary text-white font-semibold shadow-sm'
              : 'text-ink-faint hover:text-ink hover:bg-surface-hover'
              }`}
          >
            <SFSymbol name="moon.fill" className="w-4 h-4 shrink-0" />
            {sleepTimerRemaining !== null && (
              <span className="text-2xs font-mono">{fmtSleepTimer(sleepTimerRemaining)}</span>
            )}
            {sleepTimer === 'end_of_track' && (
              <span className="text-3xs font-semibold">{language === 'ar' ? 'نهاية الأغنية' : 'End of song'}</span>
            )}
          </button>

          <AnimatePresence>
            {showSleepMenu && (
              <motion.div
                initial={popoverUp.initial}
                animate={popoverUp.animate}
                exit={popoverUp.exit}
                transition={popoverUp.transition}
                className="absolute bottom-full mb-3 right-0 w-48 ak-frame ak-frame-2xl/1.5 shadow-2xl backdrop-blur-2xl ak-frame-border border-line bg-surface-prompt/95 text-ink shadow-popover space-y-0.5 z-50 text-xs select-none"
              >
                <div className="px-2.5 py-1.5 text-2xs font-semibold text-ink-muted border-b border-line mb-1">
                  {language === 'ar' ? 'مؤقت النوم' : 'Sleep Timer'}
                </div>
                {([
                  { label: language === 'ar' ? 'إيقاف' : 'Off', value: null },
                  { label: language === 'ar' ? '15 دقيقة' : '15 Minutes', value: 15 },
                  { label: language === 'ar' ? '30 دقيقة' : '30 Minutes', value: 30 },
                  { label: language === 'ar' ? '45 دقيقة' : '45 Minutes', value: 45 },
                  { label: language === 'ar' ? '60 دقيقة' : '60 Minutes', value: 60 },
                  { label: language === 'ar' ? 'نهاية المقطع الحالي' : 'End of Current Track', value: 'end_of_track' },
                ] as const).map((opt) => (
                  <button
                    key={String(opt.value)}
                    onClick={() => {
                      log.debug('Sleep timer set', { value: opt.value });
                      setSleepTimer(opt.value);
                      setShowSleepMenu(false);
                    }}
                    className={`w-full text-start px-2.5 py-1.5 rounded-xl transition-colors cursor-pointer flex items-center justify-between ${sleepTimer === opt.value
                        ? 'bg-surface-active text-ink font-semibold'
                        : 'hover:bg-surface-hover text-ink hover:text-ink'
                      }`}
                  >
                    <span>{opt.label}</span>
                    {sleepTimer === opt.value && (
                      <SFSymbol name="checkmark" className="w-3.5 h-3.5 text-link" strokeWidth={2.5} />
                    )}
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Queue Panel Toggle */}
        <button
          aria-label={language === 'ar' ? 'ملء الشاشة' : 'Fullscreen view'}
          onClick={() => {
            log.debug('Open fullscreen view');
            setFullscreenView(true);
          }}
          className="ak-frame ak-frame-control/1.5 text-ink-faint hover:text-ink hover:bg-surface-hover transition cursor-pointer"
        >
          <SFSymbol name="arrow.up.left.and.arrow.down.right" className="w-4 h-4" />
        </button>
        <button
          aria-label={language === 'ar' ? 'قائمة الانتظار' : 'Queue'}
          aria-expanded={isQueueOpen}
          onClick={() => {
            log.debug('Toggle queue panel');
            toggleQueuePanel();
          }}
          className="ak-frame ak-frame-control/1.5 text-ink-faint hover:text-ink hover:bg-surface-hover transition cursor-pointer"
        >
          <SFSymbol name="list.bullet" className="w-4 h-4" />
        </button>

        {/* Jam entry — one click (was 3 clicks deep via Up Next > Jam tab) */}
        <button
          aria-label={isJamActive
            ? (language === 'ar' ? `جلسة نشطة (${participants.length}) — عرض` : `Jam live (${participants.length}) — view`)
            : (language === 'ar' ? 'بدء جلسة استماع' : 'Start a Jam')}
          aria-pressed={isJamActive}
          title={isJamActive && joinCode ? `Jam ${joinCode} · ${participants.length} listening` : (language === 'ar' ? 'جلسة استماع جماعية' : 'Jam session')}
          onClick={handleJamEntry}
          className={`relative p-1.5 rounded-control transition cursor-pointer ${isJamActive ? 'text-primary bg-primary/10' : 'text-ink-faint hover:text-ink hover:bg-surface-hover'}`}
        >
          <SFSymbol name="person.2.fill" className="w-4 h-4" />
          {isJamActive && (
            <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-primary text-white text-3xs font-semibold flex items-center justify-center tabular-nums">
              {participants.length}
            </span>
          )}
        </button>

        {/* Enhanced Spotify-Grade Volume Controls */}
        <div ref={volumeWheelRef} className="group flex items-center gap-1.5 select-none">
          {/* Mute Toggle with Smart Restore */}
          <button
            aria-label={volume === 0 ? (language === 'ar' ? 'إلغاء الكتم' : 'Unmute') : (language === 'ar' ? 'كتم' : 'Mute')}
            aria-pressed={volume === 0}
            onClick={() => {
              if (volume > 0) {
                setPrevVolume(volume);
                log.debug('Mute volume', { from: volume });
                setVolume(0);
              } else {
                const restored = prevVolume || 70;
                log.debug('Unmute volume', { to: restored });
                setVolume(restored);
              }
            }}
            className="text-ink-faint hover:text-ink hover:bg-surface-hover ak-frame ak-frame-control/1.5 transition-colors cursor-pointer shrink-0"
          >
            {isSleepTriggered ? (
              <SFSymbol name="speaker.zzz" className="w-4 h-4 text-ink animate-pulse" />
            ) : volume === 0 ? (
              <SFSymbol name="speaker.slash.fill" className="w-4 h-4 text-red-400" />
            ) : volume <= 33 ? (
              <SFSymbol name="speaker.1.fill" className="w-4 h-4" />
            ) : volume <= 66 ? (
              <SFSymbol name="speaker.2" className="w-4 h-4" />
            ) : (
              <SFSymbol name="speaker.3.fill" className="w-4 h-4" />
            )}
          </button>

          {/* Darwin UI Volume Slider — enlarged hit-area (32px tall) */}
          <div className="relative flex items-center w-20 sm:w-24 playerbar-volume playerbar-slider-hitarea">
            <AccessibleSlider
              label="Volume"
              min={0}
              max={100}
              step={1}
              size="sm"
              value={volume}
              onChange={(v) => {
                setVolume(v);
                if (v > 0) setPrevVolume(v);
              }}
              className="w-full"
            />
          </div>

          <span className="text-xs font-numeral tabular-nums text-ink-muted w-8 text-end select-none">
            {volume}%
          </span>
        </div>
      </div>
    </footer>
  );
};
