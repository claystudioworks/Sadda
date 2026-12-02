import React, { useState, useMemo, useDeferredValue } from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { SFSymbol } from '../icons/SFSymbol';
import { SearchInput } from '../common/SearchInput';
import { PagePlayButton } from '../common/PagePlayButton';
import { EmptyState } from '../common/EmptyState';
import { Track } from '../../types';
import { getTrackTimestamp } from '../../utils/dateUtils';
import { isTrackLiked } from '../../utils/identity';
import { shuffled } from '../../utils/shuffle';
import { useTrackListeningStats } from '../../hooks/useTrackListeningStats';

import { TrackRow, TRACK_ROW_HEIGHT } from '../TrackRow';
import { VirtualList } from '../common/VirtualList';
import { useTrackListHandlers } from '../../hooks/useTrackListHandlers';
import { totalDurationSeconds } from '../../lib/format';

export const SongsPage: React.FC = () => {
  const {
    language,
    playlists,
    playTrack,
    currentTrack,
    isPlaying,
    likedTrackIds,
    openContextMenu,
    openAddToPlaylistPalette,
  } = usePlayerStatic();

  const isRtl = language === 'ar';
  const [filterQuery, setFilterQuery] = useState('');
  // Sonora-style per-song listening stats (plays + last-played per row).
  const { getStats } = useTrackListeningStats();

  // Collect all songs from playlists and library
  const allSongs = useMemo<Track[]>(() => {
    const list: Track[] = [];
    playlists.forEach((pl) => {
      if (pl.customTracks && pl.customTracks.length > 0) {
        list.push(...pl.customTracks);
      }
    });

    const seen = new Set<string>();
    const unique: Track[] = [];
    for (const t of list) {
      const idKey = t.id ? `id:${t.id}` : '';
      const titleKey = `title:${t.t}_${t.a}`.toLowerCase();
      if ((idKey && seen.has(idKey)) || seen.has(titleKey)) {
        continue;
      }
      if (idKey) seen.add(idKey);
      seen.add(titleKey);
      unique.push(t);
    }
    unique.sort((a, b) => getTrackTimestamp(b) - getTrackTimestamp(a));
    return unique;
  }, [playlists]);

  // Typing stays responsive: the (potentially 10k-row) filter runs on a deferred value.
  const deferredFilterQuery = useDeferredValue(filterQuery);
  const filteredSongs = useMemo(() => {
    if (!deferredFilterQuery.trim()) return allSongs;
    const q = deferredFilterQuery.toLowerCase();
    return allSongs.filter(
      (t) => t.t.toLowerCase().includes(q) || t.a.toLowerCase().includes(q) || (t.album && t.album.toLowerCase().includes(q))
    );
  }, [allSongs, deferredFilterQuery]);

  const handlePlayAll = () => {
    if (filteredSongs.length > 0) {
      playTrack(filteredSongs[0], filteredSongs, 0);
    }
  };

  const handleShuffle = () => {
    if (filteredSongs.length > 0) {
      const shuffledTracks = shuffled(filteredSongs);
      playTrack(shuffledTracks[0], shuffledTracks, 0);
    }
  };

  // Total runtime for the footer (e.g. "11 songs, 44 minutes")
  const totalMinutes = useMemo(() => Math.round(totalDurationSeconds(allSongs) / 60), [allSongs]);

  const rowHandlers = useTrackListHandlers({ playQueue: filteredSongs });

  const isCurrentInLibrary = useMemo(
    () => Boolean(currentTrack && allSongs.some((t) => t.t === currentTrack.t && t.a === currentTrack.a)),
    [currentTrack, allSongs]
  );
  const isAllSongsPlaying = Boolean(isPlaying && isCurrentInLibrary);

  // The `…` header action opens the track context menu for the current (or first) song
  const moreActionTrack = isCurrentInLibrary ? currentTrack : filteredSongs[0];

  return (
    <div className="space-y-6 pb-20 animate-fade-in">
      {/* Page Header */}
      <div className="border-b border-tint pb-4">
        <h1 className="page-title font-special">
          {isRtl ? 'الأغاني' : 'Songs'}
        </h1>
      </div>

      {/* Action Bar: pills left, + Add / … right */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <div className="flex items-center gap-2.5">
          {allSongs.length > 0 && (
            <>
              <PagePlayButton isPlaying={isAllSongsPlaying} language={isRtl ? 'ar' : 'en'} onClick={handlePlayAll} />
              <button
                type="button"
                onClick={handleShuffle}
                className="inline-flex items-center justify-center gap-1.5 h-8 w-[112px] rounded-tile bg-primary text-white text-xs-plus font-semibold hover:opacity-90 active:scale-98 transition cursor-pointer border-0"
              >
                <SFSymbol name="shuffle" className="w-3.5 h-3.5" />
                <span>{isRtl ? 'عشوائي' : 'Shuffle'}</span>
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap sm:flex-nowrap">
          {/* Filter Input */}
          <div className="w-40 sm:w-52">
            <SearchInput
              inputSize="sm"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              onClear={() => setFilterQuery('')}
              placeholder={isRtl ? 'تصفية' : 'Filter'}
              showShortcut={false}
              wrapperClassName="rounded-full"
            />
          </div>

          {/* + Add (quick-add all songs to a playlist) */}
          {allSongs.length > 0 && (
            <button
              type="button"
              onClick={() => openAddToPlaylistPalette(filteredSongs)}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-tile text-xs-plus font-semibold hover:bg-surface-hover transition-colors cursor-pointer border-0 text-primary"
            >
              <SFSymbol name="plus" className="w-3.5 h-3.5" />
              <span>{isRtl ? 'إضافة' : 'Add'}</span>
            </button>
          )}

          {/* … More */}
          {moreActionTrack && (
            <button
              type="button"
              onClick={(e) => openContextMenu(e, 'track', moreActionTrack)}
              className="h-9 w-9 rounded-full flex items-center justify-center text-ink-muted hover:text-ink hover:bg-surface-hover transition-colors cursor-pointer"
              title={isRtl ? 'خيارات إضافية' : 'More options'}
            >
              <SFSymbol name="ellipsis" className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {allSongs.length === 0 ? (
        <EmptyState icon="music.note" title={isRtl ? 'لا توجد أغانٍ بعد' : 'No songs yet'} message={isRtl ? 'الأغاني التي تحفظها تظهر هنا.' : 'Songs you save appear here.'} />
      ) : (
        <div className="space-y-3">
          {/* Table Header */}
          <div
            className="flex items-center px-3 py-2 text-xs font-semibold select-none border-b border-tint mb-1 text-ink-muted"
          >
            <span className="flex items-center gap-2 min-w-0 flex-[2_2_0%] pe-4">{isRtl ? 'الأغنية' : 'Song'}</span>
            <span className="flex-[1.2_1.2_0%] min-w-0 pe-4 hidden sm:block">{isRtl ? 'الفنان' : 'Artist'}</span>
            <span className="flex-[1.2_1.2_0%] min-w-0 pe-4 hidden md:block">{isRtl ? 'الألبوم' : 'Album'}</span>
            <span className="w-24 shrink-0 text-end pe-4 hidden lg:block">{isRtl ? 'الاستماع' : 'Listened'}</span>
            <span className="w-24 shrink-0 text-end pe-2">{isRtl ? 'المدة' : 'Time'}</span>
          </div>

          {/* Table Body: 4-column modern track rows */}
          <VirtualList
            items={filteredSongs}
            rowHeight={TRACK_ROW_HEIGHT}
            gap={2}
            getKey={(tr, idx) => `song_${tr.id || ''}_${idx}`}
            renderItem={(tr, idx) => {
              const isCurrent = Boolean(currentTrack?.t === tr.t && currentTrack?.a === tr.a);
              const listenStat = getStats(tr);
              return (
                <TrackRow
                  track={tr}
                  index={idx}
                  listId="songs_library"
                  trackList={filteredSongs}
                  isPlaying={isPlaying && isCurrent}
                  isCurrentTrack={isCurrent}
                  isLiked={isTrackLiked(likedTrackIds, tr)}
                  showListens
                  playCount={listenStat?.plays}
                  lastPlayedMs={listenStat?.lastPlayedMs}
                  language={language}
                  {...rowHandlers}
                />
              );
            }}
          />

          {/* Footer: count + runtime */}
          {allSongs.length > 0 && (
            <div className="release-meta pt-4">
              <p>
                {allSongs.length} {isRtl ? 'أغنية' : 'songs'}{totalMinutes > 0 ? `, ${totalMinutes} ${isRtl ? 'دقيقة' : 'minutes'}` : ''}
              </p>
              <p>{isRtl ? 'مكتبتك الموسيقية' : 'Your music library'}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
