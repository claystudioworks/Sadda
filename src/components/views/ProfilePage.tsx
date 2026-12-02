import React, { useState, useEffect } from 'react';
import { useUser } from '../../context/UserContext';
import { usePlayerStatic } from '../../context/PlayerContext';
import {
  fetchLfmUserInfo,
  fetchLfmTopArtists,
  fetchLfmTopTracks,
  fetchLfmRecentTracks,
  LastfmUserProfile,
} from '../../services/lastfmService';
import { getFavoriteArtists, FavoriteArtist } from '../../services/favoriteArtists';
import { resolveTrackCover, normalizeLastFmImageUrl } from '../../services/catalogService';
import { EmptyState } from '../common/EmptyState';
import { Art } from '../common/Art';
import { UserAvatar } from '../common/UserAvatar';
import { StatCard } from '../common/StatCard';
import { ArtistCard } from '../ArtistCard';
import { Track } from '../../types';
import { createLogger } from '../../utils/logger';
import { TauriBackendService } from '../../utils/tauriBackend';
import { Button } from '@pikoloo/darwin-ui';
import { Tabs, TabsList, TabsTrigger } from '../ui/Tabs';
import { SFSymbol, SFSymbolName } from '../icons/SFSymbol';
import { albumTargetFromTrack } from '../../utils/trackArtists';
import { isRealArtistId } from '../../utils/identity';

const log = createLogger('ProfilePage');

function isUsableCover(url?: string): boolean {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase().trim();
  if (!lower) return false;
  if (
    lower.includes('2a96cbd8b46e442fc41c2b86b821562f') ||
    lower.includes('unsplash') ||
    lower.includes('placeholder') ||
    lower.includes('default_avatar') ||
    lower.includes('default-artist') ||
    lower.includes('default-cover')
  ) {
    return false;
  }
  return true;
}

const TrackCoverImage: React.FC<{
  coverUrl?: string;
  artist: string;
  title: string;
  album?: string;
}> = ({ coverUrl, artist, title, album }) => (
  <Art src={coverUrl} artist={artist} title={title} album={album} size={64} />
);

type TimePeriod = '1month' | '6month' | 'overall';
type ActiveTab = 'playlists' | 'top-artists' | 'top-tracks' | 'recent' | 'following';

export const ProfilePage: React.FC = () => {
  const { user } = useUser();
  const {
    setCurrentView,
    openArtistPage,
    inspectArtist,
    openAlbumPage,
    recentlyPlayed,
    playlists,
    openPlaylist,
    playTrack,
    currentTrack,
    isPlaying,
    language,
  } = usePlayerStatic();

  // Dynamic Last.fm / Local State
  const [lfmProfile, setLfmProfile] = useState<LastfmUserProfile | null>(null);
  const [lfmTopArtists, setLfmTopArtists] = useState<
    Array<{ id: string; name: string; playcount: number; imageUrl?: string }>
  >([]);
  const [lfmTopTracks, setLfmTopTracks] = useState<Track[]>([]);
  const [lfmRecentTracks, setLfmRecentTracks] = useState<Track[]>([]);
  const [localTopArtists, setLocalTopArtists] = useState<FavoriteArtist[]>([]);

  const [activeTab, setActiveTab] = useState<ActiveTab>('playlists');
  const [selectedPeriod, setSelectedPeriod] = useState<TimePeriod>('1month');
  const [isLoading, setIsLoading] = useState(true);

  const isLastfm = Boolean(user.lastfmConnected && user.lastfmUsername?.trim());
  const username = user.lastfmUsername?.trim() || user.username || 'user';

  // Fetch authentic real profile data
  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);

    if (isLastfm && username) {
      Promise.allSettled([
        fetchLfmUserInfo(username),
        fetchLfmTopArtists(username, selectedPeriod, 30),
        fetchLfmTopTracks(username, selectedPeriod, 25),
        fetchLfmRecentTracks(username, 30),
      ])
        .then(([infoRes, artistsRes, tracksRes, recentRes]) => {
          if (!isMounted) return;

          if (infoRes.status === 'fulfilled') {
            setLfmProfile(infoRes.value);
          }
          if (artistsRes.status === 'fulfilled') {
            setLfmTopArtists(artistsRes.value);
          }
          if (tracksRes.status === 'fulfilled') {
            setLfmTopTracks(tracksRes.value);
          }
          if (recentRes.status === 'fulfilled') {
            setLfmRecentTracks(recentRes.value);
          }
          setIsLoading(false);
        })
        .catch(() => {
          if (isMounted) setIsLoading(false);
        });
    } else {
      // Local profile stats
      getFavoriteArtists({ recentlyPlayed, count: 30 }).then((artists: FavoriteArtist[]) => {
        if (!isMounted) return;
        setLocalTopArtists(artists);
        setIsLoading(false);
      });
    }

    return () => {
      isMounted = false;
    };
  }, [isLastfm, username, selectedPeriod, recentlyPlayed, playlists]);

  const getInitials = () => {
    const target = user.displayName || user.username || 'User';
    return target.slice(0, 2).toUpperCase();
  };

  const followedList = user.followedArtists.filter((a) => a.followed);

  // Dynamic, authentic calculations (no fixed fake numbers!)
  const totalScrobbles = isLastfm
    ? lfmProfile?.playcount || 0
    : Math.max(recentlyPlayed.length, user.stats.totalPlays || 0);

  const uniqueArtistsCount = isLastfm
    ? lfmProfile?.artistCount || (lfmTopArtists.length > 0 ? lfmTopArtists.length : 0)
    : new Set(recentlyPlayed.map((t) => t.a.toLowerCase())).size + followedList.length;

  const totalAlbumsOrPlaylists = isLastfm
    ? lfmProfile?.albumCount || playlists.length
    : playlists.length;

  const displayedRecentTracks = isLastfm && lfmRecentTracks.length > 0 ? lfmRecentTracks : recentlyPlayed;

  return (
    <div
      className="w-full max-w-7xl mx-auto space-y-6 sm:space-y-8 select-none animate-fade-in pb-24 text-ink"
    >
      {/* Header Profile Banner */}
      <div
        className="flex flex-col sm:flex-row items-start sm:items-end gap-5 sm:gap-6 pb-6 border-b border-line"
      >
        <div className="relative shrink-0">
          <div
            className="w-24 h-24 sm:w-28 sm:h-28 rounded-full overflow-hidden shadow-lg border-2 flex items-center justify-center font-semibold text-2xl sm:text-3xl bg-surface border-line text-ink"
          >
            {lfmProfile?.avatar && !user.avatar ? (
              <Art
                src={lfmProfile.avatar}
                alt="Avatar"
                className="w-full h-full object-cover"
                size={128}
              />
            ) : user.avatar ? (
              <UserAvatar className="w-full h-full object-cover" />
            ) : (
              <span>{getInitials()}</span>
            )}
          </div>
        </div>

        <div className="space-y-1.5 flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span
              className="text-2xs font-semibold text-ink-muted"
            >
              {language === 'ar' ? 'الملف الشخصي' : 'Profile'}
            </span>
          </div>

          <h1
            className="apple-title-1 sm:text-4xl font-semibold tracking-tight truncate text-ink"
          >
            {lfmProfile?.realName || user.displayName || user.username || 'Music Listener'}
          </h1>

          <p
            className="text-xs sm:text-sm flex flex-wrap items-center gap-2 pt-0.5 font-normal text-ink-muted"
          >
            <span>@{user.username || username}</span>
            {lfmProfile?.registeredDate && (
              <>
                <span>•</span>
                <span>
                  {language === 'ar'
                    ? `عضو منذ ${lfmProfile.registeredDate}`
                    : `Member since ${lfmProfile.registeredDate}`}
                </span>
              </>
            )}
            {lfmProfile?.country && (
              <>
                <span>•</span>
                <span>{lfmProfile.country}</span>
              </>
            )}
          </p>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={() => setCurrentView('settings')}
          className="shrink-0"
        >
          {language === 'ar' ? 'تعديل الملف' : 'Edit profile'}
        </Button>
      </div>

      {/* Dynamic Live Stats Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Stat 1: Total Plays / Scrobbles */}
        <StatCard
          label={language === 'ar' ? 'إجمالي الاستماع' : isLastfm ? 'Scrobbles' : 'Total Plays'}
          value={totalScrobbles.toLocaleString('en-US')}
          description={isLastfm
            ? (language === 'ar' ? 'إجمالي الاستماعات' : 'All-time scrobbles')
            : (language === 'ar' ? 'استماعات الجلسة الحالية' : 'Plays in current session')}
        />

        {/* Stat 2: Artists */}
        <StatCard
          label={language === 'ar' ? 'الفنانون' : 'Artists'}
          value={uniqueArtistsCount.toLocaleString('en-US')}
          description={isLastfm
            ? (language === 'ar' ? 'فنانون فريدون مسجلون' : 'Unique artists scrobbled')
            : (language === 'ar' ? 'فنانون تم استكشافهم' : 'Explored artists')}
        />

        {/* Stat 3: Albums / Playlists */}
        <StatCard
          label={language === 'ar' ? (isLastfm ? 'الألبومات' : 'قوائم التشغيل') : isLastfm ? 'Albums' : 'Playlists'}
          value={totalAlbumsOrPlaylists.toLocaleString('en-US')}
          description={isLastfm
            ? (language === 'ar' ? 'ألبومات مسجلة' : 'Distinct albums logged')
            : (language === 'ar' ? 'أُنشئت في المكتبة' : 'Created in library')}
        />

        {/* Stat 4: Following */}
        <StatCard
          label={language === 'ar' ? 'المُتابَعون' : 'Following'}
          value={followedList.length.toLocaleString('en-US')}
          description={language === 'ar' ? 'فنانين تتابعهم في صدى' : 'Artists followed in app'}
        />
      </div>

      {/* Navigation Tabs Bar & Time Period Controls */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-line"
      >
        {/* Main Tab Segmented Control */}
        <div role="region" aria-label="Profile stats tabs" tabIndex={0} className="max-w-full overflow-x-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 rounded">
          <Tabs value={activeTab} onValueChange={(val) => setActiveTab(val as ActiveTab)} glass>
            <TabsList className="h-9 p-1">
              {[
                { id: 'playlists', label: language === 'ar' ? 'قوائم التشغيل' : 'Playlists', icon: 'music.note.list' as SFSymbolName },
                { id: 'top-artists', label: language === 'ar' ? 'أفضل الفنانين' : 'Top Artists', icon: 'star.fill' as SFSymbolName },
                { id: 'top-tracks', label: language === 'ar' ? 'أفضل الأغاني' : 'Top Tracks', icon: 'music.note' as SFSymbolName },
                { id: 'recent', label: language === 'ar' ? 'النشاط الأخير' : 'Recent Activity', icon: 'clock.fill' as SFSymbolName },
                { id: 'following', label: `${language === 'ar' ? 'المُتابَعون' : 'Following'} (${followedList.length})`, icon: 'person.2.fill' as SFSymbolName },
              ].map((tab) => (
                <TabsTrigger key={tab.id} value={tab.id} icon={<SFSymbol name={tab.icon} className="w-3.5 h-3.5" />} className="text-xs px-3 py-1">
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        </div>

        {/* Period Filter Segmented Control (only for Top Stats on Last.fm) */}
        {(activeTab === 'top-artists' || activeTab === 'top-tracks') && isLastfm && (
          <div className="shrink-0">
            <Tabs value={selectedPeriod} onValueChange={(val) => setSelectedPeriod(val as TimePeriod)} glass>
              <TabsList className="h-9 p-1">
                {[
                  { id: '1month', label: language === 'ar' ? 'آخر 30 يوم' : 'Last 30 Days' },
                  { id: '6month', label: language === 'ar' ? 'آخر 6 أشهر' : 'Last 6 Months' },
                  { id: 'overall', label: language === 'ar' ? 'كل الأوقات' : 'All Time' },
                ].map((p) => (
                  <TabsTrigger key={p.id} value={p.id} className="text-xs px-3 py-1">
                    {p.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
        )}
      </div>

      {/* Main Tab Content View — the panel the selected tab points at. */}
      <div id={`tabpanel-${activeTab}`} role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
      {activeTab === 'playlists' ? (
        <div className="grid grid-cols-2 min-[460px]:grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-4">
          {playlists.filter((playlist) => !playlist.isFolder).map((playlist) => (
            <button
              key={playlist.id}
              type="button"
              onClick={() => openPlaylist(playlist.id)}
              className="text-start ak-frame ak-frame-2xl/2 hover:bg-surface-hover transition-colors cursor-pointer min-w-0"
            >
              <div className="aspect-square rounded-xl overflow-hidden bg-surface-hover mb-2">
                <Art src={playlist.coverUrl || playlist.customTracks?.[0]?.coverUrl} title={playlist.title} alt="" className="w-full h-full object-cover" />
              </div>
              <p className="text-sm font-semibold text-ink truncate">{playlist.title}</p>
            </button>
          ))}
          {playlists.every((playlist) => playlist.isFolder) && (
            <p className="col-span-full text-sm text-ink-muted">{language === 'ar' ? 'لا توجد قوائم تشغيل بعد.' : 'No playlists yet.'}</p>
          )}
        </div>
      ) : isLoading ? (
        <div className="profile-media-grid">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((i) => (
            <div
              key={i}
              className="sm:ak-frame-p-2.5 ak-frame ak-frame-2xl/2 flex flex-col"
            >
              <div
                className="w-full aspect-square rounded-xl sm:rounded-2xl mb-2.5 shadow-sm skeleton"
              />
              <div
                className="h-3.5 w-3/4 rounded-full mb-1.5 skeleton"
              />
              <div
                className="h-2.5 w-1/2 rounded-full skeleton"
              />
            </div>
          ))}
        </div>
      ) : activeTab === 'top-artists' ? (
        /* 1. TOP ARTISTS TAB */
        <div>
          {isLastfm && lfmTopArtists.length > 0 ? (
            <div className="profile-media-grid">
              {lfmTopArtists.map((art, idx) => (
                <ArtistCard
                  key={art.id || `${art.name}_${idx}`}
                  name={art.name}
                  imageUrl={art.imageUrl}
                  subtitle={
                    language === 'ar'
                      ? `${art.playcount.toLocaleString('en-US')} استماع`
                      : `${art.playcount.toLocaleString('en-US')} scrobbles`
                  }
                  id={art.id}
                  onClick={() => openArtistPage({ id: art.id, name: art.name, avatar: art.imageUrl })}
                  language={language}
                />
              ))}
            </div>
          ) : localTopArtists.length > 0 ? (
            <div className="profile-media-grid">
              {localTopArtists.map((art, idx) => (
                <ArtistCard
                  key={art.id || `${art.name}_${idx}`}
                  name={art.name}
                  imageUrl={art.imageUrl}
                  subtitle={
                    language === 'ar'
                      ? `${Number(art.playCount || 0).toLocaleString('en-US')} تشغيل`
                      : `${Number(art.playCount || 0).toLocaleString('en-US')} plays`
                  }
                  id={art.id}
                  onClick={() => openArtistPage({ id: art.id, name: art.name, avatar: art.imageUrl })}
                  language={language}
                />
              ))}
            </div>
          ) : (
            <EmptyState icon="music.mic" title={language === 'ar' ? 'لا يوجد فنانون مفضلون بعد.' : 'No top artists recorded yet.'} message={language === 'ar' ? 'استمع إلى الموسيقى لإنشاء إحصائياتك الشخصية.' : 'Start listening to music to build your real-time top artists.'} />
          )}
        </div>
      ) : activeTab === 'top-tracks' ? (
        /* 2. TOP TRACKS TAB */
        <div>
          {isLastfm && lfmTopTracks.length > 0 ? (
            <div className="space-y-1">
              {lfmTopTracks.map((track, idx) => {
                const isThisTrackPlaying =
                  isPlaying && currentTrack?.t === track.t && currentTrack?.a === track.a;

                return (
                  <div
                    key={track.id || idx}
                    onDoubleClick={() => playTrack(track, lfmTopTracks, idx)}
                    className={`group flex items-center justify-between px-3.5 py-2.5 sm:px-4 sm:py-3 rounded-xl transition-colors cursor-pointer ${isThisTrackPlaying ? 'bg-surface-active' : ''}`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0 flex-1">
                      {/* Rank Index */}
                      <div className="w-6 text-center shrink-0">
                        <span
                          className={`text-xs sm:text-sm font-semibold font-numeral ${isThisTrackPlaying ? 'text-primary' : 'text-ink-faint'}`}
                        >
                          {idx + 1}
                        </span>
                      </div>

                      {/* Track Thumbnail */}
                      <div
                        className="w-10 h-10 rounded-control overflow-hidden shrink-0 shadow-sm border bg-surface border-line"
                      >
                        <TrackCoverImage
                          coverUrl={track.coverUrl}
                          artist={track.a}
                          title={track.t}
                          album={track.album}
                        />
                      </div>

                      {/* Title & Artist */}
                      <div className="min-w-0 flex-1 pe-4">
                        <p
                          className={`font-semibold text-xs sm:text-sm truncate ${isThisTrackPlaying ? 'text-primary' : 'text-ink'}`}
                        >
                          {track.t}
                        </p>
                        <p
                          className="text-xs truncate mt-0.5 text-ink-muted"
                        >
                          <span
                            onClick={(e) => {
                              e.stopPropagation();
                              inspectArtist(track);
                            }}
                            className="hover:underline cursor-pointer"
                          >
                            {track.a}
                          </span>
                          {track.album && (
                            <>
                              {' • '}
                              <span
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openAlbumPage(albumTargetFromTrack(track));
                                }}
                                className="hover:underline cursor-pointer"
                              >
                                {track.album}
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    {/* Scrobbles Count */}
                    <div
                      className="text-xs font-numeral pe-2 shrink-0 text-ink-muted"
                    >
                      {track.playedAt}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState icon="music.note" title={language === 'ar' ? 'لا توجد أغاني مفضلة مسجلة بعد.' : 'No top tracks logged yet.'} />
          )}
        </div>
      ) : activeTab === 'recent' ? (
        /* 3. RECENT ACTIVITY TAB */
        <div>
          {displayedRecentTracks.length > 0 ? (
            <div className="space-y-1">
              {displayedRecentTracks.map((track, i) => {
                const isThisTrackPlaying =
                  isPlaying && currentTrack?.t === track.t && currentTrack?.a === track.a;

                return (
                  <div
                    key={`${track.id || track.t}_${i}`}
                    onDoubleClick={() => playTrack(track, displayedRecentTracks, i)}
                    className={`group flex items-center justify-between px-3.5 py-2.5 sm:px-4 sm:py-3 rounded-xl transition-colors cursor-pointer ${isThisTrackPlaying ? 'bg-surface-active' : ''}`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0 flex-1">
                      {/* Rank Index */}
                      <div className="w-6 text-center shrink-0">
                        <span
                          className={`text-xs sm:text-sm font-semibold font-numeral ${isThisTrackPlaying ? 'text-primary' : 'text-ink-faint'}`}
                        >
                          {i + 1}
                        </span>
                      </div>

                      {/* Cover Artwork */}
                      <div
                        className="w-10 h-10 rounded-control overflow-hidden shrink-0 shadow-sm border bg-surface border-line"
                      >
                        <TrackCoverImage
                          coverUrl={track.coverUrl}
                          artist={track.a}
                          title={track.t}
                          album={track.album}
                        />
                      </div>

                      {/* Title & Artist & Album */}
                      <div className="min-w-0 flex-1 pe-4">
                        <p
                          className={`font-semibold text-xs sm:text-sm truncate ${isThisTrackPlaying ? 'text-primary' : 'text-ink'}`}
                        >
                          {track.t}
                        </p>
                        <p
                          className="text-xs truncate mt-0.5 text-ink-muted"
                        >
                          <span
                            onClick={(e) => {
                              e.stopPropagation();
                              inspectArtist(track);
                            }}
                            className="hover:underline cursor-pointer"
                          >
                            {track.a}
                          </span>
                          {track.album && (
                            <>
                              {' • '}
                              <span
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openAlbumPage(albumTargetFromTrack(track));
                                }}
                                className="hover:underline cursor-pointer"
                              >
                                {track.album}
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    {/* Timestamp & Duration */}
                    <div
                      className="flex items-center gap-4 shrink-0 text-xs font-numeral text-ink-muted"
                    >
                      <span>{track.playedAt || (language === 'ar' ? 'مؤخراً' : 'Recently')}</span>
                      <span className="w-12 text-end">{track.d || '--:--'}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState icon="clock" title={language === 'ar' ? 'لا يوجد نشاط استماع مؤخراً.' : 'No recent listening activity recorded.'} />
          )}
        </div>
      ) : (
        /* 4. FOLLOWING TAB */
        <div>
          {followedList.length > 0 ? (
            <div className="profile-media-grid">
              {followedList.map((art) => (
                <ArtistCard
                  key={art.id || art.name}
                  name={art.name}
                  imageUrl={art.avatarUrl}
                  subtitle={art.subscribers || art.genre || (language === 'ar' ? 'فنان متابع' : 'Following')}
                  id={art.channelId || (isRealArtistId(art.id) ? art.id : undefined)}
                  onClick={() => openArtistPage({ id: art.channelId || (isRealArtistId(art.id) ? art.id : undefined), name: art.name, avatar: art.avatarUrl })}
                  language={language}
                />
              ))}
            </div>
          ) : (
            <EmptyState icon="person.2.fill" title={language === 'ar' ? 'لا تتابع أي فنانين حالياً.' : 'You are not following any artists yet.'} message={language === 'ar' ? 'انقر فوق زر "متابعة" في صفحة أي فنان لمتابعته هنا.' : 'Click the "Follow" button on any artist page to follow them.'} />
          )}
        </div>
      )}
      </div>
    </div>
  );
};
