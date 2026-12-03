import { useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useUser } from '../../context/UserContext';
import { accountQueryKey } from '../../services/queryClient';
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
  const client = useQueryClient();
  const [opening, setOpening] = useState(false);
  const [failedOpenQuery, setFailedOpenQuery] = useState<string | null>(null);
  const ar = language === 'ar';

  const soundcloud = useQuery({
    queryKey: ['soundcloud', 'playlist-search', query],
    queryFn: async (): Promise<CatalogPlaylist[]> => {
      const payload = await searchSoundCloudPlaylists(query);
      const rows = Array.isArray(payload) ? payload : payload?.collection ?? [];
      return rows.flatMap((row: { id?: number | string; title?: string; permalink_url?: string }) =>
        row.id && row.title && row.permalink_url && SoundCloudService.isSoundCloudUrl(row.permalink_url)
          ? [{ id: String(row.id), title: row.title, url: row.permalink_url, source: 'SoundCloud' as const }] : []);
    },
    gcTime: 60_000,
  });
  const spotify = useInfiniteQuery({
    queryKey: accountQueryKey(user.id, 'spotify', user.spotifyUsername, 'playlist-search', query),
    queryFn: ({ pageParam }) => spotifyPage(query, pageParam),
    initialPageParam: 0,
    getNextPageParam: (page) => page.nextOffset ?? undefined,
    enabled: user.spotifyConnected,
    gcTime: 60_000,
  });
  const results = [...(soundcloud.data ?? []), ...(user.spotifyConnected ? spotify.data?.pages ?? [] : [])
    .flatMap(page => page.items.map(item => ({ ...item, source: 'Spotify' as const })))];
  const pending = soundcloud.isLoading || (user.spotifyConnected && spotify.isLoading);
  const error = failedOpenQuery === query || soundcloud.isError || (user.spotifyConnected && spotify.isError);
  const needle = query.trim().toLocaleLowerCase();
  const local = playlists.filter(item => item.title.toLocaleLowerCase().includes(needle));
  const distinct = [...new Map(results.map(row => [row.source + ':' + row.id, row])).values()];
  if (compact && !local.length && !distinct.length) return null;

  const open = async (item: CatalogPlaylist) => {
    setOpening(true);
    setFailedOpenQuery(null);
    try {
      if (item.source === 'Spotify') {
        openMix(await loadSpotifyPlaylist(user, item));
      } else {
        const data = await client.fetchQuery({
          queryKey: ['soundcloud', 'catalog-playlist', item.id],
          queryFn: async () => {
            const playlist = await SoundCloudService.resolveSoundCloudLink(item.url ?? '');
            if (!playlist?.tracks.length) throw new Error('Empty playlist');
            return playlist;
          },
        });
        openMix({ id: 'soundcloud_' + item.id, title: data.title, artistSeed: 'SoundCloud', coverUrl: data.artwork_url, description: data.description ?? '', bgGradient: '', tracks: data.tracks });
      }
    } catch {
      setFailedOpenQuery(query);
    } finally {
      setOpening(false);
    }
  };

  return (
    <section className="space-y-2" aria-busy={pending}>
      <h3 className="text-lg font-special">{ar ? 'قوائم التشغيل' : 'Playlists'}</h3>
      <div className="flex flex-wrap gap-2">
        {local.slice(0, compact ? 4 : undefined).map(item => (
          <button key={item.id} type="button" className="rounded-control bg-surface-hover px-3 py-2 text-sm" onClick={() => openPlaylist(item.id)}>{item.title} · Sadda</button>
        ))}
        {distinct.slice(0, compact ? 4 : undefined).map(item => (
          <button key={item.source + item.id} type="button" disabled={opening} className="rounded-control bg-surface-hover px-3 py-2 text-sm" onClick={() => void open(item)}>{item.title} · {item.source}</button>
        ))}
      </div>
      {!compact && user.spotifyConnected && spotify.hasNextPage && <button type="button" disabled={spotify.isFetching} className="text-sm text-link" onClick={() => void spotify.fetchNextPage()}>{spotify.isFetchingNextPage ? 'Loading...' : 'More Spotify playlists'}</button>}
      {pending && <p role="status" className="text-xs text-ink-muted">{ar ? 'جارٍ البحث…' : 'Searching playlists…'}</p>}
      {error && <p role="status" className="text-xs text-ink-muted">{ar ? 'تعذر تحميل بعض قوائم التشغيل.' : 'Some playlists could not be loaded.'}</p>}
      {!pending && !error && !local.length && !distinct.length && <p className="text-sm text-ink-muted">{ar ? 'لا توجد قوائم مطابقة.' : 'No matching playlists.'}</p>}
    </section>
  );
}
