import { Art } from './common/Art';
import React, { useState, useEffect } from 'react';
import { Track, DailyMixData } from '../types';
import { TauriBackendService } from '../utils/tauriBackend';
import { fetchLfmRecentTracks, fetchLfmTopArtists } from '../services/lastfmService';
import { isLegitArtist, extractRealArtistAndTitle, looksLikePlatformId } from '../utils/artistFilter';
import { useOpenDailyMix } from '../hooks/useOpenDailyMix';
import { usePlayerStatic } from '../context/PlayerContext';
import { dataCache, CACHE_TTL } from '../utils/dataCache';
import { MIX_GRADIENTS } from '../utils/mixTones';

interface DailyMixesSectionProps {
  recentlyPlayed: Track[];
  likedTracks: Track[];
  lastfmUsername?: string | null;
  lastfmConnected?: boolean;
  language?: string;
}

export const DailyMixesSection: React.FC<DailyMixesSectionProps> = ({
  recentlyPlayed,
  likedTracks,
  lastfmUsername,
  lastfmConnected,
  language = 'en',
}) => {
  const openDailyMix = useOpenDailyMix();
  const { openContextMenu } = usePlayerStatic();
  const cacheKey = `daily_mixes_${lastfmConnected && lastfmUsername ? lastfmUsername.trim().toLowerCase() : 'local'}`;
  const initialCached = dataCache.get<DailyMixData[]>(cacheKey);

  const [mixes, setMixes] = useState<DailyMixData[]>(() => initialCached || []);
  const [isLoading, setIsLoading] = useState(!initialCached);
  const [buildError, setBuildError] = useState<unknown>(null);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let isMounted = true;

    async function buildMixes() {
      const cached = dataCache.get<DailyMixData[]>(cacheKey);
      if (cached && cached.length > 0) {
        if (isMounted) {
          setMixes(cached);
          setIsLoading(false);
        }
        return;
      }

      setIsLoading(true);

      // Collect seeds from recently played, liked songs, and Last.fm
      const seeds: { title: string; artist: string; cover?: string; id?: string }[] = [];
      const seenArtists = new Set<string>();

      // 1. Last.fm seeds if connected
      if (lastfmConnected && lastfmUsername?.trim()) {
        try {
          const [lfmTop, lfmRecent] = await Promise.all([
            fetchLfmTopArtists(lastfmUsername.trim(), '1month', 6).catch(() => []),
            fetchLfmRecentTracks(lastfmUsername.trim(), 15).catch(() => []),
          ]);

          for (const topArt of lfmTop) {
            const clean = topArt.name.trim();
            if (isLegitArtist(clean) && !seenArtists.has(clean.toLowerCase())) {
              seenArtists.add(clean.toLowerCase());
              seeds.push({
                title: `${clean} Mix`,
                artist: clean,
                cover: topArt.imageUrl,
              });
              if (seeds.length >= 4) break;
            }
          }

          if (seeds.length < 4) {
            for (const rec of lfmRecent) {
              const { artist } = extractRealArtistAndTitle(rec.a, rec.t);
              if (isLegitArtist(artist) && !seenArtists.has(artist.toLowerCase())) {
                seenArtists.add(artist.toLowerCase());
                seeds.push({
                  title: rec.t,
                  artist,
                  cover: rec.coverUrl,
                  id: rec.id,
                });
                if (seeds.length >= 4) break;
              }
            }
          }
        } catch { }
      }

      // 2. Local app history seeds
      const pool = [...recentlyPlayed, ...likedTracks];
      for (const item of pool) {
        if (seeds.length >= 4) break;
        const { artist } = extractRealArtistAndTitle(item.a, item.t);
        if (isLegitArtist(artist) && !seenArtists.has(artist.toLowerCase())) {
          seenArtists.add(artist.toLowerCase());
          seeds.push({
            title: item.t,
            artist,
            cover: item.coverUrl,
            id: item.id,
          });
        }
      }

      // Fallback default seeds if user history is brand new
      if (seeds.length === 0) {
        seeds.push({ title: 'Popular Beats', artist: 'Lofi Girl' });
        seeds.push({ title: 'Electronic Vibes', artist: 'Daft Punk' });
        seeds.push({ title: 'Hip-Hop Hits', artist: 'Drake' });
        seeds.push({ title: 'Indie Gems', artist: 'Tame Impala' });
      }

      const generatedMixes: DailyMixData[] = [];

      for (let idx = 0; idx < seeds.length; idx++) {
        const seed = seeds[idx];
        let mixTracks: Track[] = [];

        // Approach A: Fetch related tracks via SoundCloud station algorithm
        try {
          if (seed.id) {
            mixTracks = await TauriBackendService.getSoundCloudRelatedTracks(seed.id);
          }
          if (!mixTracks || mixTracks.length < 5) {
            mixTracks = await TauriBackendService.searchSoundCloudTracks(seed.artist);
          }
        } catch {
          mixTracks = [];
        }

        const bgGradient = MIX_GRADIENTS[idx % MIX_GRADIENTS.length];

        // Filter out tracks with unresolved platform IDs as titles
        const resolvedTracks = mixTracks.filter(t => !looksLikePlatformId(t.t) && t.a !== 'Unknown');
        // Build description from resolved artist names only
        const descArtists = resolvedTracks
          .slice(0, 3)
          .map(t => t.a)
          .filter(a => a && a !== 'Unknown' && !looksLikePlatformId(a));

        generatedMixes.push({
          id: `daily_mix_${idx + 1}`,
          title: `Daily Mix ${idx + 1}`,
          artistSeed: seed.artist,
          coverUrl: seed.cover || resolvedTracks[0]?.coverUrl || mixTracks[0]?.coverUrl,
          bgGradient,
          description: descArtists.length > 0
            ? `${seed.artist}, ${descArtists.join(', ')} and more`
            : `${seed.artist} and more`,
          tracks: resolvedTracks.length > 0 ? resolvedTracks.slice(0, 25) : mixTracks.slice(0, 25),
        });
      }

      if (generatedMixes.length > 0) {
        dataCache.set(cacheKey, generatedMixes, CACHE_TTL.CATALOG_METADATA);
      }

      if (isMounted) {
        setMixes(generatedMixes);
        setIsLoading(false);
      }
    }

    buildMixes().catch((err) => {
      if (isMounted) {
        setBuildError(err);
        setIsLoading(false);
      }
    });

    return () => {
      isMounted = false;
    };
  }, [cacheKey, recentlyPlayed.length, likedTracks.length, lastfmConnected, lastfmUsername, retryKey]);

  if (isLoading) {
    return (
      <div className="space-y-4">
        <h2 className="text-2xl font-semibold font-special flex items-center gap-2 text-ink">
          <span>{language === 'ar' ? 'الميكس اليومي' : 'Daily mixes'}</span>
        </h2>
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
        <h2 className="text-2xl font-semibold font-special text-ink">
          {language === 'ar' ? 'الميكس اليومي' : 'Daily mixes'}
        </h2>
      </div>
      {buildError != null && mixes.length === 0 && (
        <div role="alert" className="flex items-center gap-3 ak-frame ak-frame-control/3 card-surface text-sm text-ink-muted">
          <span className="min-w-0 flex-1 truncate">{buildError instanceof Error && buildError.message ? buildError.message : (language === 'ar' ? 'تعذر التحميل' : 'Couldn’t load this section')}</span>
          <button onClick={() => { setBuildError(null); setRetryKey((k) => k + 1); }} className="shrink-0 rounded-control bg-surface-hover px-3 py-1.5 font-medium transition-colors hover:opacity-80 text-ink">{language === 'ar' ? 'إعادة المحاولة' : 'Retry'}</button>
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
            {/* content */}
            <figure className="w-full aspect-[1.75/1] ak-frame ak-frame-2xl/5 relative flex flex-col justify-between overflow-hidden shadow-lg ak-frame-border border-white/10 select-none">
              {/* Background Image / Gradient */}
              <div className={`absolute inset-0 bg-gradient-to-br ${mix.bgGradient} opacity-90 transition-opacity`} />
              {mix.coverUrl && (
                <Art
                  src={mix.coverUrl}
                  alt={mix.title}
                  className="absolute inset-0 w-full h-full object-cover mix-blend-overlay opacity-40 transition-transform duration-300"
                />
              )}
              <div className="absolute inset-0 bg-black/20" />

              {/* Title & Info */}
              <div className="relative z-10 space-y-1.5 mt-auto">
                <h3 className="text-xl font-semibold text-white drop-shadow-md font-special">
                  {mix.title}
                </h3>
                <p className="text-xs text-white/80 line-clamp-2 drop-shadow font-normal">
                  {mix.description}
                </p>
              </div>
            </figure>

            {/* 8 empty divs needed for the 3D effect */}
            <div></div>
            <div></div>
            <div></div>
            <div></div>
            <div></div>
            <div></div>
            <div></div>
            <div></div>
          </div>
        ))}
      </div>

    </div>
  );
};
