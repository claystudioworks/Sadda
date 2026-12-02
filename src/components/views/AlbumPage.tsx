import React, { useState, useEffect, useRef } from 'react';
import { AlbumPageSkeleton } from '../common/Skeleton';
import { usePlayerStatic } from '../../context/PlayerContext';
import { Track, AlbumPageData, AlbumTarget, ArtistAlbumItem } from '../../types';
import { fetchFullAlbumPageData } from '../../services/catalogService';
import { SFSymbol } from '../icons/SFSymbol';
import { Button } from '@pikoloo/darwin-ui';
import { TrackRow } from '../TrackRow';
import { useTrackListHandlers } from '../../hooks/useTrackListHandlers';
import { totalDurationSeconds } from '../../lib/format';

import { useCachedData } from '../../hooks/useCachedData';
import { getAlbumKey, isTrackLiked } from '../../utils/identity';
import { CACHE_TTL } from '../../utils/dataCache';
import { shuffled } from '../../utils/shuffle';

const EMPTY_TRACKS: Track[] = [];
import { Art } from '../common/Art';
import { extractDominantColor, getCachedDominantColor, ExtractedColor } from '../../utils/colorExtractor';
import { AlbumDescriptionModal } from '../modals/AlbumDescriptionModal';
import { PagePlayButton } from '../common/PagePlayButton';

// Total runtime helper (e.g. "44 minutes")
function formatTotalMinutes(tracks: Track[]): string {
  const totalSec = totalDurationSeconds(tracks);
  // Honest when nothing is known — never claim a minimum of 1 minute.
  if (totalSec <= 0) return 'length unknown';
  return `${Math.max(1, Math.round(totalSec / 60))} minutes`;
}

// Full localized release date (e.g. "30 November 2018")
function formatReleaseDate(releaseDate?: string, releaseYear?: string, language: 'en' | 'ar' = 'en'): string {
  if (releaseDate) {
    const d = new Date(releaseDate);
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString(language === 'ar' ? 'ar-EG' : 'en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      });
    }
  }
  return releaseYear || '';
}

export const AlbumPage: React.FC = () => {
  const {
    activeAlbumData,
    playTrack,
    likedTrackIds,
    openContextMenu,
    openArtistPage,
    openAlbumPage,
    openArtworkModal,
    setCurrentView,
    currentTrack,
    isPlaying,
    togglePlayPause,
    playlists,
    createPlaylist,
    deletePlaylist,
    showToast,
    language,
  } = usePlayerStatic();

  const [isDescriptionModalOpen, setIsDescriptionModalOpen] = useState<boolean>(false);
  // Single dominant color extracted from the artwork for the ambient glow
  const [glowColor, setGlowColor] = useState<ExtractedColor | null>(null);

  // Retain last valid album target and data during page transitions to prevent exit animation flicker
  const lastAlbumTargetRef = useRef<AlbumTarget | null>(null);
  if (activeAlbumData && (activeAlbumData.album || activeAlbumData.name || activeAlbumData.artist)) {
    lastAlbumTargetRef.current = activeAlbumData;
  }
  const effectiveTarget = activeAlbumData || lastAlbumTargetRef.current;

  const artistName = effectiveTarget?.artist || '';
  const albumName = effectiveTarget?.album || effectiveTarget?.name || '';
  const albumId = effectiveTarget?.id;
  const releaseType = effectiveTarget?.type;
  const cacheKey = effectiveTarget
    ? `sadda_full_album_page_${getAlbumKey(effectiveTarget)}`
    : null;

  const { data: rawAlbumData, isLoading, error: albumError, refresh: refreshAlbum } = useCachedData<AlbumPageData>(
    cacheKey,
    () => fetchFullAlbumPageData(effectiveTarget || { artist: artistName, album: albumName, type: releaseType }),
    {
      ttlMs: CACHE_TTL.CATALOG_METADATA,
      enabled: Boolean(albumId || (artistName && albumName)),
      // Backstop above the 20s invoke budget: stops the wait, evicts the
      // stuck in-flight request, and surfaces an error so the page can
      // offer Retry instead of hanging on the skeleton forever.
      timeoutMs: 25_000,
    }
  );

  const lastAlbumDataRef = useRef<AlbumPageData | null>(null);
  if (rawAlbumData) {
    lastAlbumDataRef.current = rawAlbumData;
  }
  // The retained copy only covers the exit animation (target cleared while
  // navigating away). It must never stand in for a different album that is
  // still loading or genuinely missing.
  const albumData = rawAlbumData || (!activeAlbumData && !isLoading ? lastAlbumDataRef.current : null);

  const isSavedInLibrary = Boolean(
    playlists.some(
      (p) =>
        p.title?.trim().toLowerCase() === albumName.trim().toLowerCase() &&
        (p.desc?.toLowerCase().includes(artistName.toLowerCase()) ||
          p.customTracks?.some((t) => t.a?.toLowerCase() === artistName.toLowerCase()))
    )
  );

  // Extract ONE dominant color from the album art for the ambient glow
  // (solid single-hue glow — no multi-color gradient from the artwork)
  useEffect(() => {
    if (!albumData?.coverUrl) {
      setGlowColor(null);
      return;
    }
    let isMounted = true;
    const cached = getCachedDominantColor(albumData.coverUrl);
    if (cached) {
      setGlowColor(cached);
      return;
    }
    extractDominantColor(albumData.coverUrl).then((col) => {
      if (isMounted) setGlowColor(col);
    });
    return () => {
      isMounted = false;
    };
  }, [albumData?.coverUrl]);

  const handleToggleSaveLibrary = () => {
    if (!albumData) return;

    const existing = playlists.find(
      (p) =>
        p.title?.trim().toLowerCase() === albumName.trim().toLowerCase() &&
        (p.desc?.toLowerCase().includes(artistName.toLowerCase()) ||
          p.customTracks?.some((t) => t.a?.toLowerCase() === artistName.toLowerCase()))
    );

    if (existing) {
      deletePlaylist(existing.id, true);
      showToast(
        language === 'ar' ? 'تمت إزالة الألبوم من مكتبتك' : 'Removed album from your library',
        'info'
      );
    } else {
      createPlaylist({
        title: albumData.name,
        desc: `${albumData.artist} • ${albumData.releaseYear || 'Album'}`,
        coverUrl: albumData.coverUrl,
        initialCustomTracks: albumData.tracks || [],
        silent: true,
      });
      showToast(
        language === 'ar' ? 'تمت إضافة الألبوم إلى مكتبتك' : 'Added album to your library',
        'success'
      );
    }
  };

  const handlePlayAlbum = () => {
    if (!albumData || albumData.tracks.length === 0) return;
    const isThisAlbumPlaying =
      isPlaying && currentTrack && currentTrack.album?.toLowerCase() === albumName.toLowerCase();

    if (isThisAlbumPlaying) {
      togglePlayPause();
    } else {
      playTrack(albumData.tracks[0], albumData.tracks);
    }
  };

  const handleShuffleAlbum = () => {
    if (!albumData || albumData.tracks.length === 0) return;
    const shuffledTracks = shuffled(albumData.tracks);
    playTrack(shuffledTracks[0], shuffledTracks, 0);
  };

  const isCurrentAlbumPlaying =
    Boolean(isPlaying && currentTrack && currentTrack.album?.toLowerCase() === albumName.toLowerCase());
  const rowHandlers = useTrackListHandlers({ playQueue: albumData?.tracks ?? EMPTY_TRACKS });

  // The skeleton shows ONLY while a fetch is actually in flight. A settled
  // fetch with no data falls through to the not-available state below
  // (previously the `!albumData && id` clause kept the skeleton forever).
  if (isLoading && !albumData) {
    return (
      <AlbumPageSkeleton
        title={albumName || undefined}
        subtitle={artistName || undefined}
        label={language === 'ar' ? 'جارٍ تحميل الألبوم' : 'Loading album'}
      />
    );
  }

  if (!albumData) {
    return (
      <div className="space-y-8 page-reveal pb-16">
        <div className="flex flex-col sm:flex-row items-center sm:items-end gap-6">
          <div className="w-[270px] h-[270px] max-w-full rounded-tile bg-surface flex items-center justify-center border shrink-0 border-line">
            <SFSymbol name="square.stack.fill" className="w-14 h-14 text-ink-faint" />
          </div>
          <div className="space-y-1.5 text-center sm:text-start flex-1 min-w-0 pb-1">
            <h1 className="text-2xl sm:text-3xl font-semibold font-special truncate text-ink">
              {albumName || (language === 'ar' ? 'ألبوم غير معروف' : 'Unknown Album')}
            </h1>
            {artistName && (
              <button
                type="button"
                onClick={() => openArtistPage(artistName)}
                className="text-base font-semibold text-primary hover:underline cursor-pointer block mx-auto sm:mx-0"
              >
                {artistName}
              </button>
            )}
          </div>
        </div>

        <div className="p-8 text-center space-y-4 max-w-md mx-auto">
          <p className="text-sm text-ink-muted">
            {albumError
              ? (language === 'ar'
                ? `تعذر تحميل الألبوم (${albumError.message || 'خطأ في الشبكة'}). تحقق من اتصالك ثم أعد المحاولة.`
                : `Couldn't load this album (${albumError.message || 'network error'}). Check your connection, then retry.`)
              : (language === 'ar'
                ? 'هذا الألبوم غير متوفر.'
                : 'This album isn’t available.')}
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => { void refreshAlbum(); }}
            >
              <span>{language === 'ar' ? 'إعادة المحاولة' : 'Retry'}</span>
            </Button>
            {artistName && (
              <Button
                variant="primary"
                size="sm"
                onClick={() => openArtistPage(artistName)}
              >
                <span>{language === 'ar' ? `استعراض أعمال ${artistName}` : `View ${artistName}`}</span>
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('home')}
            >
              <span>{language === 'ar' ? 'الرئيسية' : 'Home'}</span>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const typeLabel = albumData.type === 'Single'
    ? (language === 'ar' ? 'أغنية فردية' : 'Single')
    : albumData.type === 'EP'
      ? 'EP'
      : albumData.type === 'Compilation'
        ? (language === 'ar' ? 'تجميعة' : 'Compilation')
        : (language === 'ar' ? 'ألبوم' : 'Album');

  const releaseDateLine = formatReleaseDate(albumData.releaseDate, albumData.releaseYear, language);

  // Description paragraph (3-line clamp) built from available metadata
  const descriptionText = [
    `${albumData.name} — ${typeLabel.toLowerCase()} by ${albumData.artist}.`,
    releaseDateLine ? `Released ${releaseDateLine}.` : '',
    albumData.label ? `Label: ${albumData.label}.` : '',
    albumData.copyright ? albumData.copyright : '',
  ].filter(Boolean).join(' ');

  const fullDescription = albumData.description || descriptionText;

  return (
    <div className="relative min-h-full pb-16 select-none transition-colors duration-300 bg-canvas">
      {/* ===================== Header ===================== */}
      <div className="relative">
        <div className="relative flex flex-col sm:flex-row gap-8 sm:gap-9 pt-3 pb-6">
          {/* Album Artwork with surrounding ambient glow */}
          <div className="relative w-[270px] h-[270px] shrink-0 self-start select-none">
            {/* Ambient Glow: single dominant color, same size/shape as before */}
            {albumData.coverUrl && glowColor && (
              <div
                aria-hidden="true"
                className="ambient-glow-container"
              >
                <div
                  className="ambient-glow-image"
                  style={{ background: glowColor.rgb }}
                />
              </div>
            )}

            {/* Sharp Artwork Card: Exact 270x270 */}
            <div
              onClick={() =>
                openArtworkModal({
                  coverUrl: albumData.coverUrl,
                  title: albumData.name,
                })
              }
              className="relative z-10 w-[270px] h-[270px] rounded-tile overflow-hidden shadow-artwork border border-line cursor-pointer bg-surface-hover"
              title={albumData.name}
            >
              <Art
                src={albumData.coverUrl}
                artist={albumData.artist}
                album={albumData.name}
                alt={albumData.name}
                className="w-full h-full object-cover"
              />
            </div>
          </div>

          {/* Text stack: title → artist → metadata → description → buttons */}
          <div className="min-w-0 flex-1 pt-9 text-center sm:text-start rtl:sm:text-end">
            <h1
              className="text-2xl-plus font-display-regular leading-tight tracking-tight truncate text-ink"
              title={albumData.name}
            >
              {albumData.name}
            </h1>

            {/* Artist in the single accent red */}
            <button
              type="button"
              onClick={() => openArtistPage({ name: albumData.artist, avatar: albumData.artistAvatar })}
              className="mt-3 block text-2xl font-display-regular hover:underline cursor-pointer mx-auto sm:mx-0 text-primary"
            >
              {albumData.artist}
            </button>

            {/* Metadata line: Genre • Year • Quality */}
            <p className="mt-2 text-xs-plus text-ink-faint">
              {typeLabel}{albumData.releaseYear ? ` · ${albumData.releaseYear}` : ''}
            </p>

            {/* Description paragraph (hover card opening Apple modal) */}
            {fullDescription && (
              <div
                onClick={() => setIsDescriptionModalOpen(true)}
                className="mt-7 max-w-xl -mx-2.5 ak-frame ak-frame-control/2.5 cursor-pointer bg-transparent hover:bg-surface-hover active:bg-surface-active transition duration-150 group select-none"
                title={language === 'ar' ? 'انقر لعرض المراجعة والتفاصيل الكاملة للألبوم' : 'Click to read full album review'}
              >
                <p
                  className="text-sm leading-[19px] line-clamp-3 text-ink-muted group-hover:text-ink transition-colors"
                >
                  {fullDescription}
                </p>
              </div>
            )}

            {/* Action row: 32px rounded-rect buttons left, + Add / … right */}
            <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <PagePlayButton isPlaying={isCurrentAlbumPlaying} language={language} onClick={handlePlayAlbum} />
                <button
                  type="button"
                  onClick={handleShuffleAlbum}
                  className="inline-flex items-center justify-center gap-1.5 h-8 w-[112px] rounded-tile bg-primary text-white text-xs-plus font-semibold hover:opacity-90 active:scale-98 transition cursor-pointer border-0"
                >
                  <SFSymbol name="shuffle" className="w-3.5 h-3.5" />
                  <span>{language === 'ar' ? 'عشوائي' : 'Shuffle'}</span>
                </button>
              </div>

              {/* Right: + Add / … */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleToggleSaveLibrary}
                  className="inline-flex items-center gap-1 h-8 px-3 rounded-tile text-xs-plus font-semibold hover:bg-white/5 transition-colors cursor-pointer border-0 text-primary"
                  title={isSavedInLibrary ? (language === 'ar' ? 'إزالة من مكتبتك' : 'Remove from Your Library') : (language === 'ar' ? 'إضافة إلى مكتبتك' : 'Add to Your Library')}
                >
                  <SFSymbol name={isSavedInLibrary ? 'checkmark' : 'plus'} className="w-3.5 h-3.5" />
                  <span>{isSavedInLibrary ? (language === 'ar' ? 'تمت الإضافة' : 'Added') : (language === 'ar' ? 'إضافة' : 'Add')}</span>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    openContextMenu(e, 'album', {
                      name: albumData.name,
                      artist: albumData.artist,
                      coverUrl: albumData.coverUrl,
                      year: albumData.releaseYear,
                      type: albumData.type,
                    });
                  }}
                  className="h-8 w-8 rounded-tile flex items-center justify-center text-ink-faint hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
                  title={language === 'ar' ? 'خيارات إضافية' : 'More options'}
                >
                  <SFSymbol name="ellipsis" className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ===================== Track List ===================== */}
      <div className="flex items-center px-3 py-2 text-xs font-semibold select-none border-b border-line mb-1 text-ink-faint">
        <span className="flex items-center gap-2 min-w-0 flex-[2_2_0%] pe-4">{language === 'ar' ? 'الأغنية' : 'Title'}</span>
        <span className="flex-[1.2_1.2_0%] min-w-0 pe-4 hidden sm:block">{language === 'ar' ? 'الفنان' : 'Artist'}</span>
        <span className="w-24 shrink-0 text-end pe-2">{language === 'ar' ? 'المدة' : 'Time'}</span>
      </div>

      <div className="overflow-hidden flex flex-col gap-[2px]">
        {albumData.tracks.map((tr: Track, idx: number) => {
          const isThisTrackPlaying = Boolean(isPlaying && currentTrack && currentTrack.t === tr.t && currentTrack.a === tr.a);
          const isLiked = isTrackLiked(likedTrackIds, tr);

          return (
            <TrackRow
              key={`album_track_${tr.id || ''}_${idx}`}
              track={tr}
              index={idx}
              listId={`album_${albumData.name}_${albumData.artist}`}
              trackList={albumData.tracks}
              isPlaying={isThisTrackPlaying}
              isCurrentTrack={Boolean(currentTrack && currentTrack.t === tr.t && currentTrack.a === tr.a)}
              isLiked={isLiked}
              showCover={false}
              showAlbum={false}
              onPlay={rowHandlers.onPlay}
              onToggleLike={rowHandlers.onToggleLike}
              onInspectArtist={rowHandlers.onInspectArtist}
              onQuickAdd={rowHandlers.onQuickAdd}
              onContextMenu={rowHandlers.onContextMenu}
            />
          );
        })}
      </div>

      {/* ===================== Footer ===================== */}
      <div className="release-meta pt-8">
        {releaseDateLine && <p className="date">{releaseDateLine}</p>}
        <p>
          {albumData.tracks.length} {language === 'ar' ? 'أغنية' : 'songs'},{' '}
          {formatTotalMinutes(albumData.tracks)}
        </p>
        {albumData.copyright ? (
          <p>{albumData.copyright}</p>
        ) : albumData.releaseYear ? (
          <p>© {albumData.releaseYear} {albumData.label || albumData.artist}</p>
        ) : null}
      </div>

      {/* ===================== "More by [Artist]" Shelf ===================== */}
      {albumData.moreByArtist.length > 0 && (
        <section className="mt-14 space-y-4">
          <div className="flex justify-between items-baseline">
            <h2 className="text-xl sm:text-2xl font-semibold font-special text-ink">
              {language === 'ar' ? `المزيد من ${albumData.artist}` : `More by ${albumData.artist}`}
            </h2>
            <button
              onClick={() => openArtistPage({ name: albumData.artist, avatar: albumData.artistAvatar })}
              className="text-xs sm:text-sm font-semibold hover:underline transition-colors cursor-pointer text-ink-faint"
            >
              {language === 'ar' ? 'عرض الأعمال الكاملة' : 'See discography'}
            </button>
          </div>

          <div className="media-grid">
            {albumData.moreByArtist.map((alb: ArtistAlbumItem, idx: number) => (
              <div
                key={alb.id || idx}
                onClick={() => openAlbumPage({ id: alb.id, artist: alb.artist, album: alb.name, coverUrl: alb.coverUrl, releaseYear: alb.releaseYear, type: alb.type, trackCount: alb.trackCount })}
                onContextMenu={(e) =>
                  openContextMenu(e, 'album', {
                    name: alb.name,
                    artist: alb.artist || albumData.artist,
                    coverUrl: alb.coverUrl,
                    year: alb.releaseYear,
                    id: alb.id,
                    type: alb.type,
                  })
                }
                className="cursor-pointer group flex flex-col"
              >
                <div className="w-full aspect-square rounded-tile overflow-hidden mb-2 shadow-md bg-neutral-900 relative">
                  <Art
                    src={alb.coverUrl}
                    artist={alb.artist || albumData.artist}
                    album={alb.name}
                    alt={alb.name}
                    className="w-full h-full object-cover"
                  />
                </div>
                <p className="font-display-medium text-sm truncate group-hover:underline text-ink">
                  {alb.name}
                </p>
                <p className="text-xs truncate mt-0.5 text-ink-muted">
                  {alb.releaseYear || 'Album'}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Apple-style Album Description & Editorial Review Modal */}
      <AlbumDescriptionModal
        isOpen={isDescriptionModalOpen}
        onClose={() => setIsDescriptionModalOpen(false)}
        albumName={albumData.name}
        artistName={albumData.artist}
        releaseYear={albumData.releaseYear}
        description={fullDescription}
        label={albumData.label}
        copyright={albumData.copyright}
        releaseDate={releaseDateLine}
      />
    </div>
  );
};
