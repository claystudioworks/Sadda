import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useDebouncedValue } from '../../hooks/useDebouncedValue';
import { useUser } from '../../context/UserContext';
import { accountQueryKey } from '../../services/queryClient';
import { motion } from 'framer-motion';
import { usePlayerStatic } from '../../context/PlayerContext';
import { TauriBackendService } from '../../utils/tauriBackend';
import { PodcastShow, PodcastEpisode, Track, SearchAlbum } from '../../types';
import { SFSymbol } from '../icons/SFSymbol';
import { EmptyState } from '../common/EmptyState';
import { Art } from '../common/Art';
import { SearchInput } from '../common/SearchInput';
import { PodcastShowCard } from '../common/PodcastShowCard';
import { Button } from '@pikoloo/darwin-ui';

export const PodcastsPage: React.FC = () => {
  const { language, playTrack, currentTrack, isPlaying, showToast, openArtistPage, openAlbumPage } = usePlayerStatic();
  const { user } = useUser();
  const isRtl = language === 'ar';

  const [searchQuery, setSearchQuery] = useState('');
  const needle = searchQuery.trim();
  const debounced = useDebouncedValue(needle, 250);
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [showPreview, setShowPreview] = useState<PodcastShow | null>(null);

  const { data: homeData, isLoading: loading } = useQuery({
    queryKey: ['podcasts', 'home'], queryFn: () => TauriBackendService.fetchPodcastsHome(),
  });
  const search = useQuery({
    queryKey: accountQueryKey(user.id, 'podcasts', 'search', debounced),
    queryFn: () => TauriBackendService.searchUnified(debounced),
    enabled: !!needle && needle === debounced,
    gcTime: 60_000,
  });
  const unified = needle === debounced ? search.data : null;
  const albums = unified?.albums ?? [];
  const shows = albums.filter((album) => album.release_type === 'Podcast' || album.id?.startsWith('MPSP') ||
    album.name.toLowerCase().includes('podcast') || album.name.includes('بودكاست'));
  const searchResults = { shows: shows.length ? shows : albums, episodes: unified?.tracks ?? [], creators: unified?.artists ?? [] };
  const isSearchingOnline = !!needle && (needle !== debounced || search.isLoading);

  const { data: fullShow, isLoading: loadingShow } = useQuery({
    queryKey: ['podcasts', 'show', showPreview?.id],
    queryFn: () => TauriBackendService.fetchPodcastShow(showPreview?.id || ''),
    enabled: !!showPreview?.id,
  });
  const selectedShow = fullShow && showPreview ? {
    ...fullShow, coverUrl: fullShow.coverUrl || showPreview.coverUrl, author: fullShow.author || showPreview.author,
  } : showPreview;

  const handleOpenShow = (show: PodcastShow | SearchAlbum) => {
    setShowPreview({
      id: show.id || '',
      title: 'name' in show ? show.name : show.title,
      author: ('artist' in show ? show.artist : ('author' in show ? show.author : '')) || '',
      coverUrl: ('cover_url' in show ? show.cover_url : ('coverUrl' in show ? show.coverUrl : '')) || '',
      episodes: [],
    });
  };

  const handlePlayEpisode = (ep: PodcastEpisode | Track, episodeList: (PodcastEpisode | Track)[] = []) => {
    const epTitle = 't' in ep ? ep.t : ep.title;
    const epAuthor = 'a' in ep ? ep.a : ep.author;
    const epDurStr = 'd' in ep ? ep.d : (ep as PodcastEpisode).durationStr;
    const epDurSec = ep.durationSec;
    const epCover = ep.coverUrl || selectedShow?.coverUrl;

    const track: Track = {
      id: ep.id,
      t: epTitle,
      a: epAuthor || selectedShow?.author || 'Podcast',
      d: epDurStr || '--:--',
      album: selectedShow?.title || ('album' in ep ? ep.album : 'Podcast'),
      durationSec: epDurSec,
      coverUrl: epCover,
      audioUrl: ep.audioUrl,
    };

    const queueTracks: Track[] = episodeList.length > 0
      ? episodeList.map((item) => ({
          id: item.id,
          t: 't' in item ? item.t : item.title,
          a: ('a' in item ? item.a : item.author) || selectedShow?.author || 'Podcast',
          d: ('d' in item ? item.d : (item as PodcastEpisode).durationStr) || '--:--',
          album: selectedShow?.title || ('album' in item ? item.album : 'Podcast'),
          durationSec: item.durationSec,
          coverUrl: item.coverUrl || selectedShow?.coverUrl,
          audioUrl: item.audioUrl,
        }))
      : [track];

    const idx = queueTracks.findIndex((t) => t.id === track.id);
    playTrack(track, queueTracks, idx >= 0 ? idx : 0);
    showToast(
      isRtl ? `جاري تشغيل: ${epTitle}` : `Playing episode: ${epTitle}`,
      'info'
    );
  };

  const featuredShows = homeData?.featuredShows || [];
  const topEpisodes = homeData?.topEpisodes || [];
  const categories = homeData?.categories || [];

  const displayedShows = selectedCategory === 'all'
    ? featuredShows
    : categories.find((c) => c.id === selectedCategory)?.shows || [];

  const isSearching = searchQuery.trim().length > 0;

  return (
    <div className="space-y-10 pb-20 animate-fade-in select-none">
      {/* Page Header */}
      <div className="page-heading-row">
        <div className="flex items-center gap-4">
          {selectedShow ? (
            <Button.Icon
              variant="secondary"
              size="sm"
              aria-label={isRtl ? 'رجوع' : 'Back'}
              onClick={() => setShowPreview(null)}
              className="shrink-0"
            >
              <SFSymbol name={isRtl ? 'chevron.right' : 'chevron.left'} className="w-5 h-5" />
            </Button.Icon>
          ) : null}
          <div>
            <h1 className="page-title font-special">
              {selectedShow ? selectedShow.title : (isRtl ? 'البودكاست' : 'Podcasts')}
            </h1>
            {selectedShow?.author && (
              <p className="text-sm text-ink-muted mt-1">{selectedShow.author}</p>
            )}
          </div>
        </div>

        {!selectedShow && (
          <div className="w-full sm:w-80">
            <SearchInput
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={isRtl ? 'البحث في برامج وحلقات البودكاست...' : 'Search podcasts'}
              onClear={() => setSearchQuery('')}
            />
          </div>
        )}
      </div>

      {loading ? (
        <div className="space-y-8">
          <div className="w-full h-64 rounded-2xl skeleton" />
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-4">
            {Array.from({ length: 10 }).map((_, i) => (
              <div key={i} className="aspect-square rounded-2xl skeleton" />
            ))}
          </div>
        </div>
      ) : selectedShow ? (
        /* Show Detail View */
        <div className="flex flex-col gap-8 animate-fade-in">
          <div className="flex flex-col md:flex-row gap-6 items-start bg-tint ak-frame ak-frame-2xl/6 ak-frame-border border-tint">
            <Art
              src={selectedShow.coverUrl}
              alt={selectedShow.title}
              className="w-44 h-44 rounded-2xl object-cover shadow-2xl shrink-0"
            />
            <div className="space-y-3 flex-1">
              <span className="text-xs font-semibold text-primary px-2.5 py-1 rounded-full bg-primary/10">
                {isRtl ? 'برنامج بودكاست' : 'Podcast'}
              </span>
              <h2 className="text-2xl sm:text-3xl font-semibold text-ink">
                {selectedShow.title}
              </h2>
              <p className="text-sm font-medium text-ink-muted">
                {selectedShow.author} {selectedShow.episodeCount ? `• ${selectedShow.episodeCount} ${isRtl ? 'حلقة' : 'episodes'}` : ''}
              </p>
              {selectedShow.description && (
                <p className="text-xs text-ink-muted line-clamp-3 max-w-3xl leading-relaxed">
                  {selectedShow.description}
                </p>
              )}
              {selectedShow.episodes.length > 0 && (
                <Button
                  variant="primary"
                  onClick={() => handlePlayEpisode(selectedShow.episodes[0], selectedShow.episodes)}
                  className="mt-2 flex items-center gap-2"
                >
                  <SFSymbol name="play.fill" className="w-4 h-4" />
                  <span>{isRtl ? 'تشغيل أحدث حلقة' : 'Play Latest Episode'}</span>
                </Button>
              )}
            </div>
          </div>

          {/* Episode List */}
          <div className="space-y-3">
            <h3 className="text-xl font-semibold text-ink">
              {isRtl ? 'جميع الحلقات' : 'All Episodes'}
            </h3>
            {loadingShow ? (
              <div className="space-y-2">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="h-16 rounded-xl skeleton" />
                ))}
              </div>
            ) : selectedShow.episodes.length === 0 ? (
              <p className="text-ink-muted text-sm">{isRtl ? 'لا توجد حلقات متاحة' : 'No episodes available'}</p>
            ) : (
              <div className="divide-y divide-white/5">
                {selectedShow.episodes.map((ep, idx) => {
                  const isCurrent = currentTrack?.id === ep.id;
                  return (
                    <div
                      key={ep.id || idx}
                      onClick={() => handlePlayEpisode(ep, selectedShow.episodes)}
                      className={cn(
                        "flex items-center justify-between ak-frame ak-frame-2xl/3.5 hover:bg-tint cursor-pointer transition-colors group",
                        isCurrent && "bg-tint-strong"
                      )}
                    >
                      <div className="flex items-center gap-4 min-w-0 flex-1">
                        <span className="text-xs font-mono text-ink-muted w-6 text-center shrink-0">
                          {idx + 1}
                        </span>
                        <Art
                          src={ep.coverUrl || selectedShow.coverUrl}
                          alt={ep.title}
                          fallbackLetter="P"
                          className="w-12 h-12 rounded-xl object-cover shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <p className={cn("text-sm font-semibold truncate", isCurrent ? "text-primary" : "text-ink")}>
                            {ep.title}
                          </p>
                          <p className="text-xs text-ink-muted truncate mt-0.5">
                            {ep.publishedDate || ep.author || selectedShow.title}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 ms-4">
                        <span className="text-xs text-ink-muted font-mono">
                          {ep.durationStr}
                        </span>
                        <button
                          type="button"
                          className="w-8 h-8 rounded-full bg-tint-strong text-ink group-hover:bg-primary group-hover:text-white flex items-center justify-center transition opacity-0 group-hover:opacity-100"
                        >
                          <SFSymbol name={isCurrent && isPlaying ? "pause.fill" : "play.fill"} className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : isSearching ? (
        /* Search Results View */
        <div className="space-y-10 animate-fade-in">
          {isSearchingOnline && (
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <div className="w-3 h-3 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span>{isRtl ? 'جاري البحث في يوتيوب ميوزك...' : 'Searching YouTube Music...'}</span>
            </div>
          )}

          {/* Matching Shows */}
          {searchResults.shows.length > 0 && (
            <div className="space-y-4">
              <h2 className="text-xl font-semibold text-ink">
                {isRtl ? 'برامج البودكاست المطابقة' : 'Matching Podcast Shows'}
              </h2>
              <div className="media-grid-5">
                {searchResults.shows.map((show) => (
                  <PodcastShowCard key={show.id} title={show.name} subtitle={show.artist} coverUrl={show.cover_url} onClick={() => handleOpenShow(show)} />
                ))}
              </div>
            </div>
          )}

          {/* Matching Episodes */}
          {searchResults.episodes.length > 0 && (
            <div className="space-y-4">
              <h2 className="text-xl font-semibold text-ink">
                {isRtl ? 'الحلقات' : 'Episodes'}
              </h2>
              <div className="divide-y divide-white/5">
                {searchResults.episodes.map((ep, idx) => {
                  const isCurrent = currentTrack?.id === ep.id;
                  return (
                    <div
                      key={ep.id || idx}
                      onClick={() => handlePlayEpisode(ep, searchResults.episodes)}
                      className={cn(
                        "flex items-center justify-between ak-frame ak-frame-2xl/3 hover:bg-tint cursor-pointer transition-colors group",
                        isCurrent && "bg-tint-strong"
                      )}
                    >
                      <div className="flex items-center gap-4 min-w-0 flex-1">
                        <span className="text-xs font-mono text-ink-muted w-6 text-center shrink-0">
                          {idx + 1}
                        </span>
                        <Art
                          src={ep.coverUrl || ''}
                          alt={ep.t}
                          fallbackLetter="P"
                          className="w-12 h-12 rounded-xl object-cover shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <p className={cn("text-sm font-semibold truncate", isCurrent ? "text-primary" : "text-ink")}>
                            {ep.t}
                          </p>
                          <p className="text-xs text-ink-muted truncate mt-0.5">
                            {ep.a} {ep.album ? `• ${ep.album}` : ''}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0 ms-4">
                        <span className="text-xs text-ink-muted font-mono">
                          {ep.d}
                        </span>
                        <button
                          type="button"
                          className="w-8 h-8 rounded-full bg-tint-strong text-ink group-hover:bg-primary group-hover:text-white flex items-center justify-center transition opacity-0 group-hover:opacity-100"
                        >
                          <SFSymbol name={isCurrent && isPlaying ? "pause.fill" : "play.fill"} className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {!isSearchingOnline && searchResults.shows.length === 0 && searchResults.episodes.length === 0 && (
            <EmptyState icon="magnifyingglass" title={isRtl ? 'لم يتم العثور على نتائج' : 'No podcast results found'} message={isRtl ? 'جرب البحث بكلمات أخرى مثل اسم البرنامج أو المقدم' : 'Try searching with different keywords'} />
          )}
        </div>
      ) : (
        /* Directory Home View */
        <div className="space-y-12">
          {/* Featured Shows Carousel */}
          {featuredShows.length > 0 && (
            <div className="space-y-4">
              <h2 className="text-xl sm:text-2xl font-semibold text-ink">
                {isRtl ? 'البرامج المميزة والشائعة' : 'Featured & Popular Shows'}
              </h2>
              <div className="media-grid-5 sm:gap-6">
                {featuredShows.slice(0, 10).map((show) => (
                  <PodcastShowCard key={show.id} title={show.title} subtitle={show.author} coverUrl={show.coverUrl} onClick={() => handleOpenShow(show)} />
                ))}
              </div>
            </div>
          )}

          {/* Top Episodes Shelf */}
          {topEpisodes.length > 0 && (
            <div className="space-y-4">
              <h2 className="text-xl sm:text-2xl font-semibold text-ink">
                {isRtl ? 'حلقات مقترحة لك' : 'Episodes for You'}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {topEpisodes.slice(0, 9).map((ep) => {
                  const isCurrent = currentTrack?.id === ep.id;
                  return (
                    <div
                      key={ep.id}
                      onClick={() => handlePlayEpisode(ep, topEpisodes)}
                      className={cn(
                        "flex items-center gap-3.5 ak-frame ak-frame-2xl/3 bg-tint hover:bg-tint-strong transition-colors cursor-pointer ak-frame-border border-tint group",
                        isCurrent && "bg-tint-strong"
                      )}
                    >
                      <Art
                        src={ep.coverUrl || ''}
                        alt={ep.title}
                        className="w-14 h-14 rounded-xl object-cover shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <p className={cn("text-sm font-semibold truncate", isCurrent ? "text-primary" : "text-ink")}>
                          {ep.title}
                        </p>
                        <p className="text-xs text-ink-muted truncate mt-0.5">
                          {ep.author} • {ep.durationStr}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="w-8 h-8 rounded-full bg-tint-strong text-ink group-hover:bg-primary group-hover:text-white flex items-center justify-center shrink-0 transition-colors"
                      >
                        <SFSymbol name={isCurrent && isPlaying ? "pause.fill" : "play.fill"} className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Category Sections */}
          {categories.map((cat) => (
            <div key={cat.id} className="space-y-4">
              <h2 className="text-xl sm:text-2xl font-semibold text-ink">
                {cat.title}
              </h2>
              <div className="media-grid-5">
                {cat.shows.slice(0, 10).map((show) => (
                  <PodcastShowCard key={show.id} title={show.title} subtitle={show.author} coverUrl={show.coverUrl} onClick={() => handleOpenShow(show)} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

function cn(...classes: (string | boolean | undefined | null)[]) {
  return classes.filter(Boolean).join(' ');
}
