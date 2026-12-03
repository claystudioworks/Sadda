import React, { useState, useMemo } from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useUser } from '../../context/UserContext';
import { generateRecommendedStations } from '../../services/recommendationEngine';
import { useQuery } from '@tanstack/react-query';
import { accountQueryKey } from '../../services/queryClient';
import { playbackTrackKey } from '../../utils/identity';
import { EmptyState } from '../common/EmptyState';
import { CACHE_TTL } from '../../utils/dataCache';
import { StationCard } from '../StationCard';
import { useOpenStation } from '../../hooks/useOpenStation';
import { SearchInput } from '../common/SearchInput';

export const StationsPage: React.FC = () => {
  const { recentlyPlayed, playlists, language } = usePlayerStatic();
  const openStation = useOpenStation();
  const { user } = useUser();
  const [searchQuery, setSearchQuery] = useState('');

  const likedTracks = useMemo(() => [
    ...((playlists.find((p) => p.id === 'liked_songs')?.customTracks) || []),
  ], [playlists]);

  const lastfmUsername = user.lastfmConnected ? user.lastfmUsername : null;
  const { data: cachedStations, isLoading } = useQuery({
    queryKey: accountQueryKey(user.id, 'stations', lastfmUsername, recentlyPlayed.length, likedTracks.length,
      recentlyPlayed[0] && playbackTrackKey(recentlyPlayed[0])),
    queryFn: () => generateRecommendedStations(recentlyPlayed, likedTracks, 18, lastfmUsername),
    staleTime: CACHE_TTL.STATIONS,
  });

  const stations = cachedStations || [];

  const filteredStations = stations.filter((s) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return s.title.toLowerCase().includes(q) || s.subtitle.toLowerCase().includes(q) || s.artistSeed.toLowerCase().includes(q);
  });

  return (
    <section className="space-y-6 select-none animate-fade-in pb-12">
      {/* Header */}
      <div className="page-heading-row">
        <h1 className="page-title font-special">
          {language === 'ar' ? 'الراديو' : 'Radio'}
        </h1>

        {/* Search inside stations */}
        <div className="w-full sm:w-64">
          <SearchInput
            inputSize="sm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onClear={() => setSearchQuery('')}
            placeholder={language === 'ar' ? 'بحث في المحطات' : 'Search stations'}
            showShortcut={false}
            wrapperClassName="rounded-full"
          />
        </div>
      </div>

      {/* Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5" aria-busy="true">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i}>
              <div className="relative w-full aspect-[1.6/1] rounded-2xl skeleton">
                <div className="absolute left-1/2 top-1/2 w-[38%] aspect-square -translate-x-1/2 -translate-y-[54%] rounded-xl bg-white/[0.04]" />
              </div>
              <div className="skeleton h-3.5 rounded-control mt-3" style={{ width: `${48 + ((i * 11) % 24)}%` }} />
              <div className="skeleton h-3 rounded-control mt-1.5" style={{ width: `${62 + ((i * 7) % 20)}%` }} />
            </div>
          ))}
        </div>
      ) : filteredStations.length === 0 ? (
        <EmptyState icon="dot.radiowaves.left.and.right" title={language === 'ar' ? 'لم يتم العثور على محطات تطابق بحثك.' : 'No stations found matching your search.'} />
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-5 gap-y-7">
          {filteredStations.map((st) => (
            <StationCard
              key={st.id}
              station={st}
              onClick={(station) => openStation(station)}
            />
          ))}
        </div>
      )}

    </section>
  );
};
