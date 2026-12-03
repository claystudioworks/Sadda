import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { useUser } from '../context/UserContext';
import { usePlayerStatic } from '../context/PlayerContext';
import { useOpenDailyMix } from '../hooks/useOpenDailyMix';
import { dailyMixesQuery } from '../services/sonoraHome';
import type { Track } from '../types';
import { Art } from './common/Art';

interface DailyMixesSectionProps {
  recentlyPlayed: Track[];
  likedTracks: Track[];
  language?: string;
}

export const DailyMixesSection: React.FC<DailyMixesSectionProps> = ({ recentlyPlayed, likedTracks, language = 'en' }) => {
  const openDailyMix = useOpenDailyMix();
  const { openContextMenu } = usePlayerStatic();
  const { user } = useUser();
  const { data: mixes = [], isLoading, error, refetch } = useQuery(dailyMixesQuery(user.id, {
    recentlyPlayed, likedTracks, lastfmUsername: user.lastfmUsername, lastfmConnected: user.lastfmConnected,
  }));
  const title = language === 'ar' ? 'الميكس اليومي' : 'Daily mixes';

  if (isLoading) {
    return (
      <div className="space-y-4">
        <h2 className="text-2xl font-semibold font-special flex items-center gap-2 text-ink">{title}</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="aspect-[1.75/1] ak-frame ak-frame-control/4 skeleton flex flex-col justify-end">
              <div className="h-4 w-2/3 bg-surface-active rounded mb-2" />
              <div className="h-3 w-full bg-surface-active rounded" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-semibold font-special text-ink">{title}</h2>
      </div>
      {error && mixes.length === 0 && (
        <div role="alert" className="flex items-center gap-3 ak-frame ak-frame-control/3 card-surface text-sm text-ink-muted">
          <span className="min-w-0 flex-1 truncate">{error.message || (language === 'ar' ? 'تعذر التحميل' : 'Couldn’t load this section')}</span>
          <button onClick={() => void refetch()} className="shrink-0 rounded-control bg-surface-hover px-3 py-1.5 font-medium transition-colors hover:opacity-80 text-ink">{language === 'ar' ? 'إعادة المحاولة' : 'Retry'}</button>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-6">
        {mixes.map((mix) => (
          <div
            key={mix.id}
            onClick={() => openDailyMix(mix)}
            onContextMenu={(e) => openContextMenu(e, 'mix', mix)}
            className="hover-3d cursor-pointer w-full"
          >
            <figure className="w-full aspect-[1.75/1] ak-frame ak-frame-2xl/5 relative flex flex-col justify-between overflow-hidden shadow-lg ak-frame-border border-white/10 select-none">
              <div className={`absolute inset-0 bg-gradient-to-br ${mix.bgGradient} opacity-90 transition-opacity`} />
              {mix.coverUrl && <Art src={mix.coverUrl} alt={mix.title} className="absolute inset-0 w-full h-full object-cover mix-blend-overlay opacity-40 transition-transform duration-300" />}
              <div className="absolute inset-0 bg-black/20" />
              <div className="relative z-10 space-y-1.5 mt-auto">
                <h3 className="text-xl font-semibold text-white drop-shadow-md font-special">{mix.title}</h3>
                <p className="text-xs text-white/80 line-clamp-2 drop-shadow font-normal">{mix.description}</p>
              </div>
            </figure>
            {/* Eight hit areas for the 3D hover effect. */}
            {Array.from({ length: 8 }, (_, index) => <div key={index} />)}
          </div>
        ))}
      </div>
    </div>
  );
};
