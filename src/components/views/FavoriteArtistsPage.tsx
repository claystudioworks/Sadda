import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { accountQueryKey } from '../../services/queryClient';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useUser } from '../../context/UserContext';
import { getFavoriteArtists } from '../../services/favoriteArtists';
import { ArtistCard } from '../ArtistCard';
import { SkeletonGrid } from '../common/Skeleton';
import { EmptyState } from '../common/EmptyState';
import { SearchInput } from '../common/SearchInput';
import { isRealArtistId, playbackTrackKey } from '../../utils/identity';

export const FavoriteArtistsPage: React.FC = () => {
  const { recentlyPlayed, playlists, inspectArtist, language } = usePlayerStatic();
  const { user } = useUser();
  const [searchQuery, setSearchQuery] = useState('');
  const likedTracks = playlists.find((p) => p.id === 'liked_songs')?.customTracks ?? [];
  const lastfmUsername = user.lastfmConnected ? user.lastfmUsername : null;
  const { data: artists = [], isLoading } = useQuery({
    queryKey: accountQueryKey(user.id, 'favorite-artists', 'library', lastfmUsername, recentlyPlayed.length, likedTracks.length,
      recentlyPlayed[0] && playbackTrackKey(recentlyPlayed[0])),
    queryFn: () => getFavoriteArtists({ recentlyPlayed, likedTracks, lastfmUsername, count: 36 }),
  });

  const filteredArtists = artists.filter((a) => {
    if (!searchQuery.trim()) return true;
    return a.name.toLowerCase().includes(searchQuery.toLowerCase());
  });

  return (
    <section className="space-y-6 select-none animate-fade-in pb-12">
      {/* Header */}
      <div className="page-heading-row">
        <div>
          <h1 className="page-title font-special">
            {language === 'ar' ? 'فنانوك المفضلون' : 'Your favorite artists'}
          </h1>
        </div>

        {/* Search input */}
        <div className="w-full sm:w-64">
          <SearchInput
            inputSize="sm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onClear={() => setSearchQuery('')}
            placeholder={language === 'ar' ? 'بحث في الفنانين' : 'Search artists'}
            showShortcut={false}
            wrapperClassName="rounded-full"
          />
        </div>
      </div>

      {/* Grid */}
      {isLoading ? (
        <SkeletonGrid count={12} />
      ) : filteredArtists.length === 0 ? (
        <EmptyState icon="music.mic" title={language === 'ar' ? 'لم يتم العثور على فنانين يطابقون بحثك.' : 'No artists found matching your search.'} />
      ) : (
        <div className="media-grid">
          {filteredArtists.map((artist) => (
            <ArtistCard
              key={artist.id}
              id={isRealArtistId(artist.id) ? artist.id : undefined}
              name={artist.name}
              imageUrl={artist.imageUrl}
              subtitle={artist.playCount ? `${artist.playCount} ${language === 'ar' ? 'مرات تشغيل' : 'plays'}` : undefined}
              onClick={() =>
                isRealArtistId(artist.id)
                  ? inspectArtist({ id: artist.id, name: artist.name, avatar: artist.imageUrl })
                  : inspectArtist(artist.name)
              }
              language={language}
            />
          ))}
        </div>
      )}
    </section>
  );
};
