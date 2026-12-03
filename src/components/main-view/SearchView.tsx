import { SpotifyFilteredSearch } from './SpotifyFilteredSearch';
import { matchesCatalogFilters, parseCatalogQuery } from '../../utils/catalogSearchQuery';
import { cachedLyricMatches, lyricTrackKey } from '../../services/lyrics/store';
import { PlaylistSearch } from './PlaylistSearch';
import { parseSpotifyBrowseLink } from '../../utils/spotifyBrowse';
import { isTauriEnvironment } from '../../utils/tauriBackend';
import { SpotifyPlaylistLink, SpotifyProfilePanel } from './SpotifyBrowse';
import React, { useState, useEffect, useRef, useMemo } from 'react';

import { usePlayerStatic } from '../../context/PlayerContext';

import { Track, Playlist, SearchStreamOption } from '../../types';
import { CatalogAlbumItem } from '../../services/catalogService';

import type { SharedPlaylistResult } from '../../services/saddaCloud';

import { createLogger } from '../../utils/logger';

import { getTrackSource, getSourceBadgeLabel } from '../../utils/trackSource';

import { computeTrustScore, normalizeArabicText } from '../../utils/artistResolver';

import { PlayButton } from '../PlayButton';

import { SFSymbol } from '../icons/SFSymbol';

import { Art } from '../common/Art';

import { Button } from '@pikoloo/darwin-ui';

import { TrackRow } from '../TrackRow';

import { useSelection } from '../../context/SelectionContext';

import { useMainViewActions, formatArtistListeners, renderHighlighted } from './viewHelpers';
import { TrackThumbnail } from './TrackThumbnail';

const log = createLogger('SearchView');

interface SearchViewProps {
  setAddingTrack: React.Dispatch<React.SetStateAction<Track | null>>;
}

export const SearchView: React.FC<SearchViewProps> = ({ setAddingTrack }) => {
  const { currentView, playTrack, playlists, likedTracks, openAlbumPage, searchQuery, setSearchQuery, searchResults, searchArtists, searchAlbums, searchPlaylist, sectionedSearch, didYouMean, searchError, retrySearch, openSharedPlaylist, isSearching, recentlyPlayed, openContextMenu, language, t } = usePlayerStatic();
  const { isSelected: checkIsSelected } = useSelection();
  const { logTrackRowClick, logInspectArtist, logInspectAlbum, handleTrackDragStart, handleAlbumDragStart, isPlayingTrack } = useMainViewActions();
type SearchArtistResult = { name: string; image: string; listeners?: string; id?: string };
type MixedSearchResult =
  | { type: 'track'; item: Track; index: number }
  | { type: 'artist'; item: SearchArtistResult; index: number }
  | { type: 'album'; item: CatalogAlbumItem; index: number }
  | { type: 'playlist'; item: SharedPlaylistResult; index: number };
  const [searchTab, setSearchTab] = useState<'all' | 'tracks' | 'artists' | 'albums' | 'playlists' | 'lyrics'>('all');
  const searchTabRefs = useRef<{ [key: string]: HTMLButtonElement | null }>({});
  const [searchIndicatorStyle, setSearchIndicatorStyle] = useState<{ left: number; width: number }>({ left: 0, width: 0 });
  const [isSearchMounted, setIsSearchMounted] = useState(false);
  const getTrackType = (tr: Track): string => {
    const alb = (tr.album || '').trim().toLowerCase();
    if (alb.includes('single') || alb === 'soundcloud single' || alb === 'youtube' || !tr.album) {
      return 'Single';
    }
    return 'Song';
  };
  const topResult = useMemo(() => {
    if (!searchQuery.trim()) return null;

    // A resolved shared playlist (link/ID search) is always the top result.
    if (searchPlaylist) return { type: 'playlist' as const, item: searchPlaylist };

    // 1. Prioritize Rust engine top_result composite winner
    if (sectionedSearch?.top_result) {
      const tr = sectionedSearch.top_result;
      if (tr.type === 'Artist') {
        const found = searchArtists.find(a => a.name.toLowerCase() === tr.item.name.toLowerCase()) || {
          name: tr.item.name,
          image: tr.item.image || '',
          listeners: tr.item.listeners,
          id: tr.item.id,
        };
        return { type: 'artist' as const, item: found };
      } else if (tr.type === 'Album') {
        const found = searchAlbums.find(a => a.name.toLowerCase() === tr.item.name.toLowerCase()) || {
          id: tr.item.id || `alb_${tr.item.name}`,
          name: tr.item.name,
          artist: tr.item.artist,
          coverUrl: tr.item.cover_url || '',
        };
        return { type: 'album' as const, item: found };
      } else if (tr.type === 'Track') {
        return { type: 'track' as const, item: tr.item };
      }
    }

    const qNorm = normalizeArabicText(searchQuery);

    const exactArtist = searchArtists.find((a) => normalizeArabicText(a.name) === qNorm);
    const exactAlbum = searchAlbums.find((a) => normalizeArabicText(a.name) === qNorm);
    const exactTrack = searchResults.find((t) => normalizeArabicText(t.t || '') === qNorm);

    if (exactArtist) return { type: 'artist' as const, item: exactArtist };
    if (exactAlbum) return { type: 'album' as const, item: exactAlbum };
    if (exactTrack) return { type: 'track' as const, item: exactTrack };

    if (searchArtists.length > 0 && normalizeArabicText(searchArtists[0].name).includes(qNorm)) {
      return { type: 'artist' as const, item: searchArtists[0] };
    }
    if (searchAlbums.length > 0 && normalizeArabicText(searchAlbums[0].name).includes(qNorm)) {
      return { type: 'album' as const, item: searchAlbums[0] };
    }
    if (searchArtists.length > 0) return { type: 'artist' as const, item: searchArtists[0] };
    if (searchResults.length > 0) return { type: 'track' as const, item: searchResults[0] };
    if (searchAlbums.length > 0) return { type: 'album' as const, item: searchAlbums[0] };

    return null;
  }, [searchQuery, sectionedSearch, searchArtists, searchAlbums, searchResults, searchPlaylist]);
  const allSearchResults = useMemo(() => {
    // The resolved playlist always leads the combined list.
    const scoredPlaylists = searchPlaylist
      ? [{ type: 'playlist' as const, item: searchPlaylist, index: 0, score: 9999 }]
      : [];

    const scoredAlbums = searchAlbums.map((item, index) => ({
      type: 'album' as const,
      item,
      index,
      score: computeTrustScore(searchQuery, item.name, item.artist, 1.0) + 5
    }));

    const scoredArtists = searchArtists.map((item, index) => ({
      type: 'artist' as const,
      item,
      index,
      score: computeTrustScore(searchQuery, item.name, undefined, 1.0) + 8
    }));

    const scoredTracks = searchResults.map((item, index) => {
      const conf = typeof item.artistConfidence === 'number'
        ? item.artistConfidence
        : item.confidence === 'high' ? 1.0 : item.confidence === 'medium' ? 0.85 : 0.35;
      return {
        type: 'track' as const,
        item,
        index,
        score: computeTrustScore(searchQuery, item.t, item.a, conf)
      };
    });

    const allCombined = [...scoredPlaylists, ...scoredArtists, ...scoredAlbums, ...scoredTracks].sort(
      (a, b) => b.score - a.score
    );

    const list: MixedSearchResult[] = [];
    const addedKeys = new Set<string>();

    for (const item of allCombined) {
      let key = '';
      if (item.type === 'track') key = `tr_${item.item.id || `${item.item.t}_${item.item.a}`}`;
      else if (item.type === 'artist') key = `art_${item.item.name}`;
      else if (item.type === 'album') key = `alb_${item.item.artist}_${item.item.name}`;
      else if (item.type === 'playlist') key = `pl_${item.item.id}`;

      if (!addedKeys.has(key)) {
        addedKeys.add(key);
        list.push(item);
      }
    }

    return list;
  }, [searchQuery, searchResults, searchArtists, searchAlbums, searchPlaylist]);
  useEffect(() => {
    if (currentView === 'search') {
      const currentTabEl = searchTabRefs.current[searchTab];
      if (currentTabEl) {
        setSearchIndicatorStyle({
          left: currentTabEl.offsetLeft,
          width: currentTabEl.offsetWidth,
        });
      }
      const timer = setTimeout(() => {
        setIsSearchMounted(true);
      }, 50);
      return () => clearTimeout(timer);
    } else {
      setIsSearchMounted(false);
    }
  }, [searchTab, currentView, searchQuery, language]);

  const catalogQuery = parseCatalogQuery(searchQuery);
  const lyricNeedle = searchQuery.trim().toLocaleLowerCase();
  const cachedMatches = useMemo(() => searchTab === 'lyrics' && lyricNeedle ? cachedLyricMatches(lyricNeedle) : null, [searchTab, lyricNeedle]);
  const lyricMatches = searchTab === 'lyrics' && lyricNeedle ? [...new Map(
    [...recentlyPlayed, ...likedTracks, ...playlists.flatMap(playlist => playlist.customTracks ?? [])]
      .filter(track => cachedMatches?.has(lyricTrackKey(track.t, track.a)) ||
        (track.lyrics ?? track.syncedLyrics?.map(line => line.text).join(' ') ?? '').toLocaleLowerCase().includes(lyricNeedle))
      .map(track => [track.id ?? track.t + ' / ' + track.a, track]),
  ).values()] : [];
  const spotifyTarget = isTauriEnvironment() ? parseSpotifyBrowseLink(searchQuery) : null;
  if (spotifyTarget) {
    return spotifyTarget.kind === 'user'
      ? <SpotifyProfilePanel key={spotifyTarget.id} userId={spotifyTarget.id} />
      : <SpotifyPlaylistLink key={spotifyTarget.id} playlistId={spotifyTarget.id} />;
  }

  return (
    <>
            <section className="space-y-6">
              {searchQuery.trim() && (
                <p className="text-sm font-numeral text-ink-faint">
                  {isSearching
                    ? 'Searching your music...'
                    : `${searchResults.length} tracks, ${searchArtists.length} artists, ${searchAlbums.length} albums found`}
                </p>
              )}

              {/* Navigation Tabs with Smooth Animated Sliding Underline Indicator */}
              <div role="region" aria-label="Search result tabs" tabIndex={0} className="relative flex gap-8 border-b select-none overflow-x-auto pb-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 border-line">
                {/* Animated Sliding Underline Bar */}
                <div
                  className="absolute bottom-0 h-[2.5px] bg-primary rounded-full"
                  style={{
                    left: `${searchIndicatorStyle.left}px`,
                    width: `${searchIndicatorStyle.width}px`,
                    transition: isSearchMounted ? 'all 300ms cubic-bezier(0.25,1,0.5,1)' : 'none'
                  }}
                />

                <button
                  ref={(el) => { searchTabRefs.current['all'] = el; }}
                  onClick={() => setSearchTab('all')}
                  className={`pb-3 font-medium text-sm transition-colors duration-200 cursor-pointer whitespace-nowrap ${searchTab === 'all' ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                    }`}
                >
                  All results <span className="font-numeral">{searchQuery.trim() ? `(${allSearchResults.length})` : ''}</span>
                </button>

                <button
                  ref={(el) => { searchTabRefs.current['tracks'] = el; }}
                  onClick={() => setSearchTab('tracks')}
                  className={`pb-3 font-medium text-sm transition-colors duration-200 cursor-pointer whitespace-nowrap ${searchTab === 'tracks' ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                    }`}
                >
                  Singles &amp; Tracks <span className="font-numeral">{searchQuery.trim() ? `(${searchResults.length})` : ''}</span>
                </button>

                <button
                  ref={(el) => { searchTabRefs.current['artists'] = el; }}
                  onClick={() => setSearchTab('artists')}
                  className={`pb-3 font-medium text-sm transition-colors duration-200 cursor-pointer whitespace-nowrap ${searchTab === 'artists' ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                    }`}
                >
                  Artists <span className="font-numeral">{searchQuery.trim() ? `(${searchArtists.length})` : ''}</span>
                </button>

                <button
                  ref={(el) => { searchTabRefs.current['albums'] = el; }}
                  onClick={() => setSearchTab('albums')}
                  className={`pb-3 font-medium text-sm transition-colors duration-200 cursor-pointer whitespace-nowrap ${searchTab === 'albums' ? 'text-ink font-semibold' : 'text-ink-muted hover:text-ink'
                    }`}
                >
                  Albums <span className="font-numeral">{searchQuery.trim() ? `(${searchAlbums.length})` : ''}</span>
                </button>
                <button type="button" onClick={() => setSearchTab('playlists')} className={`pb-3 text-sm whitespace-nowrap ${searchTab === 'playlists' ? 'font-semibold text-ink' : 'text-ink-muted'}`}>{language === 'ar' ? '\u0642\u0648\u0627\u0626\u0645 \u0627\u0644\u062a\u0634\u063a\u064a\u0644' : 'Playlists'}</button>
              </div>

              <button type="button" aria-pressed={searchTab === 'lyrics'} className="text-sm text-link" onClick={() => setSearchTab(searchTab === 'lyrics' ? 'all' : 'lyrics')}>{language === 'ar' ? 'الكلمات' : 'Lyrics'}</button>
              <p className="text-xs text-ink-muted">{language === 'ar' ? 'فلاتر البحث المتاحة' : 'Search filters'} <bdi dir="ltr">artist:, album:, track:, genre:, year:, label:, tag:new</bdi></p>
              {searchTab === 'lyrics' && (
                <section className="space-y-2">
                  <p className="text-sm text-ink-muted">{language === 'ar' ? 'ابحث في كلمات الأغاني المتاحة في مكتبتك أو سجل الاستماع.' : 'Search lyrics already available in your library or listening history.'}</p>
                  {lyricNeedle && !lyricMatches.length && <p className="text-sm">{language === 'ar' ? 'لا توجد كلمات مطابقة.' : 'No matching lyrics.'}</p>}
                  {lyricMatches.map(track => <button key={track.id ?? track.t + track.a} className="block rounded-control bg-surface-hover px-3 py-2 text-start" onClick={() => playTrack(track, lyricMatches)}>{track.t} ? {track.a}</button>)}
                </section>
              )}
              {searchTab !== 'lyrics' && (catalogQuery.filters.length > 0 || catalogQuery.invalid) && (
                <section className="space-y-2">
                  {catalogQuery.invalid ? <p role="status">{language === 'ar' ? 'تحقّق من فلاتر البحث وحاول مجددًا.' : 'Check the search filters and try again.'}</p> : <>
                    <SpotifyFilteredSearch key={searchQuery} query={searchQuery.trim()} filters={catalogQuery.filters} />
                    <p className="text-xs text-ink-muted">{language === 'ar' ? 'قد لا تتوفر بيانات كافية لتصفية بعض نتائج الكتالوج.' : 'Some catalogs provide limited metadata for filters.'}</p>
                    {searchResults.filter(track => matchesCatalogFilters(catalogQuery.filters, {track:track.t, artist:track.a, album:track.album})).map(track =>
                      <button key={track.id ?? track.t + track.a} className="block rounded-control bg-surface-hover px-3 py-2 text-start" onClick={() => playTrack(track)}>{track.t} ? {track.a}</button>)}
                    {searchAlbums.filter(album => matchesCatalogFilters(catalogQuery.filters, {album:album.name, artist:album.artist, year:album.releaseDate, releasedAt:(album.releaseDate?.length ?? 0) > 4 ? album.releaseDate : undefined})).map(album =>
                      <button key={album.id ?? album.name + album.artist} className="block rounded-control bg-surface-hover px-3 py-2 text-start" onClick={() => openAlbumPage({id:album.id, album:album.name, artist:album.artist})}>{album.name} ? {album.artist}</button>)}
                  </>}
                </section>
              )}
              {!catalogQuery.filters.length && !catalogQuery.invalid && searchQuery.trim() && (searchTab === 'all' || searchTab === 'playlists') && (
                <PlaylistSearch key={searchQuery} query={searchQuery.trim()} compact={searchTab === 'all'} />
              )}

              {/* IDLE / SUGGESTIONS STATE */}
              {!searchQuery.trim() && (
                <div className="space-y-6 animate-slide-fade">
                  {recentlyPlayed && recentlyPlayed.length > 0 && (
                    <div>
                      <p className="text-xs mb-3 text-ink-faint">
                        Recently played
                      </p>
                      <div className="space-y-1">
                        {recentlyPlayed.slice(0, 4).map((tr, idx) => (
                          <div
                            key={idx}
                            onClick={() => playTrack(tr, recentlyPlayed, idx)}
                            className="flex items-center gap-3 px-3 py-2 rounded-control cursor-pointer transition-colors hover:bg-surface-hover"
                          >
                            {tr.coverUrl ? (
                              <Art src={tr.coverUrl} alt={tr.t} className="w-8 h-8 rounded-control object-cover shrink-0" />
                            ) : (
                              <div className="w-8 h-8 rounded-control flex items-center justify-center text-xs shrink-0 bg-surface-hover text-ink-faint">
                                <SFSymbol name="music.note" className="w-3.5 h-3.5" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <p className="text-sm truncate font-medium text-ink">{tr.t}</p>
                              <p className="text-xs truncate text-ink-faint">{tr.a}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* SEARCH FAILED / OFFLINE STATE: never shown as "no matches" */}
              {searchQuery.trim() && !isSearching && searchResults.length === 0 && searchArtists.length === 0 && searchAlbums.length === 0 && (searchError || (typeof navigator !== 'undefined' && !navigator.onLine)) && (
                <div role="alert" className="rounded p-10 text-center border space-y-3 bg-surface-hover border-line">
                  <p className="font-special text-xl">
                    {searchError
                      ? (language === 'ar' ? 'تعذر البحث' : "search didn't work")
                      : (language === 'ar' ? 'أنت غير متصل' : "you're offline")}
                  </p>
                  <p className="text-ink-muted">
                    {searchError
                      ? (language === 'ar' ? 'تعذر الوصول إلى مصادر الموسيقى. حاول مرة أخرى بعد قليل.' : "Sadda couldn't reach the music sources. Try again in a moment.")
                      : (language === 'ar' ? 'تحقق من اتصالك بالإنترنت ثم حاول مرة أخرى.' : 'Check your internet connection, then try again.')}
                  </p>
                  <button
                    type="button"
                    onClick={retrySearch}
                    className="px-4 py-1.5 rounded-full text-sm font-medium cursor-pointer bg-ink text-canvas"
                  >
                    {language === 'ar' ? 'إعادة المحاولة' : 'Try again'}
                  </button>
                </div>
              )}

              {/* NO RESULTS STATE */}
              {searchQuery.trim() && !isSearching && !searchError && (typeof navigator === 'undefined' || navigator.onLine) && searchResults.length === 0 && searchArtists.length === 0 && searchAlbums.length === 0 && (
                <div className="rounded p-10 text-center border bg-surface-hover border-line">
                  <p className="font-special text-xl mb-1">no matches</p>
                  <p className="text-ink-muted">
                    Nothing in the catalog matches <span className="font-medium text-ink">"{searchQuery}"</span>. Check the spelling, or try a shorter search.
                  </p>
                </div>
              )}

              {/* RESULTS STATE */}
              {searchQuery.trim() && (
                <div className="space-y-8">
                  {/* Did-You-Mean Typo Correction Suggestion */}
                  {didYouMean && (
                    <div
                      className="flex items-center gap-2.5 px-4 py-3 rounded-control border border-tint bg-surface-hover text-sm animate-slide-fade"
                    >
                      <SFSymbol name="magnifyingglass" className="w-4 h-4 text-ink-faint shrink-0" />
                      <div className="flex-1 min-w-0 text-ink-muted">
                        {language === 'ar' ? 'هل تقصد: ' : 'Did you mean: '}
                        <button
                          onClick={() => setSearchQuery(didYouMean.corrected_query)}
                          className="font-semibold text-primary hover:underline cursor-pointer inline-flex items-center gap-1 mx-1"
                        >
                          "{didYouMean.corrected_query}"
                        </button>
                        <span className="text-xs opacity-60">({Math.round((didYouMean.similarity || 0.85) * 100)}% match)</span>
                      </div>
                    </div>
                  )}

                  {/* All Results Sectioned View */}
                  {!catalogQuery.filters.length && !catalogQuery.invalid && searchTab === 'all' && (
                    <section className="space-y-10">
                      {/* 1. Hero Grid: Top Result Card + Top Songs (Spotify / Apple Music Style) */}
                      {topResult && !isSearching && (
                        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                          {/* Top Result Hero Card (Col 5) */}
                          <div className="lg:col-span-5 flex flex-col">
                            <h3 className="text-lg font-semibold mb-3 font-special text-ink">
                              {language === 'ar' ? 'أفضل نتيجة' : 'Top result'}
                            </h3>
                            <div
                              onClick={() => {
                                if (topResult.type === 'playlist') openSharedPlaylist(topResult.item);
                                else if (topResult.type === 'artist') logInspectArtist(topResult.item.name);
                                else if (topResult.type === 'album') logInspectAlbum(topResult.item.artist, topResult.item.name);
                                else if (topResult.type === 'track') playTrack(topResult.item, searchResults, 0);
                              }}
                              className="ak-frame ak-frame-control/6 cursor-pointer card-surface border hover:bg-surface-hover transition duration-200 group relative flex flex-col justify-between flex-1 shadow-sm border-line min-h-[220px]"
                            >
                              <div className="flex flex-col gap-4">
                                {topResult.type === 'artist' ? (
                                  topResult.item.image ? (
                                    <Art src={topResult.item.image} alt={topResult.item.name} className="w-24 h-24 rounded-full object-cover shadow-lg shrink-0 transition-transform duration-300" size={300} fetchPriority="high" />
                                  ) : (
                                    <div className="w-24 h-24 rounded-full flex items-center justify-center text-3xl font-semibold bg-surface-hover text-ink-muted shrink-0 shadow-lg">
                                      {topResult.item.name[0]}
                                    </div>
                                  )
                                ) : topResult.type === 'playlist' ? (
                                  topResult.item.coverUrl ? (
                                    <Art src={topResult.item.coverUrl} alt={topResult.item.title} className="w-24 h-24 rounded-control object-cover shadow-lg shrink-0 transition-transform duration-300" size={300} fetchPriority="high" />
                                  ) : (
                                    <div className="w-24 h-24 rounded-control flex items-center justify-center text-3xl font-semibold bg-surface-hover text-ink-muted shrink-0 shadow-lg">
                                      {(topResult.item.title || 'P')[0].toUpperCase()}
                                    </div>
                                  )
                                ) : (
                                  <TrackThumbnail
                                    coverUrl={topResult.item.coverUrl}
                                    artist={topResult.type === 'track' ? topResult.item.a : topResult.item.artist}
                                    title={topResult.type === 'track' ? topResult.item.t : topResult.item.name}
                                    className="w-24 h-24 rounded-control shadow-lg shrink-0 transition-transform duration-300"
                                  />
                                )}
                                <div className="min-w-0">
                                  <h4 className="text-2xl font-semibold truncate mb-1 tracking-tight text-ink">
                                    {topResult.type === 'track' ? topResult.item.t : topResult.type === 'playlist' ? topResult.item.title : topResult.item.name}
                                  </h4>
                                  <p className="text-xs truncate flex items-center gap-2 text-ink-muted">
                                    <span className="font-semibold px-2 py-0.5 rounded text-2xs bg-surface-hover text-primary">
                                      {topResult.type === 'artist' ? 'Artist' : topResult.type === 'album' ? 'Album' : topResult.type === 'playlist' ? 'Playlist' : 'Song'}
                                    </span>
                                    {topResult.type === 'track' && <span className="truncate">• {topResult.item.a}</span>}
                                    {topResult.type === 'album' && <span className="truncate">• {topResult.item.artist}</span>}
                                    {topResult.type === 'playlist' && (
                                      <span>• {topResult.item.trackCount} {language === 'ar' ? 'أغنية' : 'songs'}</span>
                                    )}
                                    {topResult.type === 'artist' && topResult.item.listeners && (
                                      <span>• {formatArtistListeners(topResult.item.listeners)} {language === 'ar' ? 'مستمع شهرياً' : 'monthly listeners'}</span>
                                    )}
                                  </p>
                                </div>
                              </div>

                              <div className="flex items-center justify-between mt-4 pt-2">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (topResult.type === 'playlist') openSharedPlaylist(topResult.item);
                                    else if (topResult.type === 'artist') logInspectArtist({ id: topResult.item.id, name: topResult.item.name, avatar: topResult.item.image, listeners: topResult.item.listeners });
                                    else if (topResult.type === 'album') logInspectAlbum({ id: topResult.item.id, artist: topResult.item.artist, album: topResult.item.name, coverUrl: topResult.item.coverUrl, releaseYear: topResult.item.releaseDate });
                                    else if (topResult.type === 'track') playTrack(topResult.item, searchResults, 0);
                                  }}
                                  className="h-6 rounded-control px-4 border text-xs font-medium cursor-pointer hover:border-ink-faint transition-colors"
                                  style={{ borderColor: 'var(--line)', background: 'var(--bg-hover)', color: 'var(--ink)' }}
                                >
                                  {topResult.type === 'playlist'
                                    ? (language === 'ar' ? 'عرض القائمة' : 'View Playlist')
                                    : topResult.type === 'artist'
                                      ? (language === 'ar' ? 'عرض الفنان' : 'View Artist')
                                      : topResult.type === 'album'
                                        ? (language === 'ar' ? 'عرض الألبوم' : 'View Album')
                                        : (language === 'ar' ? 'تشغيل' : 'Play')}
                                </button>
                                <PlayButton
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (topResult.type === 'playlist') {
                                      const plTracks = topResult.item.tracks;
                                      if (plTracks.length > 0) playTrack(plTracks[0], plTracks, 0);
                                      else openSharedPlaylist(topResult.item);
                                    } else if (topResult.type === 'artist') {
                                      const artistTracks = searchResults.filter(t => t.a.toLowerCase() === topResult.item.name.toLowerCase());
                                      if (artistTracks.length > 0) playTrack(artistTracks[0], artistTracks, 0);
                                      else logInspectArtist({ id: topResult.item.id, name: topResult.item.name, avatar: topResult.item.image, listeners: topResult.item.listeners });
                                    } else if (topResult.type === 'album') {
                                      // Play album tracks when already in results; otherwise open the album page.
                                      // (Play icon must play — navigation lives on the View Album button.)
                                      const albumTracks = searchResults.filter(t =>
                                        (t.album || '').toLowerCase() === topResult.item.name.toLowerCase() ||
                                        (t.a.toLowerCase() === topResult.item.artist.toLowerCase() && (t.album || '').toLowerCase().includes(topResult.item.name.toLowerCase().slice(0, 8)))
                                      );
                                      if (albumTracks.length > 0) playTrack(albumTracks[0], albumTracks, 0);
                                      else logInspectAlbum({ id: topResult.item.id, artist: topResult.item.artist, album: topResult.item.name, coverUrl: topResult.item.coverUrl, releaseYear: topResult.item.releaseDate });
                                    } else if (topResult.type === 'track') {
                                      playTrack(topResult.item, searchResults, 0);
                                    }
                                  }}
                                  size="md"
                                  variant="apple"
                                  title={topResult.type === 'album'
                                    ? (language === 'ar' ? 'تشغيل الألبوم أو عرضه' : 'Play album (opens page if tracks not loaded)')
                                    : (language === 'ar' ? 'تشغيل' : 'Play')}
                                />
                              </div>
                            </div>
                          </div>

                          {/* Songs Quick List (Col 7) */}
                          <div className="lg:col-span-7 flex flex-col">
                            <div className="flex items-center justify-between mb-3">
                              <h3 className="text-lg font-semibold font-special text-ink">
                                {language === 'ar' ? 'الأغاني' : 'Songs'}
                              </h3>
                              {searchResults.length > 4 && (
                                <button
                                  onClick={() => setSearchTab('tracks')}
                                  className="text-xs font-semibold hover:underline cursor-pointer text-primary"
                                >
                                  {language === 'ar' ? 'عرض الكل' : 'See all'}
                                </button>
                              )}
                            </div>

                            <div className="space-y-1 overflow-hidden flex-1">
                              {searchResults.slice(0, 4).map((tr, idx) => {
                                const isCurrent = isPlayingTrack(tr, idx);
                                const isSelected = checkIsSelected(tr, idx, 'search_results');
                                return (
                                  <div
                                    key={`top_song_${tr.id || `${tr.t}_${tr.a}_${idx}`}`}
                                    draggable
                                    onDragStart={(e) => handleTrackDragStart(e, tr, searchResults, idx, 'search_results')}
                                    onClick={(e) => logTrackRowClick(e, tr, searchResults, idx, 'search_results')}
                                    onContextMenu={(e) => openContextMenu(e, 'track', tr)}
                                    className={`flex items-center gap-3 px-3 py-2 rounded-control cursor-pointer transition-colors group ${
                                      isSelected ? 'bg-black/[0.08] dark:bg-white/[0.12] ring-1 ring-black/10 dark:ring-white/20' : isCurrent ? 'bg-surface-active' : 'hover:bg-surface-hover'
                                    }`}
                                  >
                                    <TrackThumbnail
                                      coverUrl={tr.coverUrl}
                                      artist={tr.a}
                                      title={tr.t}
                                      album={tr.album}
                                      className="w-10 h-10 rounded-control shrink-0 shadow-xs"
                                      fallbackLetter={tr.t.slice(0, 1).toUpperCase()}
                                    />
                                    <div className="min-w-0 flex-1">
                                      <p className={`truncate text-sm font-medium ${isCurrent ? 'text-primary' : 'text-ink'}`}>
                                        {renderHighlighted(tr.t, searchQuery)}
                                      </p>
                                      <p className="text-xs truncate flex items-center gap-1 text-ink-muted">
                                        <span
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            logInspectArtist(tr);
                                          }}
                                          className="hover:underline cursor-pointer"
                                        >
                                          {renderHighlighted(tr.a, searchQuery)}
                                        </span>
                                      </p>
                                    </div>
                                    <span className="text-xs font-numeral shrink-0 text-ink-faint">
                                      {tr.d || '--:--'}
                                    </span>

                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      )}

                      {/* 2. Top Artists Section (Top 5) */}
                      {searchArtists.length > 0 && !isSearching && (
                        <div>
                          <div className="flex items-center justify-between mb-4">
                            <h3 className="text-lg font-semibold font-special text-ink">
                              {language === 'ar' ? 'الفنانون' : 'Artists'}
                            </h3>
                            {searchArtists.length > 5 && (
                              <button
                                onClick={() => setSearchTab('artists')}
                                className="text-xs font-semibold hover:underline cursor-pointer text-primary"
                              >
                                {language === 'ar' ? `عرض الكل (${searchArtists.length})` : `See all (${searchArtists.length})`}
                              </button>
                            )}
                          </div>
                          <div className="media-grid-5">
                            {searchArtists.slice(0, 5).map((art, idx) => (
                              <div
                                key={`sec_artist_${art.id || art.name}_${idx}`}
                                onClick={() => logInspectArtist({ id: art.id, name: art.name, avatar: art.image, listeners: art.listeners })}
                                onContextMenu={(e) => openContextMenu(e, 'artist', { id: art.id, name: art.name, imageUrl: art.image })}
                                className="ak-frame ak-frame-control/4 card-surface border hover:bg-surface-hover cursor-pointer transition duration-200 group flex flex-col items-center text-center shadow-xs border-line"
                              >
                                <div className="w-24 h-24 rounded-full overflow-hidden mb-3 shadow-md transition-transform duration-300 shrink-0">
                                  <Art
                                    src={art.image}
                                    artist={art.name}
                                    alt={art.name}
                                    className="w-full h-full object-cover"
                                  />
                                </div>
                                <p className="font-semibold text-sm truncate w-full mb-0.5 text-ink">
                                  {renderHighlighted(art.name, searchQuery)}
                                </p>
                                <p className="text-xs truncate w-full font-numeral text-ink-muted">
                                  {art.listeners ? `${formatArtistListeners(art.listeners)} ${language === 'ar' ? 'مستمع' : 'listeners'}` : (language === 'ar' ? 'فنان' : 'Artist')}
                                </p>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* 3. Deduplicated Songs Section (Top 10) */}
                      {searchResults.length > 0 && !isSearching && (
                        <div>
                          <div className="flex items-center justify-between mb-4">
                            <h3 className="text-lg font-semibold font-special text-ink">
                              {language === 'ar' ? 'الأغاني المميزة' : 'Songs'}
                            </h3>
                            {searchResults.length > 10 && (
                              <button
                                onClick={() => setSearchTab('tracks')}
                                className="text-xs font-semibold hover:underline cursor-pointer text-primary"
                              >
                                {language === 'ar' ? `عرض الكل (${searchResults.length})` : `See all (${searchResults.length})`}
                              </button>
                            )}
                          </div>
                          <div className="overflow-hidden rounded-control border card-surface border-line">
                            {searchResults.slice(0, 10).map((tr, idx) => {
                              const isCurrent = isPlayingTrack(tr, idx);
                              const isSelected = checkIsSelected(tr, idx, 'search_results');
                              const trackType = getTrackType(tr);
                              const hasBorder = idx < Math.min(searchResults.length, 10) - 1;

                              return (
                                <div
                                  key={`sec_song_${tr.id || `${tr.t}_${tr.a}_${idx}`}`}
                                  draggable
                                  onDragStart={(e) => handleTrackDragStart(e, tr, searchResults, idx, 'search_results')}
                                  onClick={(e) => logTrackRowClick(e, tr, searchResults, idx, 'search_results')}
                                  onContextMenu={(e) => openContextMenu(e, 'track', tr)}
                                  className={`flex items-center gap-4 px-4 py-3 cursor-pointer transition-colors group ${
                                    hasBorder ? 'border-b' : ''
                                  } ${
                                    isSelected
                                      ? 'bg-black/[0.08] dark:bg-white/[0.12] ring-1 ring-black/10 dark:ring-white/20 shadow-xs'
                                      : isCurrent
                                      ? 'bg-surface-active'
                                      : 'hover:bg-surface-hover'
                                  } border-line`}
                                >
                                  <TrackThumbnail
                                    coverUrl={tr.coverUrl}
                                    artist={tr.a}
                                    title={tr.t}
                                    album={tr.album}
                                    className="w-10 h-10 rounded-control shrink-0 shadow-xs"
                                    fallbackLetter={tr.t.slice(0, 1).toUpperCase()}
                                  />
                                  <div className="min-w-0 flex-1">
                                    <p className={`truncate text-sm font-medium ${isCurrent ? 'text-primary' : 'text-ink'}`}>
                                      {renderHighlighted(tr.t, searchQuery)}
                                    </p>
                                    <p className="text-xs truncate flex items-center gap-1 text-ink-muted">
                                      <span>{trackType}</span>
                                      <span>•</span>
                                      <span
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          logInspectArtist(tr);
                                        }}
                                        className="hover:underline cursor-pointer"
                                      >
                                        {renderHighlighted(tr.a, searchQuery)}
                                      </span>
                                      {tr.album && tr.album.toLowerCase() !== 'single' && tr.album.toLowerCase() !== 'soundcloud single' && tr.album.toLowerCase() !== 'youtube' && tr.album.toLowerCase() !== tr.a.toLowerCase() ? (
                                        <>
                                          <span>•</span>
                                          <span
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              logInspectAlbum(tr.a, tr.album!);
                                            }}
                                            className="hover:underline cursor-pointer"
                                          >
                                            {renderHighlighted(tr.album, searchQuery)}
                                          </span>
                                        </>
                                      ) : null}
                                    </p>
                                  </div>

                                  {/* Multi-Stream Playback Pills or Platform Tag */}
                                  {tr.available_streams && tr.available_streams.length > 1 ? (
                                    <div className="hidden sm:flex items-center gap-1 shrink-0">
                                      {tr.available_streams.map((stream: SearchStreamOption, sIdx: number) => {
                                        const plat = stream.platform.toLowerCase();
                                        const badgeBg = plat.includes('spotify') ? 'rgba(30, 215, 96, 0.15)' : plat.includes('deezer') ? 'rgba(168, 85, 247, 0.15)' : plat.includes('soundcloud') ? 'rgba(255, 85, 0, 0.15)' : 'rgba(255, 0, 0, 0.15)';
                                        const badgeCol = plat.includes('spotify') ? '#1ed760' : plat.includes('deezer') ? '#a855f7' : plat.includes('soundcloud') ? '#ff5500' : '#FF0436';
                                        return (
                                          <span
                                            key={sIdx}
                                            className="text-2xs font-semibold px-1.5 py-0.5 rounded capitalize"
                                            style={{ background: badgeBg, color: badgeCol }}
                                            title={`Stream source: ${stream.platform}`}
                                          >
                                            {plat.includes('spotify') ? 'Spotify' : plat.includes('deezer') ? 'Deezer' : plat.includes('soundcloud') ? 'SoundCloud' : 'YT'}
                                          </span>
                                        );
                                      })}
                                    </div>
                                  ) : (
                                    (() => {
                                      const source = getTrackSource(tr);
                                      return (
                                        <span
                                          className="text-2xs font-semibold px-2 py-0.5 rounded-control shrink-0 tracking-wide"
                                          style={{ background: source.bgColor, color: source.color }}
                                        >
                                          {getSourceBadgeLabel(tr)}
                                        </span>
                                      );
                                    })()
                                  )}

                                  <span className="text-xs font-numeral shrink-0 text-ink-faint">
                                    {tr.d || '--:--'}
                                  </span>


                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setAddingTrack(tr);
                                    }}
                                    className="h-6 px-2 rounded-control text-xs font-normal text-ink-muted hover:text-ink hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                                  >
                                    + Playlist
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* 4. Top Albums Section (Top 6) */}
                      {searchAlbums.length > 0 && !isSearching && (
                        <div>
                          <div className="flex items-center justify-between mb-4">
                            <h3 className="text-lg font-semibold font-special text-ink">
                              {language === 'ar' ? 'الألبومات' : 'Albums'}
                            </h3>
                            {searchAlbums.length > 6 && (
                              <button
                                onClick={() => setSearchTab('albums')}
                                className="text-xs font-semibold hover:underline cursor-pointer text-primary"
                              >
                                {language === 'ar' ? `عرض الكل (${searchAlbums.length})` : `See all (${searchAlbums.length})`}
                              </button>
                            )}
                          </div>
                          <div className="media-grid">
                            {searchAlbums.slice(0, 6).map((alb, idx) => (
                              <div
                                key={`sec_album_${alb.id || `${alb.artist}_${alb.name}_${idx}`}`}
                                draggable
                                onDragStart={(e) => handleAlbumDragStart(e, { artist: alb.artist, name: alb.name, coverUrl: alb.coverUrl })}
                                onClick={() => logInspectAlbum({ id: alb.id, artist: alb.artist, album: alb.name, coverUrl: alb.coverUrl, releaseYear: alb.releaseDate, trackCount: alb.trackCount })}
                                onContextMenu={(e) => openContextMenu(e, 'album', { name: alb.name, artist: alb.artist, coverUrl: alb.coverUrl, id: alb.id })}
                                className="ak-frame ak-frame-control/3 card-surface border hover:bg-surface-hover cursor-pointer transition duration-200 group shadow-xs border-line"
                              >
                                <div className="w-full aspect-square rounded-control overflow-hidden mb-3 shadow-md transition-transform duration-300">
                                  <Art
                                    src={alb.coverUrl}
                                    artist={alb.artist}
                                    album={alb.name}
                                    alt={alb.name}
                                    className="w-full h-full object-cover"
                                  />
                                </div>
                                <p className="font-semibold text-sm truncate mb-0.5 text-ink">
                                  {renderHighlighted(alb.name, searchQuery)}
                                </p>
                                <p className="text-xs truncate text-ink-muted">
                                  {renderHighlighted(alb.artist, searchQuery)}
                                </p>
                                {alb.releaseDate && (
                                  <p className="text-2xs font-numeral mt-0.5 text-ink-faint">
                                    {alb.releaseDate.slice(0, 4)}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </section>
                  )}

                  {/* Singles & Tracks */}
                  {!catalogQuery.filters.length && !catalogQuery.invalid && searchTab === 'tracks' && (
                    <section>
                      <h2 className="text-lg mb-2 font-special text-ink">Singles &amp; Tracks</h2>
                      <div className="overflow-hidden">
                        {isSearching ? (
                          <div className="p-8 text-center text-sm space-y-2 text-ink-muted">
                            <span className="loading loading-spinner loading-md text-primary"></span>
                            <p>Searching your music...</p>
                          </div>
                        ) : searchResults.length === 0 ? (
                          <p className="p-6 text-center text-sm text-ink-faint">No tracks found.</p>
                        ) : (
                          searchResults.map((tr, idx) => {
                            const isCurrent = isPlayingTrack(tr, idx);
                            const isSelected = checkIsSelected(tr, idx, 'search_results_songs');
                            return (
                              <div
                                key={`song_search_${tr.id || ''}_${idx}`}
                                draggable
                                onDragStart={(e) => handleTrackDragStart(e, tr, searchResults, idx, 'search_results_songs')}
                                onClick={(e) => logTrackRowClick(e, tr, searchResults, idx, 'search_results_songs')}
                                onContextMenu={(e) => openContextMenu(e, 'track', tr)}
                                className={`flex items-center gap-4 px-4 py-3 cursor-pointer rounded-control transition-colors ${idx < searchResults.length - 1 ? 'border-b' : ''
                                  } ${isSelected ? 'bg-black/[0.08] dark:bg-white/[0.12] ring-1 ring-black/10 dark:ring-white/20 shadow-xs' : isCurrent ? 'bg-surface-active' : 'hover:bg-surface-hover'} border-line`}
                              >
                                <TrackThumbnail
                                  coverUrl={tr.coverUrl}
                                  artist={tr.a}
                                  title={tr.t}
                                  album={tr.album}
                                  className="w-10 h-10 rounded-control"
                                  fallbackLetter={tr.t.slice(0, 1).toUpperCase()}
                                />
                                <div className="min-w-0 flex-1">
                                  <p className={`truncate text-sm font-medium ${isCurrent ? 'text-primary' : 'text-ink'}`}>
                                    {renderHighlighted(tr.t, searchQuery)}
                                  </p>
                                  <p className="text-xs truncate flex items-center gap-1 text-ink-muted">
                                    <span>{getTrackType(tr)}</span>
                                    <span>•</span>
                                    <span
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        logInspectArtist(tr);
                                      }}
                                      className="hover:underline cursor-pointer"
                                    >
                                      {renderHighlighted(tr.a, searchQuery)}
                                    </span>
                                    {tr.album && tr.album.toLowerCase() !== 'single' && tr.album.toLowerCase() !== 'soundcloud single' && tr.album.toLowerCase() !== 'youtube' && tr.album.toLowerCase() !== tr.a.toLowerCase() ? (
                                      <>
                                        <span>•</span>
                                        <span
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            logInspectAlbum(tr.a, tr.album!);
                                          }}
                                          className="hover:underline cursor-pointer"
                                        >
                                          {renderHighlighted(tr.album, searchQuery)}
                                        </span>
                                      </>
                                    ) : null}
                                  </p>
                                </div>
                                {(() => {
                                  const source = getTrackSource(tr);
                                  return (
                                    <span
                                      className="text-2xs font-semibold px-2 py-0.5 rounded-control shrink-0 tracking-wide"
                                      style={{ background: source.bgColor, color: source.color }}
                                    >
                                      {getSourceBadgeLabel(tr)}
                                    </span>
                                  );
                                })()}
                                <span className="text-xs font-numeral shrink-0 text-ink-faint">
                                  {tr.d || '--:--'}
                                </span>

                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setAddingTrack(tr);
                                  }}
                                  className="h-6 px-2 rounded-control text-xs font-normal text-ink-muted hover:text-ink hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                                >
                                  + Playlist
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </section>
                  )}

                  {/* Artists */}
                  {!catalogQuery.filters.length && !catalogQuery.invalid && searchTab === 'artists' && searchArtists.length > 0 && (
                    <section>
                      <h2 className="text-lg mb-2 font-special text-ink">Artists</h2>
                      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                        {searchArtists.map((art, idx) => (
                          <div
                            key={art.id || idx}
                            onClick={() => logInspectArtist({ id: art.id, name: art.name, avatar: art.image, listeners: art.listeners })}
                            onContextMenu={(e) => openContextMenu(e, 'artist', { id: art.id, name: art.name, imageUrl: art.image })}
                            className="card-surface rounded p-4 flex items-center gap-3 cursor-pointer transition-colors hover:bg-surface-hover border shadow-sm border-line"
                          >
                            <div className="w-12 h-12 rounded-full overflow-hidden shrink-0 shadow-sm">
                              <Art
                                src={art.image}
                                artist={art.name}
                                alt={art.name}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-ink">
                                {renderHighlighted(art.name, searchQuery)}
                              </p>
                              <p className="text-xs truncate font-numeral text-ink-faint">
                                Artist {art.listeners ? `· ${formatArtistListeners(art.listeners)} ${language === 'ar' ? 'مستمع' : 'monthly listeners'}` : ''}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* Albums */}
                  {!catalogQuery.filters.length && !catalogQuery.invalid && searchTab === 'albums' && searchAlbums.length > 0 && (
                    <section>
                      <h2 className="text-lg mb-2 font-special text-ink">Albums</h2>
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
                        {searchAlbums.map((alb, idx) => (
                          <div
                            key={alb.id || idx}
                            draggable
                            onDragStart={(e) => handleAlbumDragStart(e, { artist: alb.artist, name: alb.name, coverUrl: alb.coverUrl })}
                            onClick={() => logInspectAlbum({ id: alb.id, artist: alb.artist, album: alb.name, coverUrl: alb.coverUrl, releaseYear: alb.releaseDate, trackCount: alb.trackCount })}
                            onContextMenu={(e) => openContextMenu(e, 'album', { name: alb.name, artist: alb.artist, coverUrl: alb.coverUrl })}
                            className="cursor-pointer group"
                          >
                            <div
                              className="w-full aspect-square rounded overflow-hidden mb-2 shadow-md relative bg-surface-hover"
                            >
                              <Art
                                src={alb.coverUrl}
                                alt={alb.name}
                                title={alb.name}
                                artist={alb.artist}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <p className="text-sm truncate font-medium text-ink">
                              {renderHighlighted(alb.name, searchQuery)}
                            </p>
                            <p className="text-xs truncate font-numeral text-ink-faint">
                              {renderHighlighted(alb.artist, searchQuery)}
                            </p>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>
              )}
            </section>
    </>
  );
};
