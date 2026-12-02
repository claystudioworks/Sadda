import React, { useState, useEffect, useMemo } from 'react';
import { usePlayerClock, usePlayerStatic } from '../../context/PlayerContext';
import { Track, TrackPageData, SoundCloudComment } from '../../types';
import { fetchFullTrackPageData } from '../../services/catalogService';
import { extractDominantColor, ExtractedColor } from '../../utils/colorExtractor';
import { PlayButton } from '../PlayButton';
import { EmptyState } from '../common/EmptyState';
import { PagePlayButton } from '../common/PagePlayButton';
import { SFSymbol } from '../icons/SFSymbol';
import { Button, Slider } from '@pikoloo/darwin-ui';
import { cn } from '../../lib/utils';
import { Art } from '../common/Art';
import { SoundCloudWaveformSeekbar } from '../SoundCloudWaveformSeekbar';

import { useCachedData } from '../../hooks/useCachedData';
import { CACHE_TTL } from '../../utils/dataCache';
import { albumTargetFromTrack } from '../../utils/trackArtists';

function formatNumber(num?: number): string {
  if (!num || isNaN(num)) return '0';
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return num.toLocaleString();
}

function parseTags(tagString?: string): string[] {
  if (!tagString || typeof tagString !== 'string') return [];
  const matches = tagString.match(/"[^"]+"|[^\s]+/g) || [];
  return matches
    .map((t) => t.replace(/^"|"$/g, '').trim())
    .filter((t) => t && t.length > 1 && !t.startsWith('soundcloud:'));
}

export const TrackSinglePage: React.FC = () => {
  const { elapsedTime, durationTime } = usePlayerClock();
  const {
    activeTrackData,
    currentTrack,
    isPlaying,
    playTrack,
    togglePlayPause,
    inspectArtist,
    openAlbumPage,
    openContextMenu,
    seekTrack,
    language,
  } = usePlayerStatic();

  // Retain last valid track during page transitions to prevent exit animation flicker
  const lastTrackRef = React.useRef<Track | null>(null);
  if (activeTrackData && (activeTrackData.t || activeTrackData.id)) {
    lastTrackRef.current = activeTrackData;
  }
  const track = activeTrackData || lastTrackRef.current;
  const cleanTitle = (track?.t || '').trim();
  const cleanArtist = (track?.a || '').trim();
  const trackKey = track ? `sadda_full_track_page_${cleanArtist.toLowerCase()}_${cleanTitle.toLowerCase()}` : null;

  const { data: rawDetails, isLoading: isLoadingDetails } = useCachedData<TrackPageData>(
    trackKey,
    () => fetchFullTrackPageData(track!),
    { ttlMs: CACHE_TTL.CATALOG_METADATA, enabled: Boolean(track) }
  );

  const lastDetailsRef = React.useRef<TrackPageData | null>(null);
  if (rawDetails) {
    lastDetailsRef.current = rawDetails;
  }
  const details = rawDetails || (isLoadingDetails ? null : lastDetailsRef.current);

  const [dominantColor, setDominantColor] = useState<ExtractedColor | null>(null);
  const [isDescExpanded, setIsDescExpanded] = useState(false);
  const [showLyrics, setShowLyrics] = useState(true);

  const isCurrentTrackPlaying = Boolean(
    track && isPlaying && (currentTrack?.id === track.id || currentTrack?.t === track.t)
  );


  // 1. Extract dynamic dominant ambient background color from artwork
  useEffect(() => {
    const imgUrl = details?.coverUrl || track?.coverUrl;
    if (!imgUrl) return;
    let isMounted = true;
    extractDominantColor(imgUrl).then((col) => {
      if (isMounted && col) setDominantColor(col);
    });
    return () => {
      isMounted = false;
    };
  }, [track?.coverUrl, details?.coverUrl]);

  if (!track) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] text-ink-muted space-y-3">
        <SFSymbol name="music.note" className="w-12 h-12 opacity-40" />
        <EmptyState icon="music.note" title={language === 'ar' ? 'لم يتم تحديد أغنية' : 'No track selected'} className="py-8" />
      </div>
    );
  }

  const isSoundCloud = details?.source === 'soundcloud' || Boolean(
    track.id?.startsWith('sc_') ||
    track.id?.startsWith('soundcloud_') ||
    track.audioUrl?.includes('soundcloud.com') ||
    track.audioUrl?.includes('sndcdn.com')
  );

  // Derive structured data for both variations
  const scData = details?.soundcloud || details?.scSpecific;
  const playbackCount = scData?.playbackCount ?? details?.playcount;
  const likesCount = scData?.likesCount ?? details?.listeners;
  const repostsCount = scData?.repostsCount;
  const commentCount = scData?.commentCount ?? (scData?.comments ? scData.comments.length : undefined);
  const genre = details?.genre || track.album || (isSoundCloud ? 'SoundCloud Single' : 'Single');
  const description = scData?.description || details?.summary || track.lyrics || '';
  const tags = details?.tags && details.tags.length > 0 ? details.tags : parseTags(scData?.tagList);
  const releaseDate = details?.releaseDate || track.dateAdded;
  const formattedDate = releaseDate
    ? new Date(releaseDate).toLocaleDateString(language === 'ar' ? 'ar-EG' : 'en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
    : '';

  // Comments & Related
  const commentsList: SoundCloudComment[] = scData?.comments || [];
  const waveformSrc = scData?.waveform;
  const rawWaveform = (!Array.isArray(waveformSrc) && waveformSrc?.samples) || (Array.isArray(waveformSrc) ? waveformSrc : undefined);
  const relatedTracks: Track[] = isSoundCloud
    ? (scData?.relatedTracks && scData.relatedTracks.length > 0 ? scData.relatedTracks : (details?.moreByArtist || []))
    : (details?.moreByArtist || []);

  const bgColorRgba = dominantColor
    ? dominantColor.rgba(0.55)
    : 'rgba(28, 28, 30, 0.6)';

  return (
    <div className="w-full max-w-7xl mx-auto flex flex-col gap-8 select-none animate-fade-in pb-28">
      {/* 1. Hero Single Header */}
      <div className="relative">
        <div className="relative flex flex-col sm:flex-row gap-8 sm:gap-9 pt-10 pb-6">
          {/* Artwork with surrounding ambient glow: 270x270 */}
          <div className="relative w-[270px] h-[270px] shrink-0 self-start select-none">
            {/* Ambient Glow */}
            {track.coverUrl && (
              <div
                aria-hidden="true"
                className="ambient-glow-container"
              >
                <img
                  src={track.coverUrl}
                  alt=""
                  onError={(e) => { e.currentTarget.style.display = 'none'; }}
                  className="ambient-glow-image"
                />
              </div>
            )}

            {/* Sharp Artwork Card: 270x270 */}
            <div
              className="relative z-10 w-[270px] h-[270px] rounded-tile overflow-hidden shadow-artwork border border-line cursor-pointer bg-surface-hover"
            >
              <Art
                src={track.coverUrl}
                alt={track.t}
                title={track.t}
                artist={track.a}
                album={track.album}
                fallbackLetter={track.t.slice(0, 1).toUpperCase()}
                className="w-full h-full object-cover"
              />
            </div>
          </div>

          {/* Text stack */}
          <div className="min-w-0 flex-1 pt-9 text-center sm:text-start rtl:sm:text-end">
            <h1
              className="text-2xl-plus font-semibold font-special leading-tight tracking-tight truncate text-ink"
              title={track.t}
            >
              {track.t}
            </h1>

            {/* Artist in accent red */}
            <button
              type="button"
              onClick={() => inspectArtist(track)}
              className="mt-3 block text-2xl font-semibold hover:underline cursor-pointer mx-auto sm:mx-0 text-primary"
            >
              {track.a}
            </button>

            {/* Metadata line */}
            <p className="mt-2 text-xs-plus text-ink-faint">
              {language === 'ar' ? 'أغنية فردية' : 'Single'}
              {genre ? ` · ${genre}` : ''}
              {formattedDate ? ` · ${formattedDate}` : ''}
              {track.d ? ` · ${track.d}` : ''}
            </p>

            {/* SoundCloud Stats */}
            {isSoundCloud && (playbackCount !== undefined || likesCount !== undefined || repostsCount !== undefined) && (
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-2 text-xs">
                {playbackCount !== undefined && (
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface-hover backdrop-blur-md border border-line text-ink">
                    <SFSymbol name="play.fill" className="w-3 h-3 text-primary" />
                    <span className="font-semibold font-numeral">{formatNumber(playbackCount)}</span>
                    <span className="text-3xs text-ink-muted font-medium">{language === 'ar' ? 'استماع' : 'plays'}</span>
                  </div>
                )}
                {likesCount !== undefined && (
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface-hover backdrop-blur-md border border-line text-ink">
                    <SFSymbol name="heart.fill" className="w-3 h-3 text-pink-500" />
                    <span className="font-semibold font-numeral">{formatNumber(likesCount)}</span>
                    <span className="text-3xs text-ink-muted font-medium">{language === 'ar' ? 'إعجاب' : 'likes'}</span>
                  </div>
                )}
              </div>
            )}

            {/* Description / Summary */}
            {description && (
              <p
                className="mt-7 text-sm leading-[18px] line-clamp-3 max-w-xl text-ink-muted"
              >
                {description}
              </p>
            )}

            {/* Action row */}
            <div className="mt-[36px] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <PagePlayButton
                  isPlaying={isCurrentTrackPlaying}
                  language={language}
                  onClick={() => {
                    if (isCurrentTrackPlaying) {
                      togglePlayPause();
                    } else {
                      playTrack(track, relatedTracks.length > 0 ? [track, ...relatedTracks] : [track], 0);
                    }
                  }}
                />

              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={(e) => openContextMenu(e, 'track', track)}
                  className="h-8 w-8 rounded-tile flex items-center justify-center text-ink-faint hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                  title={language === 'ar' ? 'خيارات إضافية' : 'More Options'}
                >
                  <SFSymbol name="ellipsis" className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Interactive Waveform Player Section (SoundCloud Only) */}
      {isSoundCloud && rawWaveform && (
        <div
          className="card-surface sm:ak-frame-p-6 ak-frame ak-frame-2xl/5 border space-y-3 bg-surface border-line"
        >
          <div className="flex items-center justify-between text-xs font-semibold text-ink-muted">
            <div className="flex items-center gap-2">
              <SFSymbol name="waveform" className="w-4 h-4 text-primary" />
              <span>{language === 'ar' ? 'الموجة الصوتية للقطعة' : 'Audio Waveform'}</span>
            </div>
            {isCurrentTrackPlaying && (
              <span className="text-primary text-2xs font-semibold">
                {language === 'ar' ? 'قيد التشغيل' : 'Now Playing'}
              </span>
            )}
          </div>

          <SoundCloudWaveformSeekbar
            waveformSamples={rawWaveform}
            currentTime={isCurrentTrackPlaying ? elapsedTime : 0}
            duration={track.durationSec || durationTime || 0}
            comments={commentsList}
            onSeek={(sec) => {
              if (isCurrentTrackPlaying) {
                seekTrack(sec);
              } else {
                playTrack(track);
                setTimeout(() => seekTrack(sec), 300);
              }
            }}
          />
        </div>
      )}

      {/* 3. Story, Lyrics & Metadata */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Description, Lyrics, Tags & Comments */}
        <div className="lg:col-span-2 flex flex-col gap-6">
          {/* About this track / Wiki Story */}
          {description && (
            <div
              className="card-surface ak-frame ak-frame-2xl/6 border space-y-3 bg-surface border-line"
            >
              <h2 className="text-base font-semibold font-special text-ink">
                {language === 'ar' ? 'عن هذه الأغنية' : 'About this Track'}
              </h2>
              <div
                className={`text-sm leading-relaxed whitespace-pre-line ${isDescExpanded ? '' : 'line-clamp-4'
                  } text-ink-muted`}
              >
                {description}
              </div>
              {description.length > 200 && (
                <button
                  onClick={() => setIsDescExpanded(!isDescExpanded)}
                  className="text-xs font-semibold text-primary hover:underline cursor-pointer pt-1 inline-flex items-center gap-1"
                >
                  {isDescExpanded
                    ? (language === 'ar' ? 'عرض أقل' : 'Show less')
                    : (language === 'ar' ? 'قراءة المزيد' : 'Read more')}
                </button>
              )}
            </div>
          )}

          {/* Embedded Lyrics Preview (For Universal Music tracks) */}
          {details?.lyrics && (details.lyrics.plainLyrics || details.lyrics.syncedLyrics) && (
            <div
              className="card-surface ak-frame ak-frame-2xl/6 border space-y-4 bg-surface border-line"
            >
              <div className="flex items-center justify-between border-b pb-3 border-line">
                <div className="flex items-center gap-2">
                  <SFSymbol name="quote.bubble.fill" className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-semibold text-ink">
                    {language === 'ar' ? 'كلمات الأغنية' : 'Lyrics'}
                  </h3>
                </div>
                <button
                  onClick={() => setShowLyrics(!showLyrics)}
                  className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                >
                  {showLyrics ? (language === 'ar' ? 'إخفاء' : 'Hide') : (language === 'ar' ? 'عرض' : 'Show')}
                </button>
              </div>

              {showLyrics && (
                <div className="space-y-3 max-h-80 overflow-y-auto pe-1">
                  {details.lyrics.syncedLyrics && details.lyrics.syncedLyrics.length > 0 ? (
                    details.lyrics.syncedLyrics.map((line, idx) => {
                      const isCurrentLine = isCurrentTrackPlaying && elapsedTime >= line.time && (idx === details.lyrics!.syncedLyrics!.length - 1 || elapsedTime < details.lyrics!.syncedLyrics![idx + 1].time);
                      return (
                        <p
                          key={idx}
                          onClick={() => {
                            if (isCurrentTrackPlaying) seekTrack(line.time);
                          }}
                          className={`text-base sm:text-lg font-semibold transition cursor-pointer py-1 ${isCurrentLine
                            ? 'text-primary scale-105 origin-left'
                            : 'text-ink-muted hover:text-ink'
                            }`}
                        >
                          {line.text}
                        </p>
                      );
                    })
                  ) : (
                    <p className="text-sm leading-relaxed whitespace-pre-line font-medium text-ink">
                      {details.lyrics.plainLyrics}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Tags Pills */}
          {tags.length > 0 && (
            <div
              className="card-surface ak-frame ak-frame-2xl/5 border space-y-3 bg-surface border-line"
            >
              <div className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
                <SFSymbol name="music.note" className="w-3.5 h-3.5 text-primary" />
                <span>{language === 'ar' ? 'الوسوم والأنواع' : 'Genres & Tags'}</span>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {tags.map((tag, idx) => (
                  <span
                    key={idx}
                    className="px-3 py-1.5 rounded-full text-xs font-medium border bg-surface-hover border-line text-ink"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Comments Section (SoundCloud Tracks) */}
          {isSoundCloud && (
            <div
              className="card-surface ak-frame ak-frame-2xl/6 border space-y-4 bg-surface border-line"
            >
              <div className="flex items-center justify-between border-b pb-3 border-line">
                <div className="flex items-center gap-2">
                  <SFSymbol name="quote.bubble.fill" className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-semibold text-ink">
                    {language === 'ar' ? 'تعليقات المستمعين' : 'Listener Comments'}
                    {commentsList.length > 0 ? ` (${commentsList.length})` : ''}
                  </h3>
                </div>
              </div>

              {isLoadingDetails ? (
                <div className="flex flex-col gap-3">
                  {[1, 2, 3].map((i) => (
                    <div key={i} className="flex items-start gap-3 ak-frame ak-frame-xl/3 ak-frame-border border-line">
                      <div className="w-8 h-8 rounded-full skeleton shrink-0" />
                      <div className="space-y-2 flex-1">
                        <div className="h-3 w-1/3 skeleton rounded" />
                        <div className="h-3 w-4/5 skeleton rounded" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : commentsList.length > 0 ? (
                <div className="flex flex-col gap-3 max-h-96 overflow-y-auto pe-1 custom-scrollbar">
                  {commentsList.slice(0, 30).map((cmt: SoundCloudComment, i: number) => (
                    <div
                      key={cmt.id || i}
                      className="flex items-start gap-3 ak-frame ak-frame-xl/3 transition-colors skeleton"
                    >
                      {cmt.user?.avatar_url ? (
                        <Art
                          src={cmt.user.avatar_url}
                          alt=""
                          title={cmt.user.username}
                          className="w-8 h-8 rounded-full object-cover shrink-0"
                          size={64}
                        />
                      ) : (
                        <div className="w-8 h-8 rounded-full bg-primary/20 text-primary font-semibold text-xs flex items-center justify-center shrink-0">
                          {(cmt.user?.username || 'U').slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold truncate text-ink">
                            {cmt.user?.username || 'Listener'}
                          </span>
                          {cmt.timestamp !== undefined && (
                            <span className="text-3xs font-numeral text-ink-faint">
                              {Math.floor(cmt.timestamp / 60000)}:{String(Math.floor((cmt.timestamp % 60000) / 1000)).padStart(2, '0')}
                            </span>
                          )}
                        </div>
                        <p className="text-xs leading-relaxed text-ink-muted">
                          {cmt.body}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState icon="quote.bubble" title={language === 'ar' ? 'لا توجد تعليقات بعد على هذا المقطع.' : 'No listener comments yet on this track.'} className="py-6" />
              )}
            </div>
          )}
        </div>

        {/* Right Column: Credits & Related / More by Artist */}
        <div className="flex flex-col gap-6">
          {/* Track Credits & Metadata Card (Universal / Album Tracks Only) */}
          {!isSoundCloud && (details?.album || details?.releaseDate || details?.label || details?.copyright) && (
            <div
              className="card-surface ak-frame ak-frame-2xl/5 border space-y-3 bg-surface border-line"
            >
              <h3 className="text-sm font-semibold border-b pb-2.5 text-ink border-line">
                {language === 'ar' ? 'بيانات الإصدار والإنتاج' : 'Release & Credits'}
              </h3>

              <div className="space-y-2 text-xs text-ink-muted">
                {details?.album && (
                  <div className="flex justify-between py-1 border-b border-white/5">
                    <span>{language === 'ar' ? 'الألبوم' : 'Album'}</span>
                    <button
                      onClick={() => openAlbumPage(albumTargetFromTrack(track, details.album!))}
                      className="font-semibold text-ink hover:underline truncate max-w-[60%]"
                    >
                      {details.album}
                    </button>
                  </div>
                )}
                {details?.releaseDate && (
                  <div className="flex justify-between py-1 border-b border-white/5">
                    <span>{language === 'ar' ? 'تاريخ الإصدار' : 'Release Date'}</span>
                    <span className="font-semibold text-ink">{details.releaseDate.substring(0, 10)}</span>
                  </div>
                )}
                {details?.label && (
                  <div className="flex justify-between py-1 border-b border-white/5">
                    <span>{language === 'ar' ? 'شركة الإنتاج' : 'Record Label'}</span>
                    <span className="font-semibold text-ink truncate max-w-[60%]">{details.label}</span>
                  </div>
                )}
                {details?.copyright && (
                  <p className="text-2xs text-ink-faint pt-1">
                    {details.copyright}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Related Tracks or More by Artist */}
          <div
            className="card-surface ak-frame ak-frame-2xl/5 border space-y-4 bg-surface border-line"
          >
            <div className="flex items-center justify-between border-b pb-3 border-line">
              <h3 className="text-sm font-semibold text-ink">
                {isSoundCloud
                  ? (language === 'ar' ? 'مقاطع مشابهة' : 'Related Tracks')
                  : (language === 'ar' ? `المزيد لـ ${track.a}` : `More by ${track.a}`)}
              </h3>
              <SFSymbol name="sparkles" className="w-4 h-4 text-primary" />
            </div>

            {isLoadingDetails ? (
              <div className="space-y-3">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-control skeleton shrink-0" />
                    <div className="space-y-1.5 flex-1">
                      <div className="h-3 w-3/4 skeleton rounded" />
                      <div className="h-2.5 w-1/2 skeleton rounded" />
                    </div>
                  </div>
                ))}
              </div>
            ) : relatedTracks.length > 0 ? (
              <div className="flex flex-col gap-1.5 max-h-[480px] overflow-y-auto pe-1 custom-scrollbar">
                {relatedTracks.slice(0, 10).map((relTrack, idx) => {
                  const isThisPlaying = isPlaying && (currentTrack?.id === relTrack.id || currentTrack?.t === relTrack.t);
                  return (
                    <div
                      key={relTrack.id || idx}
                      onClick={() => playTrack(relTrack, [relTrack, ...relatedTracks], idx)}
                      onContextMenu={(e) => openContextMenu(e, 'track', relTrack)}
                      className="group flex items-center justify-between ak-frame ak-frame-xl/2 hover:skeleton transition-colors cursor-pointer"
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-10 h-10 rounded-tile overflow-hidden shrink-0 relative bg-neutral-800 shadow-sm">
                          <Art
                            src={relTrack.coverUrl}
                            title={relTrack.t}
                            artist={relTrack.a}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-xs font-semibold truncate ${isThisPlaying ? 'text-primary' : 'text-ink'}`}
                          >
                            {relTrack.t}
                          </p>
                          <p className="text-2xs truncate mt-0.5 text-ink-muted">
                            {relTrack.a}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-numeral shrink-0 ps-2 text-ink-faint">
                        {relTrack.d || relTrack.playedAt}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-center py-6 text-ink-muted">
                {language === 'ar' ? 'لا توجد مقاطع مسجلة.' : 'No tracks available.'}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
