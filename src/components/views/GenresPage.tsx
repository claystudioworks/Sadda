import { YouTubeService } from '../../services/youtubeService';
import React, { useEffect, useState } from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { TauriBackendService } from '../../utils/tauriBackend';
import { Art } from '../common/Art';
import { SFSymbol } from '../icons/SFSymbol';
import { Track } from '../../types';
import { createLogger } from '../../utils/logger';

const log = createLogger('GenresPage');

interface GenreItem { id: string; name: string }
interface GenreSectionItem {
  kind: string; id: string; name: string; artist: string;
  t: string; a: string; d: string; durationSec?: number | null; coverUrl: string;
}
interface GenreSection { title: string; items: GenreSectionItem[] }

/** Moods & genres browser (YouTube Music `FEmusic_moods_and_genres`).
 * Backend (`fetch_ytmusic_genres` / `fetch_ytmusic_genre_page`) is
 * country-aware via the InnerTube region and cached 30 min per territory —
 * the Sonora `genres.rs` home/genres pattern ported in the sonora-port. */
export const GenresPage: React.FC = () => {
  const { language, playTrack, inspectArtist, openAlbumPage, currentView, setCurrentView, openMix } = usePlayerStatic();
  const isRtl = language === 'ar';
  const [genres, setGenres] = useState<GenreItem[]>([]);
  const [loading, setLoading] = useState(true);
  const selected = genres.find(genre => currentView === `browse-genre:${encodeURIComponent(genre.id)}`) ?? null;
  const [sections, setSections] = useState<GenreSection[]>([]);
  const [sectionsLoading, setSectionsLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await TauriBackendService.fetchYTMusicGenres();
        if (!cancelled && list) setGenres(list);
      } catch (e) { log.warn('fetch genres failed', e); }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!selected) return;
    let active = true;
    setSectionsLoading(true);
    TauriBackendService.fetchYTMusicGenrePage(selected.id).then(result => {
      if (active) setSections(result ?? []);
    }).catch(error => log.warn('fetch genre page failed', error)).finally(() => {
      if (active) setSectionsLoading(false);
    });
    return () => { active = false; };
  }, [selected]);

  const openGenre = (genre: GenreItem) => setCurrentView(`browse-genre:${encodeURIComponent(genre.id)}`);

  const playItem = (it: GenreSectionItem, siblings: GenreSectionItem[]) => {
    const toTrack = (x: GenreSectionItem): Track => ({
      id: x.id, t: x.name || x.t, a: x.artist || x.a, d: x.d || '',
      album: undefined, durationSec: x.durationSec ?? undefined,
      coverUrl: x.coverUrl,
    } as Track);
    const queue = siblings.filter((s) => s.kind === 'song').map(toTrack);
    const track = toTrack(it);
    const idx = Math.max(0, queue.findIndex((t) => t.id === track.id));
    playTrack(track, queue.length > 0 ? queue : [track], queue.length > 0 ? idx : 0);
  };

  const openItem = (it: GenreSectionItem) => {
    try {
      if (it.kind === 'artist') inspectArtist(it.name || it.artist);
      else if (it.kind === 'album') openAlbumPage({ id: it.id, album: it.name, artist: it.artist });
      else if (it.kind === 'playlist' && /^[\w-]+$/.test(it.id)) {
        void YouTubeService.resolveYouTubeLink('https://music.youtube.com/playlist?list=' + it.id).then(result => {
          if (result?.tracks.length) openMix({ id: it.id, title: result.title || it.name, artistSeed: 'YouTube Music', description: result.description ?? '', coverUrl: result.artwork_url, bgGradient: '', tracks: result.tracks });
        });
      }
    } catch { /* display-only fallback */ }
  };

  return (
    <div className="space-y-8 pb-20 animate-fade-in">
      <div className="flex items-center justify-between border-b border-tint pb-4">
        <div>
          <h1 className="page-title font-special">
            {isRtl ? 'الأنواع الموسيقية' : 'Genres'}
          </h1>
        </div>
        {selected && (
          <button onClick={() => { setCurrentView('genres'); }} className="text-xs font-semibold px-3 py-1.5 rounded-xl bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/15 cursor-pointer">
            {isRtl ? '← كل الأنواع' : '← All genres'}
          </button>
        )}
      </div>

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {[...Array(8)].map((_, i) => (
            <div key={i} className="h-16 rounded-2xl skeleton" />
          ))}
        </div>
      ) : !selected ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
          {genres.map((g) => (
            <button
              key={g.id}
              onClick={() => openGenre(g)}
              className="group text-start ak-frame ak-frame-2xl/4 bg-black/[0.04] dark:bg-white/[0.06] ak-frame-border border-tint-strong hover:bg-black/[0.08] dark:hover:bg-white/[0.1] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-sm">{g.name}</span>
                <SFSymbol name="chevron.right" className="w-4 h-4 opacity-40 group-hover:opacity-100 transition-opacity" />
              </div>
            </button>
          ))}
          {genres.length === 0 && (
            <p className="text-sm text-ink-faint col-span-full">{isRtl ? 'تعذر تحميل الأنواع' : 'Could not load genres.'}</p>
          )}
        </div>
      ) : (
        <div className="space-y-8">
          <h2 className="text-xl font-semibold">{selected.name}</h2>
          {sectionsLoading && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              {[...Array(4)].map((_, i) => (
                <div key={i} className="aspect-square rounded-xl skeleton" />
              ))}
            </div>
          )}
          {sections.map((sec) => (
            <section key={sec.title}>
              <h3 className="text-base font-semibold mb-3">{sec.title}</h3>
              <div role="region" aria-label="Genres" tabIndex={0} className="flex gap-3 overflow-x-auto pb-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 rounded">
                {sec.items.map((it) => (
                  <div
                    key={it.id + it.name}
                    onClick={() => (it.kind === 'song' ? playItem(it, sec.items) : openItem(it))}
                    className="shrink-0 w-36 rounded-xl overflow-hidden bg-black/[0.04] dark:bg-white/[0.06] border border-tint-strong cursor-pointer hover:bg-black/[0.08] dark:hover:bg-white/[0.1] transition-colors"
                  >
                    <Art src={it.coverUrl} alt={it.name} className="w-36 h-36 object-cover" />
                    <div className="p-2">
                      <p className="text-xs font-semibold truncate">{it.name}</p>
                      <p className="text-2xs text-ink-faint truncate">{it.artist}</p>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
          {!sectionsLoading && sections.length === 0 && (
            <p className="text-sm text-ink-faint">{isRtl ? 'لا يوجد محتوى' : 'No content.'}</p>
          )}
        </div>
      )}
    </div>
  );
};
