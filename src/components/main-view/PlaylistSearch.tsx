import { useEffect, useState } from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useUser } from '../../context/UserContext';
import { invoke } from '@tauri-apps/api/core';
import { Art } from '../common/Art';
import { searchSoundCloudPlaylists } from '../../utils/backend/soundcloud';
import { loadSpotifyPlaylist } from '../../utils/spotifyBrowse';
import { SoundCloudService } from '../../services/soundcloudService';

interface CatalogPlaylist {
  id: string;
  title: string;
  source: 'Spotify' | 'SoundCloud';
  url?: string;
  coverUrl?: string;
  creator?: string;
}

function spotifyPage(query: string, offset: number) {
  return invoke<{ items: Omit<CatalogPlaylist, 'source'>[]; nextOffset: number | null }>(
    'search_connected_spotify_playlists', { query, offset },
  );
}

export function PlaylistSearch({ query, compact }: { query: string; compact: boolean }) {
  const { playlists, openPlaylist, openMix, language } = usePlayerStatic();
  const { user } = useUser();
  const [results, setResults] = useState<CatalogPlaylist[]>([]);
  const [pending, setPending] = useState(0);
  const [offset, setOffset] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState(false);
  const ar = language === 'ar';

  useEffect(() => {
    let active = true;
    setResults([]);
    setOffset(null);
    setError(false);
    const providers: Promise<CatalogPlaylist[]>[] = [
      searchSoundCloudPlaylists(query).then(payload => {
        const rows = Array.isArray(payload) ? payload : payload?.collection ?? [];
        return rows.flatMap((row: { id?: number | string; title?: string; permalink_url?: string }) =>
          row.id && row.title && row.permalink_url && SoundCloudService.isSoundCloudUrl(row.permalink_url)
            ? [{ id: String(row.id), title: row.title, url: row.permalink_url, source: 'SoundCloud' as const }] : []);
      }),
    ];
    if (user.spotifyConnected) {
      providers.push(spotifyPage(query, 0).then(page => {
        if (active) setOffset(page.nextOffset);
        return page.items.map(item => ({ ...item, source: 'Spotify' }));
      }));
    }
    setPending(providers.length);
    for (const request of providers) {
      void request.then(rows => {
        if (active) setResults(previous => [...previous, ...rows]);
      }).catch(() => {
        if (active) setError(true);
      }).finally(() => {
        if (active) setPending(count => count - 1);
      });
    }
    return () => { active = false; };
  }, [query, user.id, user.spotifyConnected]);

  const needle = query.trim().toLocaleLowerCase();
  const local = playlists.filter(item => item.title.toLocaleLowerCase().includes(needle));
  const distinct = [...new Map(results.map(row => [row.source + ':' + row.id, row])).values()];
  if (compact && !local.length && !distinct.length) return null;
  const loadMore = async () => {
    if (offset === null || loadingMore) return;
    setLoadingMore(true);
    setError(false);
    try {
      const page = await spotifyPage(query, offset);
      setResults(previous => [...previous, ...page.items.map(item => ({ ...item, source: 'Spotify' as const }))]);
      setOffset(page.nextOffset);
    } catch {
      setError(true);
    } finally {
      setLoadingMore(false);
    }
  };
  const open = async (item: CatalogPlaylist) => {
    setOpening(true);
    setError(false);
    try {
      if (item.source === 'Spotify') {
        openMix(await loadSpotifyPlaylist(item));
      } else {
        const data = await SoundCloudService.resolveSoundCloudLink(item.url ?? '');
        if (!data?.tracks.length) throw Error('Empty playlist');
        openMix({ id: 'soundcloud_' + item.id, title: data.title, artistSeed: 'SoundCloud', coverUrl: data.artwork_url, description: data.description ?? '', bgGradient: '', tracks: data.tracks });
      }
    } catch {
      setError(true);
    } finally {
      setOpening(false);
    }
  };

  return (
    <section className="space-y-2" aria-busy={pending > 0}>
      <h3 className="text-lg font-special">{ar ? 'قوائم التشغيل' : 'Playlists'}</h3>
      <div className="flex flex-wrap gap-2">
        {local.slice(0, compact ? 4 : undefined).map(item => (
          <button key={item.id} type="button" className="rounded-control bg-surface-hover px-3 py-2 text-sm" onClick={() => openPlaylist(item.id)}>{item.title} · Sadda</button>
        ))}
        {distinct.slice(0, compact ? 4 : undefined).map(item => (
          <button key={item.source + item.id} type="button" disabled={opening} className="rounded-control bg-surface-hover px-3 py-2 text-sm" onClick={() => void open(item)}>{item.title} · {item.source}</button>
        ))}
      </div>
      {!compact && offset !== null && <button type="button" disabled={loadingMore} className="text-sm text-link" onClick={() => void loadMore()}>{loadingMore ? 'Loading...' : 'More Spotify playlists'}</button>}
      {pending > 0 && <p role="status" className="text-xs text-ink-muted">{ar ? 'جارٍ البحث…' : 'Searching playlists…'}</p>}
      {error && <p role="status" className="text-xs text-ink-muted">{ar ? 'تعذر تحميل بعض قوائم التشغيل.' : 'Some playlists could not be loaded.'}</p>}
      {!pending && !error && !local.length && !distinct.length && <p className="text-sm text-ink-muted">{ar ? 'لا توجد قوائم مطابقة.' : 'No matching playlists.'}</p>}
    </section>
  );
}
