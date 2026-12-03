import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { usePlayerStatic } from '../../context/PlayerContext';

import { useUser } from '../../context/UserContext';


import { Track, ArtistTarget, OpenContextMenu } from '../../types';

import { SaddaPicksSection } from '../SaddaPicksSection';
import { TopMixesSection } from '../TopMixesSection';
import { DailyMixesSection } from '../DailyMixesSection';

import { SFSymbol } from '../icons/SFSymbol';

import { SonoraShelves } from '../home/SonoraShelves';
import { GettingStartedCard } from '../home/GettingStartedCard';
import { SpotifyHome } from '../home/SpotifyHome';
import { PlaylistArtwork } from '../common/PlaylistArtwork';

import {
  resolveSonoraAction,
  useSonoraHomeFeed,
  type SonoraHomeItem,
} from '../../services/sonoraHome';

import { useOpenStation } from '../../hooks/useOpenStation';

interface HomeSectionProps {
  palette: string[];
  likedTracks: Track[];
  topMixCandidatePool: Track[];
  libraryAlbumIds: Set<string>;
  allAlbumsCatalog: Array<{ id: string; title: string; artist: string; coverUrl?: string }>;
  logOpenPlaylist: (p: { id: string }) => void;
  openContextMenu: OpenContextMenu;
  checkIsSelected: (track: Track, index: number, listId: string) => boolean;
  handleTrackDragStart: (e: React.DragEvent, track: Track, trackList?: Track[], index?: number, listId?: string) => void;
  logTrackRowClick: (e: React.MouseEvent, tr: Track, list: Track[], index: number, listId?: string) => void;
  logInspectArtist: (target: string | Track | ArtistTarget, fallbackTrack?: Track) => void;
}

export const HomeSection: React.FC<HomeSectionProps> = ({
  palette,
  likedTracks,
  topMixCandidatePool,
  libraryAlbumIds,
  allAlbumsCatalog,
  logOpenPlaylist,
  openContextMenu,
  handleTrackDragStart,
  logTrackRowClick,
  logInspectArtist,
}) => {
  const { user } = useUser();
  const [spotifyHomeAvailable, setSpotifyHomeAvailable] = useState(false);
  const {
    recentlyPlayed,
    playlists,
    language,
    openCreatePlaylistModal,
    setCurrentView,
    openMix,
    openAlbumPage,
    playTrack,
  } = usePlayerStatic();
  const openStation = useOpenStation();

  // The liked-songs playlist is what every removed home section used as its "liked" source;
  // fall back to the prop when the playlist has not been assembled yet.
  const likedFromPlaylists = useMemo(() => {
    const likedSongs = playlists.find((p) => p.id === 'liked_songs');
    return [...(likedSongs?.customTracks || [])];
  }, [playlists]);

  const { feed, feeding, error, retry, setVisible } = useSonoraHomeFeed({
    recentlyPlayed,
    likedTracks: likedFromPlaylists.length > 0 ? likedFromPlaylists : likedTracks,
    playlists,
    candidatePool: topMixCandidatePool,
    libraryAlbumIds,
    allAlbums: allAlbumsCatalog,
    lastfmUsername: user.lastfmUsername,
    lastfmConnected: user.lastfmConnected,
  }, user.id);

  // The home page is kept alive and hidden with `display: none`, so neither mount/unmount nor
  // page visibility tells the feed whether it is on screen. A ResizeObserver on the section
  // root reports a 0×0 box while it is hidden, which is what drives `setVisible`.
  const homeRef = useRef<HTMLElement | null>(null);
  const [pageVisible, setPageVisible] = useState(true);
  useEffect(() => {
    const element = homeRef.current;
    if (!element) {
      return;
    }
    const update = () => setPageVisible(element.offsetWidth > 0 || element.offsetHeight > 0);
    update();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update);
      observer.observe(element);
    }
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);
  useEffect(() => {
    setVisible(pageVisible);
  }, [pageVisible, setVisible]);

  const [offline, setOffline] = useState<boolean>(
    () => typeof navigator !== 'undefined' && navigator.onLine === false
  );
  useEffect(() => {
    const goOnline = () => setOffline(false);
    const goOffline = () => setOffline(true);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const handleActivate = useCallback(
    (item: SonoraHomeItem) => {
      const action = resolveSonoraAction(item);
      switch (action.kind) {
        case 'track':
          playTrack(action.track);
          break;
        case 'openPlaylist':
          logOpenPlaylist(action.playlist);
          break;
        case 'openMix':
          openMix(action.mix);
          break;
        case 'openStation':
          openStation(action.station);
          break;
        case 'inspectArtist':
          logInspectArtist(action.artist);
          break;
        case 'openAlbum':
          openAlbumPage({
            id: action.album.albumId,
            artist: action.album.artist,
            album: action.album.title,
            name: action.album.title,
            coverUrl: action.album.coverUrl,
          });
          break;
      }
    },
    [playTrack, logOpenPlaylist, openMix, openStation, logInspectArtist, openAlbumPage]
  );

  const nothingToDraw = feed.sections.length === 0;
  const showFailure = !feeding && nothingToDraw && (offline || Boolean(error));

  return (
    <section ref={homeRef} className="flex flex-col gap-10 relative">
      <GettingStartedCard />
      {/* Quick Access Grid */}
      <div className="relative z-10 pt-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
          {playlists
            .filter((p) => p.id !== 'downloaded_tracks')
            .slice(0, 8)
            .map((p, i) => {
              return (
                <div
                  key={`${p.id}_${i}`}
                  onClick={() => logOpenPlaylist(p)}
                  onContextMenu={(e) => openContextMenu(e, 'playlist', p)}
                  className="group relative flex items-center gap-3 rounded-control overflow-hidden cursor-pointer transition-colors duration-200 shadow-sm border card-surface hover:bg-surface-hover border-line hover:border-ink-faint"
                  style={{ minHeight: '56px' }}
                >
                  {/* Left Thumbnail Artwork */}
                  <div className="w-14 h-14 shrink-0 relative overflow-hidden bg-surface-hover">
                    <PlaylistArtwork id={p.id} title={p.title} coverUrl={p.coverUrl} fallbackColor={palette[i % palette.length]} size="compact" />
                  </div>

                  {/* Playlist Title */}
                  <span
                    className={`text-sm font-semibold flex-1 truncate pe-3 ps-1 z-10 text-ink ${language === 'ar' ? 'font-text-ar' : 'font-text'}`}
                    title={language === 'ar' && p.titleAr ? p.titleAr : p.title}
                  >
                    {language === 'ar' && p.titleAr ? p.titleAr : p.title}
                  </span>
                </div>
              );
            })}
        </div>
      </div>

      <SpotifyHome
        key={JSON.stringify([user.username, user.spotifyConnected, user.spotifyUsername])}
        onAvailable={setSpotifyHomeAvailable}
        onInspectArtist={logInspectArtist}
      />

      {!spotifyHomeAvailable && (showFailure ? (
        /* Home failure — the Sonora single failure state: No connection the moment the
           network is gone, the reason the feed failed otherwise, plus the retry that starts
           the pauses between tries over. */
        <div
          role="alert"
          className="flex flex-col items-center justify-center gap-3 rounded-control card-surface px-6 py-10 text-center"
        >
          <SFSymbol
            name={offline ? 'antenna.radiowaves.left.and.right' : 'exclamationmark.triangle'}
            className="w-8 h-8 text-ink-faint"
          />
          <div className="space-y-1">
            <p className="text-base font-semibold text-ink">
              {offline
                ? language === 'ar'
                  ? 'لا يوجد اتصال'
                  : 'No connection'
                : language === 'ar'
                  ? 'تعذر تحميل الصفحة الرئيسية'
                  : 'Couldn’t load Home'}
            </p>
            <p className="text-sm text-ink-muted">
              {offline
                ? language === 'ar'
                  ? 'تحقق من اتصالك بالإنترنت ثم أعد المحاولة.'
                  : 'Check your internet connection and try again.'
                : error || (language === 'ar' ? 'تعذر تحميل هذا القسم' : 'Couldn’t load this section')}
            </p>
          </div>
          <button
            onClick={retry}
            className="mt-1 rounded-control bg-surface-hover px-4 py-2 text-sm font-medium transition-colors hover:opacity-80 text-ink"
          >
            {language === 'ar' ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      ) : (
        <SonoraShelves
          sections={feed.sections}
          pending={feeding && nothingToDraw}
          language={language}
          palette={palette}
          handleTrackDragStart={handleTrackDragStart}
          logTrackRowClick={logTrackRowClick}
          logOpenPlaylist={logOpenPlaylist}
          openContextMenu={openContextMenu}
          onActivate={handleActivate}
        />
      ))}

      {/* Personalized mixes (formerly the Made for You page) */}
      {!spotifyHomeAvailable && ((recentlyPlayed?.length || 0) > 0 || likedTracks.length > 0) ? (
        <>
          <TopMixesSection
            recentlyPlayed={recentlyPlayed}
            likedTracks={likedTracks}
            candidatePool={[...likedTracks, ...recentlyPlayed]}
            language={language}
          />
          <DailyMixesSection recentlyPlayed={recentlyPlayed} likedTracks={likedTracks} language={language} />
        </>
      ) : null}

      {/* Sadda Picks (team-curated artist playlists) close the page: the
          personal feed comes first, editorial picks are the "more to explore". */}
      <SaddaPicksSection
        language={language}
        onShowAll={() => setCurrentView('sada-picks')}
      />
    </section>
  );
};
