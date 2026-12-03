import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useUser } from '../../context/UserContext';
import type { SearchFilter } from '../../utils/catalogSearchQuery';
import { readPref, DISPLAY_PREF_KEYS } from '../../utils/displayPrefs';

type Kind = 'track' | 'artist' | 'album';
type Match = { id: string; name: string; artist?: string; album?: string; coverUrl?: string; explicit?: boolean; kind: Kind };

const support: Record<Kind, SearchFilter['field'][]> = {
  album: ['album', 'artist', 'label', 'year', 'tag'],
  track: ['album', 'artist', 'track', 'genre', 'year'],
  artist: ['artist', 'genre'],
};

export function SpotifyFilteredSearch({ query, filters }: { query: string; filters: SearchFilter[] }) {
  const { user } = useUser();
  const { openAlbumPage, openArtistPage, playTrack, language } = usePlayerStatic();
  const ar = language === 'ar';
  const [results, setResults] = useState<Match[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const kinds = (Object.keys(support) as Kind[]).filter(kind => filters.every(filter => support[kind].includes(filter.field)));
  const kindsKey = kinds.join(',');

  useEffect(() => {
    if (!user.spotifyConnected || !kindsKey) return;
    let active = true;
    setResults([]);
    setFailed(false);
    setLoading(true);
    void Promise.allSettled(kindsKey.split(',').map(kind =>
      invoke<Omit<Match, 'kind'>[]>('search_connected_spotify_catalog', { query, kind })
        .then(rows => {
          if (active) setResults(previous => [...previous, ...rows.map(row => ({ ...row, kind: kind as Kind }))]);
        }),
    )).then(outcomes => {
      if (!active) return;
      setFailed(outcomes.some(outcome => outcome.status === 'rejected'));
      setLoading(false);
    });
    return () => { active = false; };
  }, [query, kindsKey, user.id, user.spotifyConnected]);

  if (!kinds.length) return <p className="text-xs text-ink-muted">{ar ? 'لا يدعم Spotify هذه المجموعة من الفلاتر لنوع واحد من النتائج.' : 'Spotify cannot apply this combination of filters to a single result type.'}</p>;
  if (!user.spotifyConnected) return <p className="text-xs text-ink-muted">{ar ? 'اربط Spotify لاستخدام فلاتر الكتالوج.' : 'Connect Spotify for provider-side catalog filters.'}</p>;
  const hideExplicit = readPref(DISPLAY_PREF_KEYS.hideExplicit, 'false') === 'true';
  return (
    <section className="space-y-2" aria-busy={loading}>
      <h3 className="text-lg font-special">Spotify</h3>
      {results.filter(item => !hideExplicit || !item.explicit).map(item => (
        <button key={item.kind + item.id} type="button" className="block rounded-control bg-surface-hover px-3 py-2 text-start" onClick={() => {
          if (item.kind === 'artist') openArtistPage({ id: 'sp_' + item.id, name: item.name });
          else if (item.kind === 'album') openAlbumPage({ id: 'sp_' + item.id, album: item.name, artist: item.artist ?? '' });
          else playTrack({ id: 'sp_' + item.id, t: item.name, a: item.artist ?? '', album: item.album, coverUrl: item.coverUrl, explicit: item.explicit, sourcePlatform: 'spotify' });
        }}>{item.name}{item.artist ? ' / ' + item.artist : ''}</button>
      ))}
      {loading && <p role="status">{ar ? 'جارٍ البحث في Spotify…' : 'Searching Spotify…'}</p>}
      {failed && <p role="status">{ar ? 'بحث Spotify غير متاح. تحقّق من الربط في الإعدادات.' : 'Spotify search is unavailable. Check your connection in Settings.'}</p>}
      {!loading && !failed && !results.length && <p>{ar ? 'لا توجد نتائج مطابقة في Spotify.' : 'No Spotify matches.'}</p>}
    </section>
  );
}
