import React, { useState, useEffect, useRef } from 'react';
import { ArtistPageSkeleton } from '../common/Skeleton';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useUser } from '../../context/UserContext';
import { EmptyState } from '../common/EmptyState';
import { Track, ArtistPageData, ArtistAlbumItem, ArtistPlaylistInfo, ArtistTarget } from '../../types';
import { fetchFullArtistPageData, fetchRealArtistBio } from '../../services/catalogService';
import { ArtistCard } from '../ArtistCard';
import { extractDominantColor, ExtractedColor } from '../../utils/colorExtractor';
import { PlayButton } from '../PlayButton';
import { SFSymbol } from '../icons/SFSymbol';
import { Button } from '@pikoloo/darwin-ui';
import { TrackRow } from '../TrackRow';
import { useTrackListHandlers } from '../../hooks/useTrackListHandlers';

import { useCachedData } from '../../hooks/useCachedData';
import { CACHE_TTL } from '../../utils/dataCache';
import { isArtistStrictMatch } from '../../utils/artistFilter';
import { getArtistKey, matchFollowEntry, isTrackLiked } from '../../utils/identity';
import { Art } from '../common/Art';
import { dialogBackdropTransition, dialogPanel } from '../../lib/animation-config';
import { artistIdForName } from '../../utils/trackArtists';
import { ArtistShelves } from './artist/ArtistShelves';

export const ArtistPage: React.FC = () => {
  const {
    activeArtistName,
    activeArtistTarget,
    playTrack,
    likedTrackIds,
    openContextMenu,
    openArtistPage,
    openAlbumPage,
    setCurrentView,
    currentTrack,
    isPlaying,
    togglePlayPause,
    language,
  } = usePlayerStatic();

  const { user, toggleArtistFollow } = useUser();

  const [showAllTracks, setShowAllTracks] = useState(false);
  const [discogTab, setDiscogTab] = useState<'popular' | 'all' | 'albums' | 'singles' | 'eps'>('popular');
  const [discographyLimit, setDiscographyLimit] = useState(12);
  const [showAllSimilar, setShowAllSimilar] = useState(false);
  const [showAllAppearsOn, setShowAllAppearsOn] = useState(false);
  const [scTab, setScTab] = useState<'popular' | 'tracks' | 'likes' | 'reposts' | 'playlists'>('popular');
  const [showFullBioModal, setShowFullBioModal] = useState(false);
  const [dominantColor, setDominantColor] = useState<ExtractedColor | null>(null);
  const [isScrolledPastHero, setIsScrolledPastHero] = useState(false);
  // Sonora ArtistView Mode::List/Grid parity — persisted per settings table(SECTION).
  const [artistViewMode, setArtistViewMode] = useState<'list' | 'grid'>(() => {
    try {
      return localStorage.getItem('sadda_artist_view_mode') === 'grid' ? 'grid' : 'list';
    } catch { return 'list'; }
  });

  const setViewMode = (m: 'list' | 'grid') => {
    setArtistViewMode(m);
    try { localStorage.setItem('sadda_artist_view_mode', m); } catch { /* ignore */ }
  };

  const containerRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);

  // Retain last valid target and data during page transitions to prevent exit animation flicker
  const lastTargetRef = useRef<ArtistTarget | null>(null);
  const currentTarget = activeArtistTarget || (activeArtistName ? { name: activeArtistName } : null);
  if (currentTarget && currentTarget.name) {
    lastTargetRef.current = currentTarget;
  }
  const artistTarget = currentTarget || lastTargetRef.current;
  const artistName = (artistTarget?.name || '').trim();
  const artistId = artistTarget?.id?.trim();
  const cacheKey = artistTarget
    ? `sadda_full_artist_page_v2_${getArtistKey(artistTarget)}`
    : null;

  const { data: rawArtistData, isLoading, error: artistError, refresh: refreshArtist } = useCachedData<ArtistPageData>(
    cacheKey,
    () => fetchFullArtistPageData(artistTarget || artistName),
    { ttlMs: CACHE_TTL.CATALOG_METADATA, enabled: Boolean(artistName || artistId) }
  );

  const lastDataRef = useRef<ArtistPageData | null>(null);
  if (rawArtistData) {
    lastDataRef.current = rawArtistData;
  }
  const artistData = rawArtistData || (isLoading ? null : lastDataRef.current);

  const [realBioOverride, setRealBioOverride] = useState<string>('');

  useEffect(() => {
    setRealBioOverride('');
  }, [artistName, artistId]);

  useEffect(() => {
    if (
      artistData &&
      (!artistData.bio || artistData.bio.startsWith('Official Spotify Artist')) &&
      artistData.name
    ) {
      // Ignore a late answer for the previous artist: without this, opening
      // artist B while A's bio is still loading showed A's bio on B's page.
      let cancelled = false;
      fetchRealArtistBio(artistData.name)
        .then((bio) => {
          if (bio && !cancelled) {
            setRealBioOverride(bio);
          }
        })
        .catch(() => {
          /* the long bio is optional; the catalog bio stays */
        });
      return () => {
        cancelled = true;
      };
    }
  }, [artistData?.name, artistData?.bio]);

  const displayBio =
    realBioOverride ||
    (artistData?.bio && !artistData.bio.startsWith('Official Spotify Artist')
      ? artistData.bio
      : '');

  const followMatch = matchFollowEntry(user.followedArtists, artistTarget?.id, artistTarget?.name);
  const isFollowing = followMatch.kind !== 'none' && !!user.followedArtists[followMatch.index]?.followed;

  // Dominant color extraction
  useEffect(() => {
    if (artistData?.headerImage || artistData?.avatarImage) {
      extractDominantColor(artistData.headerImage || artistData.avatarImage).then((col) => {
        if (col) setDominantColor(col);
      });
    }
  }, [artistData?.headerImage, artistData?.avatarImage]);

  // Reset tab views on artist change
  useEffect(() => {
    setDiscographyLimit(12);
    setShowAllSimilar(false);
    setShowAllAppearsOn(false);
  }, [artistName]);

  // Scroll listener for sticky header
  useEffect(() => {
    const handleScroll = () => {
      if (heroRef.current) {
        const rect = heroRef.current.getBoundingClientRect();
        setIsScrolledPastHero(rect.bottom <= 120);
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const handleToggleFollow = () => {
    const name = artistData?.name || artistName;
    const genre = artistData?.tags?.[0] || 'Artist';
    const avatar = artistData?.avatarImage || artistData?.headerImage;
    const channelId = artistData?.id;
    // Feed the resolved platform id (not a display name) as the follow key so
    // follow state keys off real identity; fall back to the name only when the
    // page has no id.
    const realId = artistData?.id && artistData.id !== name ? artistData.id : undefined;
    toggleArtistFollow(realId || name, name, genre, avatar, realId || channelId);
  };

  const getActiveTabTracks = (): Track[] => {
    if (!artistData) return [];
    let list: Track[] = [];
    if (artistData.isSoundCloudUser) {
      if (scTab === 'tracks') list = artistData.userTracks && artistData.userTracks.length > 0 ? artistData.userTracks : artistData.popularTracks;
      else if (scTab === 'likes') list = artistData.likedTracks || [];
      else if (scTab === 'reposts') list = artistData.repostTracks || [];
      else list = artistData.popularTracks;
    } else {
      list = artistData.popularTracks;
    }
    // Likes/reposts are other artists' tracks by definition: never name-filter them.
    if (artistData.isSoundCloudUser && (scTab === 'likes' || scTab === 'reposts')) return list || [];
    const filtered = (list || []).filter((t) => isArtistStrictMatch(t.a, artistName));
    return filtered.length > 0 ? filtered : (list || []);
  };

  const currentTabTracks = getActiveTabTracks();

  const handlePlayAll = () => {
    const tracks = currentTabTracks.length > 0 ? currentTabTracks : (artistData?.popularTracks || []);
    if (tracks.length === 0) return;
    const isThisArtistPlaying = currentTrack && currentTrack.a.toLowerCase() === artistName.toLowerCase();
    if (isThisArtistPlaying) {
      togglePlayPause();
    } else {
      playTrack(tracks[0], tracks);
    }
  };

  const isCurrentArtistPlaying =
    Boolean(isPlaying && currentTrack && currentTrack.a.toLowerCase() === artistName.toLowerCase());

  // Sonora HeroPlayButton.shuffle parity — same list as Play, shuffled.
  const handleShuffleAll = () => {
    const tracks = currentTabTracks.length > 0 ? currentTabTracks : (artistData?.popularTracks || []);
    if (tracks.length === 0) return;
    const shuffled = [...tracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    playTrack(shuffled[0], shuffled);
  };

  // Sonora LISTED/LISTED_MAX — verified (non-SC) pages show 5, expand to 10.
  // SoundCloud path keeps its current 15/all behaviour (untouched).
  const isSCPage = Boolean(artistData?.isSoundCloudUser);
  const collapsedTrackCount = isSCPage ? 15 : 5;
  const expandedTrackCount = isSCPage ? Number.MAX_SAFE_INTEGER : 10;
  const displayedTracks = showAllTracks
    ? currentTabTracks.slice(0, expandedTrackCount)
    : currentTabTracks.slice(0, collapsedTrackCount);
  const trackRowHandlers = useTrackListHandlers({
    playQueue: currentTabTracks,
    onInspectArtist: (art, tr) => openArtistPage(
      typeof art === 'string'
        ? { name: art, id: tr ? artistIdForName(tr, art) : undefined }
        : { id: art.artistId, name: art.a, avatar: art.coverUrl },
    ),
    onInspectAlbum: (art, alb, albumId) => openAlbumPage({ id: albumId, artist: art, album: alb }),
  });

  const currentDiscogReleases = (() => {
    if (!artistData) return [];
    // Sonora release_filters parity: All + one chip per kind actually present
    // (Albums / Singles / EPs). Compilations surface under All only, same as
    // Sonora where ReleaseFilter has no Compilation variant.
    let list: ArtistAlbumItem[] = [];
    if (discogTab === 'all') list = artistData.discography.all || [];
    else if (discogTab === 'albums') list = artistData.discography.albums || [];
    else if (discogTab === 'singles') list = artistData.discography.singles || [];
    else if (discogTab === 'eps') list = (artistData.discography.all || []).filter((r) => r.type === 'EP');
    else list = artistData.discography.popular && artistData.discography.popular.length > 0
      ? artistData.discography.popular
      : (artistData.discography.all || []);

    return (list || []).filter((item) => isArtistStrictMatch(item.artist, artistName));
  })();

  const discogFilterChips = (() => {
    if (!artistData) return [];
    const all = artistData.discography.all || [];
    const chips: Array<{ id: typeof discogTab; label: string }> = [
      { id: 'popular', label: language === 'ar' ? 'الأكثر رواجاً' : 'Popular releases' },
      { id: 'all', label: language === 'ar' ? 'الكل' : 'All' },
    ];
    if ((artistData.discography.albums || []).length > 0) chips.push({ id: 'albums', label: language === 'ar' ? 'الألبومات' : 'Albums' });
    if ((artistData.discography.singles || []).length > 0) chips.push({ id: 'singles', label: language === 'ar' ? 'الأغاني الفردية' : 'Singles and EPs' });
    if (all.some((r) => r.type === 'EP')) chips.push({ id: 'eps', label: 'EPs' });
    return chips;
  })();

  const displayedReleases = currentDiscogReleases.slice(0, discographyLimit);
  const showAllDiscog = discographyLimit >= currentDiscogReleases.length;

  if (isLoading || (!artistData && (artistName || artistId))) {
    return (
      <ArtistPageSkeleton
        name={artistName || undefined}
        label={language === 'ar' ? 'جارٍ تحميل الفنان' : 'Loading artist'}
      />
    );
  }

  if (!artistData) {
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    return (
      <div className="p-12 text-center space-y-4">
        <div className="w-16 h-16 rounded-full mx-auto flex items-center justify-center mb-4 bg-surface-hover">
          <SFSymbol name={offline ? 'exclamationmark.triangle' : 'person.crop.circle'} className="w-8 h-8 text-ink-muted" />
        </div>
        <h2 className="text-2xl font-semibold text-white">
          {offline
            ? (language === 'ar' ? 'لا يوجد اتصال' : 'No connection')
            : (language === 'ar' ? (artistName ? 'تعذر العثور على الفنان' : 'لم يتم تحديد فنان') : (artistName ? 'Artist not found' : 'No Artist Selected'))}
        </h2>
        <p className="text-sm max-w-md mx-auto text-neutral-400">
          {offline
            ? (language === 'ar'
              ? 'تحقق من اتصالك بالإنترنت ثم أعد المحاولة.'
              : 'Check your connection, then try again — opening the same artist retries the load.')
            : (artistError
              ? String(artistError.message || artistError)
              : (language === 'ar'
                ? 'اختر فنانًا من البحث أو مكتبتك.'
                : 'Choose an artist from search or your library.'))}
        </p>
        <div className="flex items-center justify-center gap-3">
          {(offline || artistError) && artistName && (
            <Button
              variant="primary"
              size="default"
              onClick={() => refreshArtist()}
              className="rounded-full font-semibold"
            >
              {language === 'ar' ? 'إعادة المحاولة' : 'Retry'}
            </Button>
          )}
          <Button
            variant="secondary"
            size="default"
            onClick={() => setCurrentView('home')}
            className="rounded-full font-semibold"
          >
            {language === 'ar' ? 'العودة للرئيسية' : 'Return to Home'}
          </Button>
        </div>
      </div>
    );
  }

  const hasShelves = !artistData.isSoundCloudUser && (artistData.shelves?.length ?? 0) > 0;

  const bgColorRgba = dominantColor
    ? dominantColor.rgba(0.55)
    : 'rgba(80, 20, 20, 0.65)';

  return (
    <div ref={containerRef} className="relative pb-24 text-white select-none page-reveal">
      {/* Sticky Top Bar on Scroll */}
      <div
        className={`fixed top-0 left-0 right-0 h-16 z-40 flex items-center justify-between px-8 transition duration-300 backdrop-blur-xl border-b ${
          isScrolledPastHero
            ? 'opacity-100 translate-y-0 bg-neutral-900/90 border-white/10 shadow-2xl'
            : 'opacity-0 -translate-y-4 pointer-events-none'
        }`}
        style={{
          background: isScrolledPastHero && dominantColor ? dominantColor.rgba(0.85) : undefined,
        }}
      >
        <div className="flex items-center gap-4">
          <PlayButton
            isPlaying={isCurrentArtistPlaying}
            onClick={handlePlayAll}
            size="md"
            title={isCurrentArtistPlaying ? 'Pause' : 'Play'}
          />
          <h2 className="text-xl font-semibold font-special text-white truncate max-w-md">
            {artistData.name}
          </h2>
        </div>

        <button
          onClick={handleToggleFollow}
          className={`px-4 py-1.5 rounded-full text-xs font-semibold border transition cursor-pointer ${
            isFollowing
              ? 'bg-transparent border-white/40 text-white hover:border-white'
              : 'bg-transparent border-white/20 text-neutral-300 hover:border-white hover:text-white'
          }`}
        >
          {isFollowing ? (language === 'ar' ? 'متابع' : 'Following') : (language === 'ar' ? 'متابعة' : 'Follow')}
        </button>
      </div>

      {/* Hero Header */}
      <div
        ref={heroRef}
        className="hero-full-bleed relative min-h-[360px] sm:min-h-[420px] rounded-ee-3xl overflow-hidden flex flex-col justify-end p-8 sm:p-10"
        style={{
          background: `linear-gradient(180deg, ${bgColorRgba} 0%, rgba(18,18,18,0.95) 100%)`,
        }}
      >
        {/* Full-bleed Artist / Uploader Image Backdrop */}
        {artistData.headerImage && (
          <Art
            src={artistData.headerImage}
            alt={artistData.name}
            className="absolute inset-0 w-full h-full object-cover object-center opacity-40 scale-105 pointer-events-none"
            fetchPriority="high"
          />
        )}

        <div className="absolute inset-0 bg-gradient-to-t from-[#202020] via-[#202020]/60 to-transparent" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-end gap-6 sm:gap-8 max-w-5xl">
          {/* Prominent Artist / Creator Avatar */}
          {(artistData.avatarImage || artistData.headerImage) && (
            <div className="w-36 h-36 sm:w-44 sm:h-44 md:w-52 md:h-52 lg:w-56 lg:h-56 rounded-full overflow-hidden shrink-0 border-4 border-white/20 shadow-2xl bg-neutral-900 ring-4 ring-black/30">
              <Art
                src={artistData.avatarImage || artistData.headerImage}
                alt={artistData.name}
                artist={artistData.name}
                className="w-full h-full object-cover"
                size={300}
                fetchPriority="high"
              />
            </div>
          )}

          <div className="space-y-2 flex-1">
            {artistData.isSoundCloudUser && (
              <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-neutral-300">
                <span className="px-2.5 py-0.5 rounded-full bg-white/10 border border-white/10 text-2xs text-neutral-300">
                  {language === 'ar' ? 'منشئ محتوى ساوندكلاود' : 'SoundCloud creator'}
                </span>
              </div>
            )}

            {/* Artist / Uploader Name */}
            <h1 className="text-3xl sm:text-4xl md:text-5xl font-normal font-display tracking-tight text-white drop-shadow-md">
              {artistData.name}
            </h1>

            {/* Full Name & Location */}
            {(artistData.fullName || artistData.location) && (
              <p className="text-sm font-medium text-neutral-300 flex items-center gap-2 flex-wrap">
                {artistData.fullName && <span>{artistData.fullName}</span>}
                {artistData.fullName && artistData.location && <span className="text-neutral-500">•</span>}
                {artistData.location && (
                  <span className="text-neutral-300 flex items-center gap-1">
                    <SFSymbol name="mappin" className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
                    {artistData.location}
                  </span>
                )}
              </p>
            )}

            {/* Bio */}
            {displayBio && (
              <p className="text-xs sm:text-sm text-neutral-300/90 line-clamp-2 max-w-2xl pt-1 italic">
                &ldquo;{displayBio}&rdquo;
              </p>
            )}

            {/* Stats Metrics (Followers, Following, Tracks, Likes) */}
            <div className="flex items-center gap-3 pt-2 text-xs font-medium text-neutral-300 flex-wrap">
              {artistData.followersCount !== undefined && (
                <span className="px-2.5 py-1 rounded-control bg-white/5 border border-white/10">
                  <strong className="text-white font-numeral">{artistData.followersCount.toLocaleString('en-US')}</strong> {language === 'ar' ? 'متابع' : 'Followers'}
                </span>
              )}
              {artistData.followingCount !== undefined && (
                <span className="px-2.5 py-1 rounded-control bg-white/5 border border-white/10">
                  <strong className="text-white font-numeral">{artistData.followingCount.toLocaleString('en-US')}</strong> {language === 'ar' ? 'يتابع' : 'Following'}
                </span>
              )}
              {artistData.tracksCount !== undefined && (
                <span className="px-2.5 py-1 rounded-control bg-white/5 border border-white/10">
                  <strong className="text-white font-numeral">{Number(artistData.tracksCount).toLocaleString('en-US')}</strong> {language === 'ar' ? 'أغنية' : 'Tracks'}
                </span>
              )}
              {artistData.likesCount !== undefined && artistData.likesCount > 0 && (
                <span className="px-2.5 py-1 rounded-control bg-white/5 border border-white/10">
                  <strong className="text-white font-numeral">{artistData.likesCount.toLocaleString('en-US')}</strong> {language === 'ar' ? 'إعجاب' : 'Likes'}
                </span>
              )}
              {!artistData.isSoundCloudUser && artistData.monthlyListeners && (
                <span className="px-2.5 py-1 rounded-control bg-white/5 border border-white/10 text-neutral-300">
                  {artistData.monthlyListeners
                    .replace(/subscribers/i, language === 'ar' ? 'مشترك' : 'Subscribers')
                    .replace(/monthly listeners/i, language === 'ar' ? 'مستمع شهرياً' : 'Monthly Listeners')
                    .replace(/listeners/i, language === 'ar' ? 'مستمع' : 'Listeners')
                    .replace(/fans/i, language === 'ar' ? 'متابع' : 'Followers')}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Action Controls Bar */}
      <div className="flex items-center gap-6 py-6 border-b border-tint flex-wrap">
        {/* Play Button */}
        <PlayButton
          isPlaying={isCurrentArtistPlaying}
          onClick={handlePlayAll}
          size="xl"
          title={isCurrentArtistPlaying ? 'Pause' : 'Play'}
        />

        {/* Shuffle Button (Sonora HeroPlayButton.shuffle parity) */}
        <button
          onClick={handleShuffleAll}
          title={language === 'ar' ? 'تشغيل عشوائي' : 'Shuffle'}
          className="w-11 h-11 rounded-full flex items-center justify-center border border-white/20 text-neutral-200 hover:border-white hover:text-white transition cursor-pointer"
        >
          <SFSymbol name="shuffle" className="w-4 h-4" />
        </button>

        {/* Follow / Following Button */}
        <Button
          variant={isFollowing ? 'outline' : 'secondary'}
          size="sm"
          onClick={handleToggleFollow}
        >
          {isFollowing ? (language === 'ar' ? 'متابع' : 'Following') : (language === 'ar' ? 'متابعة' : 'Follow')}
        </Button>

        {/* Radio Button */}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            if (currentTabTracks[0]) {
              playTrack(currentTabTracks[0], currentTabTracks);
            }
          }}
          leftIcon={<SFSymbol name="antenna.radiowaves.left.and.right" className="w-3.5 h-3.5" />}
          title="Start Radio"
        >
          <span>{language === 'ar' ? 'راديو الفنان' : 'Radio'}</span>
        </Button>

        {/* More options button */}
        <Button.Ghost
          iconOnly
          size="sm"
          onClick={(e) => {
            const scProfileUrl = artistData.isSoundCloudUser
              ? (artistData.userTracks?.[0] || artistData.popularTracks?.[0])?.uploaderUrl
              : undefined;
            openContextMenu(e, 'artist', {
              name: artistData.name,
              imageUrl: artistData.avatarImage || artistData.headerImage,
              bio: artistData.bio,
              // Real ids let "Copy Artist Link" hand out the actual page, not a search.
              id: scProfileUrl || artistData.id || artistId,
              isSoundCloud: Boolean(artistData.isSoundCloudUser),
            });
          }}
          title={language === 'ar' ? 'خيارات إضافية' : 'More options'}
          leftIcon={<SFSymbol name="ellipsis" className="w-4 h-4" />}
        />
      </div>

      {/* Main Content Layout */}
      <div className="space-y-12 mt-8">
        {/* SoundCloud Tabs Filter or Standard Popular Header */}
        {artistData.isSoundCloudUser ? (
          <div role="region" aria-label="Artist sections" tabIndex={0} className="flex items-center gap-2 border-b border-tint-strong pb-4 overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 rounded">
            {([
              { id: 'popular', label: language === 'ar' ? 'الأكثر رواجاً' : 'Popular tracks', count: artistData.popularTracks.length },
              { id: 'tracks', label: language === 'ar' ? 'جميع الأغاني' : 'Tracks', count: artistData.userTracks?.length || artistData.tracksCount },
              // These are the creator's own likes/reposts, not yours: say whose.
              { id: 'likes', label: language === 'ar' ? `إعجابات ${artistData.name}` : `${artistData.name}'s likes`, count: artistData.likesCount || artistData.likedTracks?.length },
              { id: 'reposts', label: language === 'ar' ? `إعادة نشر ${artistData.name}` : `${artistData.name}'s reposts`, count: artistData.repostsCount || artistData.repostTracks?.length },
              { id: 'playlists', label: language === 'ar' ? 'قوائم التشغيل' : 'Playlists', count: artistData.artistPlaylists.length },
            ] as const).filter(tab => tab.count === undefined || tab.count > 0).map((tab) => (
              <button
                key={tab.id}
                onClick={() => {
                  setScTab(tab.id);
                  setShowAllTracks(false);
                }}
                className={`px-4 py-2 rounded-full text-xs font-semibold transition cursor-pointer shrink-0 ${
                  scTab === tab.id
                    ? 'bg-white text-black font-semibold shadow-sm'
                    : 'bg-white/5 hover:bg-white/15 text-neutral-300 hover:text-white'
                }`}
              >
                <span className="inline-block max-w-[16rem] truncate align-bottom">{tab.label}</span>
              </button>
            ))}
          </div>
        ) : null}

        {/* Playlists view if tab is playlists */}
        {artistData.isSoundCloudUser && scTab === 'playlists' ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-4">
            {artistData.artistPlaylists.map((pl) => (
              <div
                key={pl.id}
                className="cursor-pointer group flex flex-col"
              >
                <div className="w-full aspect-square rounded-tile overflow-hidden mb-2 shadow-md bg-surface">
                  <Art
                    src={pl.coverUrl}
                    alt={pl.title}
                    className="w-full h-full object-cover"
                  />
                </div>
                <p className="font-semibold text-sm truncate text-white group-hover:underline">
                  {pl.title}
                </p>
                <p className="text-xs text-ink-muted line-clamp-2 mt-0.5">
                  {pl.subtitle}
                </p>
              </div>
            ))}
          </div>
        ) : (
          /* Tracks List Section */
          <section className="space-y-4">
            {!artistData.isSoundCloudUser && (
              <div className="flex items-center justify-between">
                <h2 className="text-2xl font-semibold font-special text-white">
                  {language === 'ar' ? 'الأكثر استماعاً' : 'Popular'}
                </h2>
                {/* Sonora Mode::List/Grid toolbar parity (verified artists only) */}
                <div className="flex items-center gap-1 p-1 rounded-full bg-tint border border-tint-strong">
                  <button
                    onClick={() => setViewMode('list')}
                    title={language === 'ar' ? 'عرض قائمة' : 'List view'}
                    className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${artistViewMode === 'list' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'}`}
                  >
                    <SFSymbol name="list.bullet" className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={() => setViewMode('grid')}
                    title={language === 'ar' ? 'عرض شبكي' : 'Grid view'}
                    className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${artistViewMode === 'grid' ? 'bg-white text-black' : 'text-neutral-400 hover:text-white'}`}
                  >
                    <SFSymbol name="square.grid.2x2" className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {artistViewMode === 'grid' && !artistData.isSoundCloudUser ? (
              displayedTracks.length > 0 ? (
                <div className="media-grid-5">
                  {displayedTracks.map((tr, idx) => (
                    <div
                      key={`artist_grid_${tr.id || ''}_${idx}`}
                      onClick={() => playTrack(tr, currentTabTracks, currentTabTracks.indexOf(tr))}
                      onContextMenu={(e) => openContextMenu(e, 'track', tr)}
                      className="cursor-pointer group flex flex-col"
                    >
                      <div className="w-full aspect-square rounded-tile overflow-hidden mb-2 shadow-md bg-surface relative">
                        <Art
                          src={tr.coverUrl}
                          artist={tr.a}
                          album={tr.album}
                          alt={tr.t}
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/40 transition-colors flex items-center justify-center">
                          <span className="opacity-0 group-hover:opacity-100 transition-opacity w-10 h-10 rounded-full bg-white text-black flex items-center justify-center">
                            <SFSymbol name="play.fill" className="w-4 h-4 fill-black" />
                          </span>
                        </div>
                      </div>
                      <p className="font-semibold text-sm truncate text-white group-hover:underline" title={tr.t}>
                        {tr.t}
                      </p>
                      <p className="text-xs text-ink-muted truncate mt-0.5">
                        {tr.a}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState icon="music.note" title={language === 'ar' ? 'لا تتوفر أغاني بارزة لهذا الفنان حالياً' : 'No popular tracks found for this artist'} className="py-8" />
              )
            ) : displayedTracks.length > 0 ? (
              <div className="space-y-1">
                {displayedTracks.map((tr, idx) => {
                  const isThisTrackPlaying = Boolean(isPlaying && currentTrack && currentTrack.t === tr.t && currentTrack.a === tr.a);
                  const isLiked = isTrackLiked(likedTrackIds, tr);

                  return (
                    <TrackRow
                      key={`artist_track_${tr.id || ''}_${idx}`}
                      track={tr}
                      index={idx}
                      listId={`artist_${artistData.name}_${scTab}`}
                      trackList={displayedTracks}
                      isPlaying={isThisTrackPlaying}
                      isCurrentTrack={Boolean(currentTrack && currentTrack.t === tr.t && currentTrack.a === tr.a)}
                      isLiked={isLiked}
                      onPlay={trackRowHandlers.onPlay}
                      onToggleLike={trackRowHandlers.onToggleLike}
                      onInspectArtist={trackRowHandlers.onInspectArtist}
                      onInspectAlbum={trackRowHandlers.onInspectAlbum}
                      onContextMenu={trackRowHandlers.onContextMenu}
                    />
                  );
                })}
              </div>
            ) : (
              <EmptyState icon="music.note" title={language === 'ar' ? 'لا تتوفر أغاني بارزة لهذا الفنان حالياً' : 'No popular tracks found for this artist'} className="py-8" />
            )}

            {/* See more toggle (Sonora 5 → 10; SC keeps its full list) */}
            {currentTabTracks.length > collapsedTrackCount && (
              <button
                onClick={() => setShowAllTracks((prev) => !prev)}
                className="text-xs font-semibold text-neutral-400 hover:text-white ps-4 pt-2 transition-colors cursor-pointer"
              >
                {showAllTracks
                  ? (language === 'ar' ? 'عرض أقل' : 'See less')
                  : (language === 'ar' ? 'عرض المزيد' : 'See more')}
              </button>
            )}
          </section>
        )}

        {/* YT Music carousels (Albums, Singles and EPs, Featured on, Playlists by X,
            Fans might also like…) replace the generic Discography / Playlists /
            Fans Also Like blocks whenever the page came from YT Music. */}
        {hasShelves && <ArtistShelves shelves={artistData.shelves!} artistName={artistData.name} />}

        {/* 2. Discography Section (For Verified Artists) */}
        {!hasShelves && !artistData.isSoundCloudUser && currentDiscogReleases.length > 0 && (
          <section className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h2 className="text-2xl font-semibold font-special text-white">
                {language === 'ar' ? 'الأعمال الموسيقية' : 'Discography'}
              </h2>

              {/* Filter Chips (derived from data — Sonora release_filters parity) */}
              <div className="flex items-center gap-2 flex-wrap">
                {discogFilterChips.map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => {
                      setDiscogTab(tab.id);
                      setDiscographyLimit(12);
                    }}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition cursor-pointer ${
                      discogTab === tab.id
                        ? 'bg-white text-black font-semibold shadow-sm'
                        : 'bg-white/10 hover:bg-white/15 text-neutral-300 hover:text-white'
                    }`}
                  >
                    <span>{tab.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Grid of Albums */}
            <div className="media-grid">
              {displayedReleases.map((album, idx) => (
                <div
                  key={album.id || `${album.name}_${idx}`}
                  onClick={() => openAlbumPage({
                    id: album.id,
                    artist: album.artist || artistData.name,
                    album: album.name,
                    coverUrl: album.coverUrl,
                    releaseYear: album.releaseYear,
                    type: album.type,
                    trackCount: album.trackCount,
                  })}
                  onContextMenu={(e) =>
                    openContextMenu(e, 'album', {
                      name: album.name,
                      artist: album.artist || artistData.name,
                      coverUrl: album.coverUrl,
                      year: album.releaseYear,
                      type: album.type,
                      id: album.id,
                    })
                  }
                  className="cursor-pointer group flex flex-col"
                >
                  <div className="w-full aspect-square rounded-tile overflow-hidden mb-2 shadow-md bg-surface relative">
                    <Art
                      src={album.coverUrl}
                      artist={album.artist || artistData.name}
                      album={album.name}
                      alt={album.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <p className="font-display-medium text-sm truncate text-white group-hover:underline" title={album.name}>
                    {album.name}
                  </p>
                  <p className="text-xs text-ink-muted truncate mt-0.5">
                    {album.releaseYear || '2023'} • {album.type || 'Album'}
                  </p>
                </div>
              ))}
            </div>

            {/* Bottom Show All / Show Less Button */}
            {currentDiscogReleases.length > 12 && (
              <div className="flex justify-center pt-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setDiscographyLimit(limit => showAllDiscog ? 12 : limit + 12)}
                  className="rounded-full px-6 py-2 text-xs font-semibold"
                  leftIcon={
                    <SFSymbol
                      name={showAllDiscog ? 'chevron.up' : 'chevron.down'}
                      className="w-3.5 h-3.5"
                    />
                  }
                >
                  <span>
                    {showAllDiscog
                      ? (language === 'ar' ? 'عرض أقل' : 'Show less')
                      : (language === 'ar' ? 'عرض الكل' : 'Show more')}
                  </span>
                </Button>
              </div>
            )}
          </section>
        )}

        {/* 3. Artist Playlists (Curated / "This Is...") */}
        {!hasShelves && artistData.artistPlaylists.length > 0 && (
          <section className="space-y-4">
            <h2 className="text-2xl font-semibold font-special text-white">
              {language === 'ar' ? 'قوائم تشغيل الفنان' : 'Artist Playlists'}
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-4">
              {artistData.artistPlaylists.map((pl) => (
                <div
                  key={pl.id}
                  onClick={() => {
                    if (pl.id.startsWith('apple_playlist_')) {
                      openAlbumPage({ id: pl.id, artist: artistData.name, album: pl.title, coverUrl: pl.coverUrl, type: 'Compilation' });
                    }
                  }}
                  onKeyDown={(event) => {
                    if (pl.id.startsWith('apple_playlist_') && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault();
                      openAlbumPage({ id: pl.id, artist: artistData.name, album: pl.title, coverUrl: pl.coverUrl, type: 'Compilation' });
                    }
                  }}
                  role={pl.id.startsWith('apple_playlist_') ? 'button' : undefined}
                  tabIndex={pl.id.startsWith('apple_playlist_') ? 0 : undefined}
                  className="cursor-pointer group flex flex-col"
                >
                  <div className="w-full aspect-square rounded-tile overflow-hidden mb-2 shadow-md bg-surface">
                    <Art
                      src={pl.coverUrl}
                      alt={pl.title}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <p className="font-semibold text-sm truncate text-white group-hover:underline">
                    {pl.title}
                  </p>
                  <p className="text-xs text-ink-muted line-clamp-2 mt-0.5">
                    {pl.subtitle}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 4. Fans Also Like (Similar Artists) */}
        {!hasShelves && artistData.similarArtists.length > 0 && (
          <section className="space-y-4">
            <div className="flex justify-between items-baseline">
              <h2 className="text-2xl font-semibold font-special text-white">
                {language === 'ar' ? 'المعجبون يستمعون أيضاً إلى' : 'Fans also like'}
              </h2>
              {artistData.similarArtists.length > 6 && (
                <button
                  onClick={() => setShowAllSimilar((prev) => !prev)}
                  className="text-xs font-semibold text-neutral-400 hover:text-white transition-colors cursor-pointer flex items-center gap-1"
                >
                  <span>
                    {showAllSimilar
                      ? (language === 'ar' ? 'عرض أقل' : 'Show less')
                      : (language === 'ar' ? 'عرض الكل' : 'Show all')}
                  </span>
                  <SFSymbol
                    name={showAllSimilar ? 'chevron.up' : 'chevron.down'}
                    className="w-3 h-3"
                  />
                </button>
              )}
            </div>
            <div className="media-grid">
              {(showAllSimilar ? artistData.similarArtists : artistData.similarArtists.slice(0, 6)).map((art) => (
                <ArtistCard
                  key={art.id}
                  id={art.id}
                  name={art.name}
                  imageUrl={art.image}
                  onClick={() => openArtistPage({ id: art.id, name: art.name, avatar: art.image, listeners: art.listeners })}
                  language={language}
                />
              ))}
            </div>
          </section>
        )}

        {/* 5. Appears On (Soundtracks & Compilations) */}
        {artistData.appearsOn.length > 0 && (
          <section className="space-y-4">
            <div className="flex justify-between items-baseline">
              <h2 className="text-2xl font-semibold font-special text-white">
                {language === 'ar' ? 'يظهر في' : 'Appears On'}
              </h2>
              {artistData.appearsOn.length > 6 && (
                <button
                  onClick={() => setShowAllAppearsOn((prev) => !prev)}
                  className="text-xs font-semibold text-neutral-400 hover:text-white transition-colors cursor-pointer flex items-center gap-1"
                >
                  <span>
                    {showAllAppearsOn
                      ? (language === 'ar' ? 'عرض أقل' : 'Show less')
                      : (language === 'ar' ? 'عرض الكل' : 'Show all')}
                  </span>
                  <SFSymbol
                    name={showAllAppearsOn ? 'chevron.up' : 'chevron.down'}
                    className="w-3 h-3"
                  />
                </button>
              )}
            </div>
            <div className="media-grid">
              {(showAllAppearsOn ? artistData.appearsOn : artistData.appearsOn.slice(0, 6)).map((app, idx) => (
                <div
                  key={app.id || idx}
                  onClick={() => openAlbumPage(app.artist, app.name, app.type)}
                  onContextMenu={(e) =>
                    openContextMenu(e, 'album', {
                      name: app.name,
                      artist: app.artist || artistData.name,
                      coverUrl: app.coverUrl,
                      year: app.releaseYear,
                      type: app.type,
                    })
                  }
                  className="cursor-pointer group flex flex-col"
                >
                  <div className="w-full aspect-square rounded-tile overflow-hidden mb-2 shadow-md bg-surface">
                    <Art
                      src={app.coverUrl}
                      artist={app.artist || artistData.name}
                      album={app.name}
                      alt={app.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <p className="font-display-medium text-sm truncate text-white group-hover:underline" title={app.name}>
                    {app.name}
                  </p>
                  <p className="text-xs text-ink-muted truncate mt-0.5">
                    {app.releaseYear || '2023'} • {app.type || 'Album'}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* 6. About Section (Visual Hero Photo Card + Bio Excerpt) */}
        <section className="space-y-4">
          <h2 className="text-2xl font-semibold font-special text-white">
            {language === 'ar' ? 'نبذة عن الفنان' : 'About'}
          </h2>
          <div
            onClick={() => setShowFullBioModal(true)}
            className="relative h-96 w-full rounded-2xl overflow-hidden cursor-pointer shadow-2xl border border-white/10"
          >
            {/* Wide Visual Photo */}
            <Art
              src={artistData.headerImage || artistData.avatarImage}
              alt={artistData.name}
              className="absolute inset-0 w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/40 to-transparent" />

            <div className="absolute bottom-8 left-8 right-8 space-y-3 z-10">
              {artistData.monthlyListeners && (
                <p className="text-lg font-semibold text-white font-mono">
                  {artistData.monthlyListeners
                    .replace(/subscribers/i, language === 'ar' ? 'مشترك' : 'Subscribers')
                    .replace(/monthly listeners/i, language === 'ar' ? 'مستمع شهرياً' : 'Monthly Listeners')
                    .replace(/listeners/i, language === 'ar' ? 'مستمع' : 'Listeners')
                    .replace(/fans/i, language === 'ar' ? 'متابع' : 'Followers')}
                </p>
              )}
              <p className="text-sm text-neutral-200 line-clamp-3 leading-relaxed max-w-3xl">
                {displayBio}
              </p>
              <span className="text-xs font-semibold text-neutral-400 group-hover:text-white inline-flex items-center gap-1 pt-1">
                {language === 'ar' ? 'قراءة المزيد' : 'Read more'} →
              </span>
            </div>
          </div>
        </section>

        {/* 7. Discovered On */}
        {artistData.discoveredOn.length > 0 && (
          <section className="space-y-4">
            <h2 className="text-2xl font-semibold font-special text-white">
              {language === 'ar' ? 'مكتشف في' : 'Discovered on'}
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-4 gap-4">
              {artistData.discoveredOn.map((disc) => (
                <div
                  key={disc.id}
                  className="cursor-pointer group flex flex-col"
                >
                  <div className="w-full aspect-square rounded-tile overflow-hidden mb-2 shadow-md bg-surface">
                    <Art
                      src={disc.coverUrl}
                      alt={disc.title}
                      className="w-full h-full object-cover"
                      size={300}
                    />
                  </div>
                  <p className="font-semibold text-sm truncate text-white group-hover:underline">
                    {disc.title}
                  </p>
                  <p className="text-xs text-ink-muted line-clamp-2 mt-0.5">
                    {disc.subtitle}
                  </p>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Full Bio & Details Modal (Portaled to root to cover entire page) */}
      {createPortal(
        <AnimatePresence>
          {showFullBioModal && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={dialogBackdropTransition}
              className="fixed inset-0 z-modal flex items-center justify-center p-4 bg-black/75 backdrop-blur-md select-none"
              onClick={() => setShowFullBioModal(false)}
            >
              <motion.div
                initial={dialogPanel.initial}
                animate={dialogPanel.animate}
                exit={dialogPanel.exit}
                transition={dialogPanel.transition}
                className="max-w-2xl bg-canvas text-ink ak-frame-border border-tint-strong ak-frame ak-frame-2xl/8 shadow-overlay relative w-full"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  onClick={() => setShowFullBioModal(false)}
                  className="w-8 h-8 rounded-full absolute right-4 top-4 text-white bg-black/40 hover:bg-primary border-0 transition flex items-center justify-center cursor-pointer"
                >
                  <SFSymbol name="xmark" className="w-4 h-4" />
                </button>

                <div className="space-y-6">
                  <div className="flex items-center gap-4">
                    <Art
                      src={artistData.avatarImage || artistData.headerImage}
                      alt={artistData.name}
                      artist={artistData.name}
                      className="w-20 h-20 rounded-full object-cover shadow-lg border-2 border-white/20"
                      size={128}
                    />
                    <div>
                      <h3 className="text-2xl font-semibold font-special">{artistData.name}</h3>
                      {artistData.monthlyListeners && (
                        <p className="text-xs text-ink-muted mt-1">
                          {artistData.monthlyListeners
                            .replace(/subscribers/i, language === 'ar' ? 'مشترك' : 'Subscribers')
                            .replace(/monthly listeners/i, language === 'ar' ? 'مستمع شهرياً' : 'Monthly Listeners')
                            .replace(/listeners/i, language === 'ar' ? 'مستمع' : 'Listeners')
                            .replace(/fans/i, language === 'ar' ? 'متابع' : 'Followers')}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Genre Tags */}
                  {artistData.tags.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {artistData.tags.map((tag, idx) => (
                        <span
                          key={idx}
                          className="px-3 py-1 rounded-xl text-xs font-semibold bg-tint-strong border border-tint-strong text-ink"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Full Biography */}
                  <div className="max-h-72 overflow-y-auto pe-2 space-y-3 text-sm text-ink-muted leading-relaxed custom-scrollbar">
                    <p>{displayBio || `${artistData.name} discography, releases, and top tracks on Sadda.`}</p>
                  </div>

                  <div className="pt-4 border-t border-tint-strong flex justify-between items-center text-xs text-ink-muted">
                    <span>Verified Discography &amp; Stats</span>
                    <span>Powered by Sadda &amp; Catalog</span>
                  </div>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </div>
  );
};
