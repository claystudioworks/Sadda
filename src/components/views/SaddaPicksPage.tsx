import React from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { SADDA_PICKS } from '../../data/saddaPicks';
import { SaddaPickCard } from '../SaddaPickCard';
import { useOpenSaddaPick } from '../../hooks/useOpenSaddaPick';

/**
 * Sadda Picks full page — every artist playlist hand-picked by the Sadda team.
 * Opened via "Show all" on the home section (view: 'sada-picks').
 * Clicking an artist opens their playlist as a full playlist page.
 */
export const SaddaPicksPage: React.FC = () => {
  const { language } = usePlayerStatic();
  const isRtl = language === 'ar';
  const { openPick, openingId } = useOpenSaddaPick();

  return (
    <div className="space-y-8 pb-20 animate-fade-in">
      {/* Page Header */}
      <div className="border-b border-tint pb-4">
        <h1 className="page-title font-special">
          {isRtl ? 'اختيارات سعدا' : 'Sadda Picks'}
        </h1>
      </div>

      {/* All Artist Playlists */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-6">
        {SADDA_PICKS.map((pick) => (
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
