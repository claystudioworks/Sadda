import React from 'react';
import { SADDA_PICKS } from '../data/saddaPicks';
import { SaddaPickCard } from './SaddaPickCard';
import { useOpenSaddaPick } from '../hooks/useOpenSaddaPick';

interface SaddaPicksSectionProps {
  language?: string;
  onShowAll?: () => void;
}

/**
 * "Sadda Picks" — hand-curated artist playlists picked by the Sadda team.
 * Rendered on the home view between Daily Mixes and Recommended Stations.
 * Clicking a card opens the artist's playlist as a full playlist page.
 */
export const SaddaPicksSection: React.FC<SaddaPicksSectionProps> = ({
  language = 'en',
  onShowAll,
}) => {
  const { openPick, openingId } = useOpenSaddaPick();
  const featured = SADDA_PICKS.slice(0, 4);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2
          className="text-2xl font-semibold font-special text-ink"
        >
          {language === 'ar' ? 'اختيارات سعدا' : 'Sadda Picks'}
        </h2>
        {onShowAll && (
          <button
            onClick={onShowAll}
            className="text-xs sm:text-sm font-semibold text-ink-muted hover:text-ink hover:underline transition-colors cursor-pointer"
          >
            {language === 'ar' ? 'عرض الكل' : 'Show all'}
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-6">
        {featured.map((pick) => (
          <SaddaPickCard
            key={pick.id}
            pick={pick}
            opening={openingId === pick.id}
            onOpen={openPick}
          />
        ))}
      </div>
    </div>
  );
};
