import React, { useState, useEffect } from 'react';
import { Track } from '../types';
import { generateTopMixes, TopMix } from '../services/recommendation/aggregationService';
import { Art } from './common/Art';
import { useOpenDailyMix } from '../hooks/useOpenDailyMix';
import { usePlayerStatic } from '../context/PlayerContext';
import { looksLikePlatformId } from '../utils/artistFilter';
import { MIX_GRADIENTS } from '../utils/mixTones';

interface Props {
  recentlyPlayed: Track[];
  likedTracks: Track[];
  candidatePool?: Track[];
  language?: string;
}

export const TopMixesSection: React.FC<Props> = ({ recentlyPlayed, likedTracks, candidatePool, language = 'en' }) => {
  const [mixes, setMixes] = useState<TopMix[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [retryKey, setRetryKey] = useState(0);
  const openDailyMix = useOpenDailyMix();
  const { openContextMenu } = usePlayerStatic();

  useEffect(() => {
    let mounted = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await generateTopMixes({ k: 6, allTracksPool: candidatePool, likedTracks, recentlyPlayed });
        if (mounted) setMixes(res);
      } catch (err) { if (mounted) setError(err); } finally { if (mounted) setLoading(false); }
    })();
    return () => { mounted = false; };
  }, [recentlyPlayed.length, likedTracks.length, candidatePool?.length, retryKey]);

  if (loading) {
    return (
      <div className="space-y-3">
        <h2 className="text-xl font-semibold text-ink">{language === 'ar' ? 'الميكسات المفضلة لديك' : 'Your top mixes'}</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4">
          {[1,2,3,4,5,6].map(i => <div key={i} className="aspect-square rounded-control skeleton" />)}
        </div>
      </div>
    );
  }
  if (error && mixes.length === 0) {
    return (
      <div className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold text-ink">{language === 'ar' ? 'الميكسات المفضلة لديك' : 'Your top mixes'}</h2>
        <div role="alert" className="flex items-center gap-3 ak-frame ak-frame-control/3 card-surface text-sm text-ink-muted">
          <span className="min-w-0 flex-1 truncate">{error instanceof Error && error.message ? error.message : (language==='ar'?'تعذر التحميل':'Couldn’t load this section')}</span>
          <button onClick={() => setRetryKey(k => k + 1)} className="shrink-0 rounded-control bg-surface-hover px-3 py-1.5 font-medium transition-colors hover:opacity-80 text-ink">{language==='ar'?'إعادة المحاولة':'Retry'}</button>
        </div>
      </div>
    );
  }
  if (mixes.length === 0) return null;

  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-xl font-semibold text-ink">{language === 'ar' ? 'الميكسات المفضلة لديك' : 'Your top mixes'}</h2>
        <p className="text-xs text-ink-muted hidden sm:block">{language === 'ar' ? 'مجموعات مبنية على مجموعاتك الصوتية + توصيات' : 'Cluster-based, filled with CF/CBF recommendations'}</p>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-6 gap-4">
        {mixes.map(mix => {
          const resolvedArtists = mix.tracks
            .filter(t => t.a && t.a !== 'Unknown' && !looksLikePlatformId(t.a))
            .slice(0, 3)
            .map(t => t.a);
          const descStr = resolvedArtists.length > 0
            ? `${mix.genreTag || 'Mixed'} • ${resolvedArtists.join(', ')} and more`
            : (mix.genreTag || 'Mixed');
          const dailyMix = {
            id: mix.id,
            title: mix.title,
            artistSeed: mix.genreTag || mix.title,
            coverUrl: mix.coverUrl,
            bgGradient: mix.bgGradient || MIX_GRADIENTS[1],
            description: descStr,
            tracks: mix.tracks,
          };
          return (
          <button
            key={mix.id}
            onContextMenu={(e) => openContextMenu(e, 'mix', dailyMix)}
            onClick={() => {
              if (mix.tracks.length === 0) return;
              openDailyMix(dailyMix);
            }}
            className="text-start group"
          >
            <div className={`aspect-square ak-frame ak-frame-control/3 overflow-hidden relative bg-gradient-to-br ${mix.bgGradient || MIX_GRADIENTS[1]} flex flex-col justify-end`}>
              {mix.coverUrl ? (
                <Art src={mix.coverUrl} alt={mix.title} className="absolute inset-0 w-full h-full object-cover opacity-60 group-hover:opacity-80 transition-opacity" />
              ) : null}
              <div className="absolute inset-0 bg-gradient-to-t from-black/70 to-transparent" />
              <div className="relative">
                <p className="text-white font-semibold text-sm leading-tight">{mix.title}</p>
                {mix.genreTag && <p className="text-white/80 text-xs capitalize">{mix.genreTag}</p>}
              </div>
            </div>
            <p className="mt-2 text-xs text-ink-muted line-clamp-2">{resolvedArtists.length > 0 ? resolvedArtists.join(' • ') : 'Personalized mix'} {mix.tracks.length > 3 ? 'and more' : ''}</p>
          </button>
          );
        })}
      </div>
    </div>
  );
};
