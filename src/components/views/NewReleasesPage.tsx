import React, { useState } from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { YTMusicService, YTMPlaylistItem } from '../../services/ytMusicService';
import { TauriBackendService } from '../../utils/tauriBackend';
import { getCatalogTopCharts, CatalogChartData, normalizeLastFmImageUrl } from '../../services/catalogService';
import { useCachedData } from '../../hooks/useCachedData';
import { CACHE_TTL } from '../../utils/dataCache';
import { SFSymbol } from '../icons/SFSymbol';
import { Art } from '../common/Art';
import { ReleaseTypeBadge } from '../common/ReleaseTypeBadge';
import { ArtistCard } from '../ArtistCard';
import { PlayButton } from '../PlayButton';
import { Button } from '@pikoloo/darwin-ui';
import { Track, ArtistAlbumItem } from '../../types';
import { createLogger } from '../../utils/logger';
import { isYtmPlaylistId, stripVlPrefix } from '../../utils/ytmIds';
import { mixGradientFor } from '../../utils/mixTones';

const log = createLogger('NewReleasesPage');

export const NewReleasesPage: React.FC = () => {
  const {
    language,
    playTrack,
    currentTrack,
    isPlaying,
    openAlbumPage,
    openMix,
    showToast,
    inspectAlbum,
    inspectArtist,
    openContextMenu,
  } = usePlayerStatic();

  const isRtl = language === 'ar';
  const [activeBannerIdx, setActiveBannerIdx] = useState(0);

  const { data: releaseData, isLoading: loading } = useCachedData(
    'ytmusic_new_releases_v2',
    () => YTMusicService.getNewReleases(),
    { ttlMs: CACHE_TTL.NEW_RELEASES }
  );

  const { data: charts } = useCachedData<CatalogChartData>(
    'catalog_top_charts_v2',
    getCatalogTopCharts,
    { ttlMs: CACHE_TTL.CHARTS }
  );

  const featured = releaseData?.featured || [];
  const albums = releaseData?.albums || [];
  const singles = releaseData?.singles || [];
  const topArtists = charts?.topArtists || [];
  const topAlbums = charts?.topAlbums || [];
  const playlists = releaseData?.playlists || [];
  const [resolvingPlId, setResolvingPlId] = useState<string | null>(null);

  const openYtmPlaylist = async (pl: YTMPlaylistItem) => {
    if (resolvingPlId) return;
    // Normalize once: shelf ids sometimes carry the VL browse prefix.
    const listId = stripVlPrefix(pl.id);
    setResolvingPlId(pl.id);
    try {
      const tracks = await TauriBackendService.resolveYouTubePlaylist(
        `https://music.youtube.com/playlist?list=${listId}`
      );
      if (!tracks || tracks.length === 0) {
        showToast(isRtl ? 'تعذر تحميل هذه القائمة' : 'Could not load this playlist', 'error');
        return;
      }
      openMix({
        id: `ytm_pl_${listId}`,
        title: pl.name,
        artistSeed: pl.artist,
        coverUrl: pl.coverUrl || tracks[0]?.coverUrl,
        bgGradient: mixGradientFor(pl.id),
        description: pl.artist ? `${pl.artist} • ${tracks.length} songs` : `${tracks.length} songs`,
        tracks,
      });
    } catch (err) {
      log.warn('Failed to resolve YTM playlist', err);
      showToast(isRtl ? 'تعذر تحميل هذه القائمة' : 'Could not load this playlist', 'error');
    } finally {
      setResolvingPlId(null);
    }
  };

  return (
    <div className="space-y-10 pb-20 animate-fade-in">
      {/* Page Header */}
      <div className="flex items-center justify-between border-b border-tint pb-4">
        <div>
          <h1 className="page-title font-special">
            {isRtl ? 'جديد' : 'New'}
          </h1>
        </div>
      </div>

      {loading ? (
        <div className="space-y-6">
          <div className="w-full h-72 rounded-2xl skeleton" />
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
            {[...Array(4)].map((_, i) => (
              <div key={i} className="aspect-square rounded-xl skeleton" />
            ))}
          </div>
        </div>
      ) : (
        <>
          {/* Featured Hero Banners */}
          {featured.length > 0 && (
            <div className="relative overflow-hidden rounded-2xl shadow-xl bg-neutral-900 border border-white/10 group">
              <div className="relative h-64 sm:h-80 w-full overflow-hidden">
                <Art
                  src={featured[activeBannerIdx]?.coverUrl}
                  alt={featured[activeBannerIdx]?.title}
                  className="w-full h-full object-cover blur-sm scale-105 opacity-40 transition-transform duration-700"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-neutral-950 via-neutral-950/60 to-transparent" />

                <div className="absolute inset-0 p-6 sm:p-10 flex flex-col justify-end">
                  <div className="flex items-end gap-6">
                    <div className="w-32 h-32 sm:w-44 sm:h-44 rounded-xl overflow-hidden shadow-2xl shrink-0 border border-white/20">
                      <Art
                        src={featured[activeBannerIdx]?.coverUrl}
                        alt={featured[activeBannerIdx]?.title}
                        className="w-full h-full object-cover"
                      />
                    </div>

                    <div className="space-y-2 flex-1 min-w-0 pb-1">
                      <span className="text-xs font-semibold text-primary">
                        {isRtl ? 'إصدار مميز' : 'Featured release'}
                      </span>
                      <h2 className="text-2xl sm:text-4xl font-semibold text-white truncate font-special">
                        {featured[activeBannerIdx]?.title}
                      </h2>
                      <p className="text-sm sm:text-base text-neutral-300 truncate">
                        {featured[activeBannerIdx]?.subtitle}
                      </p>

                      <div className="pt-2 flex items-center gap-3">
                        <Button
                          variant="primary"
                          size="default"
                          onClick={() => {
                            const fb = featured[activeBannerIdx];
                            if (!fb) return;
                            // Featured cards are usually albums, but a mislabelled
                            // playlist id must take the playlist path (with its
                            // error handling) instead of hanging the album page.
                            if (isYtmPlaylistId(fb.id)) {
                              void openYtmPlaylist({ id: fb.id, name: fb.title, artist: fb.artist, coverUrl: fb.coverUrl });
                              return;
                            }
                            openAlbumPage({ id: fb.id, artist: fb.artist, album: fb.title, coverUrl: fb.coverUrl });
                          }}
                          leftIcon={<SFSymbol name="play.fill" className="w-3.5 h-3.5" />}
                          className="rounded-full font-semibold text-xs"
                        >
                          <span>{isRtl ? 'استمع الآن' : 'Listen Now'}</span>
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Banner Pagination Dots */}
              {featured.length > 1 && (
                <div className="absolute top-4 right-4 flex items-center gap-1.5 z-20 bg-black/40 backdrop-blur-md px-3 py-1.5 rounded-full">
                  {featured.map((_, i) => (
                    <button
                      key={i}
                      onClick={() => setActiveBannerIdx(i)}
                      className={`w-2 h-2 rounded-full transition cursor-pointer ${activeBannerIdx === i ? 'w-5 bg-primary' : 'bg-white/40 hover:bg-white/70'
                        }`}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Hot New Singles / Songs */}
          {singles.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-semibold font-special text-ink">
                  {isRtl ? 'أحدث الأغاني' : 'Hot Singles'}
                </h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                {singles.slice(0, 12).map((tr, idx) => {
                  const isThisPlaying = isPlaying && currentTrack?.t === tr.t && currentTrack?.a === tr.a;

                  return (
                    <div
                      key={`new_release_${tr.id || ''}_${idx}`}
                      onClick={() => playTrack(tr, singles, idx)}
                      onContextMenu={(e) => openContextMenu(e, 'track', tr)}
                      className={`group flex items-center gap-3 p-2 rounded-xl transition cursor-pointer border border-transparent ${isThisPlaying
                          ? 'bg-neutral-200/80 dark:bg-tint-strong border-tint-strong'
                          : 'hover:bg-tint'
                        }`}
                    >
                      <div className="w-12 h-12 rounded-control overflow-hidden shrink-0 bg-surface-hover relative shadow-sm">
                        <Art
                          src={tr.coverUrl}
                          alt={tr.t}
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                          <SFSymbol
                            name={isThisPlaying ? 'pause.fill' : 'play.fill'}
                            className="w-5 h-5 text-white"
                          />
                        </div>
                      </div>

                      <div className="flex-1 min-w-0">
                        <p className={`font-semibold text-sm truncate ${isThisPlaying ? 'text-primary' : 'text-ink'}`}>
                          {tr.t}
                        </p>
                        <p className="text-xs text-ink-muted truncate">
                          <span
                            onClick={(e) => {
                              e.stopPropagation();
                              inspectArtist(tr);
                            }}
                            className="hover:underline hover:text-white cursor-pointer"
                          >
                            {tr.a}
                          </span>
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 pe-2">
                        <span className="text-xs font-numeral text-ink-muted">
                          {tr.d || '--:--'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Latest New Albums */}
          {albums.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-semibold font-special text-ink">
                  {isRtl ? 'أحدث الألبومات' : 'Latest Albums'}
                </h2>
              </div>

              <div className="media-grid">
                {albums.map((alb, idx) => (
                  <div
                    key={alb.id || idx}
                    onClick={() => {
                      // Same guard as featured: playlist-shaped ids resolve as
                      // playlists, never as albums.
                      if (isYtmPlaylistId(alb.id)) {
                        void openYtmPlaylist({ id: alb.id, name: alb.name, artist: alb.artist, coverUrl: alb.coverUrl });
                        return;
                      }
                      openAlbumPage({ id: alb.id, artist: alb.artist, album: alb.name, coverUrl: alb.coverUrl, releaseYear: alb.releaseYear, type: alb.type, trackCount: alb.trackCount });
                    }}
                    onContextMenu={(e) =>
                      openContextMenu(e, 'album', {
                        name: alb.name,
                        artist: alb.artist,
                        coverUrl: alb.coverUrl,
                        id: alb.id,
                      })
                    }
                    className="group flex flex-col space-y-2 cursor-pointer"
                  >
                    <div className="w-full aspect-square rounded-tile overflow-hidden bg-surface-hover shadow-md relative">
                      <Art
                        src={alb.coverUrl}
                        alt={alb.name}
                        className="w-full h-full object-cover"
                      />
                    </div>

                    <div className="space-y-0.5">
                      <p className="font-semibold text-sm truncate text-ink group-hover:text-primary transition-colors">
                        {alb.name}
                      </p>
                      <p className="text-xs text-ink-muted truncate">
                        {alb.artist}{' '}
                        <ReleaseTypeBadge type={(alb as { type?: string }).type} language={language} />
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Curated Playlists (YTM home shelves — own kind, never songs/albums) */}
          {playlists.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-semibold font-special text-ink">
                  {isRtl ? 'قوائم مختارة' : 'Featured Playlists'}
                </h2>
              </div>

              <div className="media-grid">
                {playlists.map((pl) => {
                  const resolving = resolvingPlId === pl.id;
                  return (
                    <div
                      key={pl.id}
                      onClick={() => openYtmPlaylist(pl)}
                      className="group flex flex-col space-y-2 cursor-pointer select-none"
                    >
                      <div className="w-full aspect-square rounded-tile overflow-hidden bg-surface-hover shadow-md relative">
                        <Art
                          src={pl.coverUrl}
                          alt={pl.name}
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                          {resolving ? (
                            <span className="w-6 h-6 rounded-full border-2 border-white/40 border-t-white animate-spin" />
                          ) : (
                            <SFSymbol name="play.fill" className="w-6 h-6 text-white" />
                          )}
                        </div>
                      </div>

                      <div className="space-y-0.5">
                        <p className="font-semibold text-sm truncate text-ink group-hover:text-primary transition-colors">
                          {pl.name}
                        </p>
                        <p className="text-xs text-ink-muted truncate">
                          {pl.artist || (isRtl ? 'قائمة تشغيل' : 'Playlist')}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Top Albums */}
          {topAlbums.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-semibold font-special text-ink">
                  {isRtl ? 'أبرز الألبومات' : 'Top Albums'}
                </h2>
              </div>

              <div className="media-grid">
                {topAlbums.slice(0, 12).map((alb, idx) => {
                  const cleanImg = normalizeLastFmImageUrl(alb.image);
                  return (
                    <div
                      key={idx}
                      onClick={() => inspectAlbum(alb.artist, alb.name)}
                      onContextMenu={(e) =>
                        openContextMenu(e, 'album', {
                          name: alb.name,
                          artist: alb.artist,
                          coverUrl: cleanImg,
                        })
                      }
                      className="group flex flex-col space-y-2 cursor-pointer select-none"
                    >
                      <div className="w-full aspect-square rounded-tile overflow-hidden bg-surface-hover shadow-md relative">
                        <Art
                          src={cleanImg}
                          artist={alb.artist}
                          album={alb.name}
                          alt={alb.name}
                          className="w-full h-full object-cover"
                        />
                      </div>

                      <div className="space-y-0.5">
                        <p className="font-semibold text-sm truncate text-ink group-hover:text-primary transition-colors">
                          {alb.name}
                        </p>
                        <p className="text-xs text-ink-muted truncate">
                          {alb.artist}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Top Artists */}
          {topArtists.length > 0 && (
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl sm:text-2xl font-semibold font-special text-ink">
                  {isRtl ? 'أبرز الفنانين' : 'Top Artists'}
                </h2>
              </div>

              <div className="media-grid">
                {topArtists.slice(0, 12).map((art, idx) => (
                  <ArtistCard
                    key={idx}
                    name={art.name}
                    imageUrl={art.image}
                    subtitle={art.listeners ? `${art.listeners.replace(/listeners/i, '').replace(/followers/i, '').trim()} ${isRtl ? 'مستمع شهرياً' : 'monthly listeners'}` : undefined}
                    onClick={() => inspectArtist({ name: art.name, avatar: art.image, listeners: art.listeners })}
                    language={language}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
