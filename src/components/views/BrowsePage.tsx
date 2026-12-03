import { useCallback } from 'react';
import { useState } from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { requestSettingsTab } from '../../navigation/settingsTab';
import { openExternalUrl } from '../../utils/tauriBackend';
import { SpotifyHome } from '../home/SpotifyHome';

export function BrowsePage() {
  const { currentView, language, setCurrentView, openArtistPage } = usePlayerStatic();
  const [spotifyAvailable, setSpotifyAvailable] = useState(false);
  const openCategory = useCallback((id: string) => setCurrentView(`browse-spotify:${encodeURIComponent(id)}`), [setCurrentView]);
  const categoryId = currentView.startsWith('browse-spotify:') ? new URLSearchParams('id=' + currentView.slice('browse-spotify:'.length)).get('id') ?? undefined : undefined;
  const ar = language === 'ar';
  const pages = [
    ['genres', ar ? 'الأنواع والأمزجة' : 'Moods & Genres'],
    ['new', ar ? 'الإصدارات الجديدة والقوائم' : 'New Releases & Charts'],
    ['browse-spotify', 'Spotify'],
    ['browse-upcoming', ar ? 'الإصدارات القادمة' : 'Upcoming Releases'],
    ['browse-events', ar ? 'الحفلات' : 'Live Events'],
  ] as const;
  const title = pages.find(([view]) => view === currentView)?.[1] ?? (ar ? 'تصفح' : 'Browse');

  return (
    <section className="space-y-6">
      <h1 className="page-title font-special">{title}</h1>
      {currentView === 'browse' ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {pages.map(([view, label]) => (
            <button key={view} type="button" className="card-surface rounded-control border border-tint p-5 text-start font-semibold hover:bg-surface-hover focus-visible:outline-2" onClick={() => setCurrentView(view)}>
              {label}
            </button>
          ))}
        </div>
      ) : (currentView === 'browse-spotify' || categoryId) ? (
        <>
          {!spotifyAvailable && (
            <button type="button" className="text-sm text-link hover:underline" onClick={() => { requestSettingsTab('sources'); setCurrentView('settings'); }}>
              {ar ? 'إعداد Spotify في المصادر' : 'Manage Spotify connection'}
            </button>
          )}
          <SpotifyHome categoryId={categoryId} onOpenCategory={openCategory} onBack={() => setCurrentView('browse-spotify')} onAvailable={setSpotifyAvailable} onInspectArtist={(target) => {
            if (typeof target === 'string') openArtistPage(target);
            else if ('t' in target) openArtistPage(target.a);
            else openArtistPage(target);
          }} />
        </>
      ) : (
        <button type="button" className="text-sm text-link hover:underline" onClick={() => void openExternalUrl(
          currentView === 'browse-events'
            ? 'https://open.spotify.com/concerts'
            : 'https://open.spotify.com/upcoming-releases',
        )}>
          {ar ? 'فتح في Spotify' : 'Open in Spotify'}
        </button>
      )}
    </section>
  );
}
