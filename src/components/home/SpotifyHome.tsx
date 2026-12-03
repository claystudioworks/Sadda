import { useUser } from '../../context/UserContext';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { accountQueryKey } from '../../services/queryClient';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { usePlayerStatic } from '../../context/PlayerContext';
import type { ArtistTarget, Track } from '../../types';
import {
  spotifySonoraHome,
  spotifySonoraHomePage,
  spotifySonoraAlbumTracks,
  type SpotifyHomeItem,
  type SpotifyHomeSection,
} from '../../utils/backend/spotify';
import { isTauriEnvironment, TauriBackendService } from '../../utils/tauriBackend';
import { loadSpotifyPlaylist } from '../../utils/spotifyBrowse';
import { Art } from '../common/Art';
import { SFSymbol } from '../icons/SFSymbol';

interface SpotifyHomeProps {
  categoryId?: string;
  onOpenCategory?: (id: string) => void;
  onBack?: () => void;
  onAvailable: (available: boolean) => void;
  onInspectArtist: (target: string | Track | ArtistTarget) => void;
}

function SpotifyRail({ section, onActivate }: {
  section: SpotifyHomeSection;
  onActivate: (item: SpotifyHomeItem) => void;
}) {
  const rail = useRef<HTMLDivElement | null>(null);
  const [edges, setEdges] = useState({ overflow: false, start: true, end: true });
  const update = useCallback(() => {
    const el = rail.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setEdges({ overflow: max > 1, start: el.scrollLeft <= 1, end: el.scrollLeft >= max - 1 });
  }, []);

  useEffect(() => {
    update();
    const el = rail.current;
    if (!el) return;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [section.items.length, update]);

  if (section.items.length === 0) return null;
  return (
    <section className="space-y-3" aria-label={section.title}>
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-special text-2xl font-semibold text-ink">{section.title}</h2>
        {edges.overflow && (
          <div className="flex gap-1">
            {([-1, 1] as const).map(direction => (
              <button
                key={direction}
                type="button"
                aria-label={direction < 0 ? `Previous ${section.title}` : `Next ${section.title}`}
                disabled={direction < 0 ? edges.start : edges.end}
                onClick={() => rail.current?.scrollBy({ left: direction * rail.current.clientWidth, behavior: 'smooth' })}
                className="flex size-7 items-center justify-center rounded-full border border-line bg-surface-hover text-ink transition-colors hover:bg-surface disabled:opacity-30"
              >
                <SFSymbol name={direction < 0 ? 'chevron.left' : 'chevron.right'} className="size-3.5" />
              </button>
            ))}
          </div>
        )}
      </div>
      <div ref={rail} role="region" aria-label={section.title} tabIndex={0}
        className="flex snap-x snap-proximity gap-4 overflow-x-auto overflow-y-hidden pb-2 scrollbar-thin focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">
        {section.items.map(item => (
          <button key={`${item.kind}:${item.id}`} type="button" onClick={() => onActivate(item)}
            className="w-36 shrink-0 snap-start text-start sm:w-40 active:scale-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40">
            <span className="mb-2 block aspect-square w-full overflow-hidden rounded bg-surface-hover shadow-sm">
              <Art src={item.coverUrl || undefined} alt="" className="h-full w-full object-cover"
                fallbackLetter={item.title.slice(0, 1).toUpperCase()} size={300} />
            </span>
            <span className="block truncate text-xs font-semibold text-ink sm:text-sm" title={item.title}>{item.title}</span>
            <span className="mt-0.5 block truncate text-2xs text-ink-muted sm:text-xs">{item.subtitle || 'Spotify'}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function SpotifyHome({ onAvailable, onInspectArtist, categoryId, onOpenCategory, onBack }: SpotifyHomeProps) {
  const { openMix } = usePlayerStatic();
  const { user } = useUser();
  const client = useQueryClient();
  const [localCategory, setLocalCategory] = useState<{ id: string; title: string; account: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const activation = useRef(0);
  const spotifyScope = user.spotifyConnected ? user.spotifyUsername : null;
  const localPage = localCategory?.account === user.id ? localCategory : null;
  const category = categoryId || localPage?.id;
  const desktop = isTauriEnvironment();
  const home = useQuery({
    queryKey: accountQueryKey(user.id, 'spotify', spotifyScope, 'home'),
    queryFn: () => spotifySonoraHome(), enabled: desktop && !categoryId,
  });
  const categoryQuery = useQuery({
    queryKey: accountQueryKey(user.id, 'spotify', spotifyScope, 'category', category),
    queryFn: () => spotifySonoraHomePage(category || ''), enabled: desktop && !!category,
  });
  const feed = categoryId ? undefined : home.data;
  const page = category && categoryQuery.data ? { title: categoryId ? 'Spotify' : localPage?.title || 'Spotify', sections: categoryQuery.data } : null;
  const currentQuery = category ? categoryQuery : home;
  const busy = opening || currentQuery.isFetching;
  const error = openError || (currentQuery.isError ? `Could not refresh Spotify ${category ? 'category' : 'Home'}.` : null);
  const available = !!page || !!feed?.sections.length || !!feed?.recent.length;
  useEffect(() => { onAvailable(available); }, [available, onAvailable]);
  useEffect(() => () => onAvailable(false), [onAvailable]);
  useEffect(() => {
    setLocalCategory(null);
    setOpening(false);
    setOpenError(null);
    return () => { activation.current += 1; };
  }, [user.id, spotifyScope, categoryId]);

  const activate = useCallback(async (item: SpotifyHomeItem) => {
    if (busy) return;
    const request = ++activation.current;
    const isCurrent = () => activation.current === request;
    setOpenError(null);
    if (item.kind === 'artist') {
      onInspectArtist(item.title);
      return;
    }
    if (item.kind === 'page') {
      if (onOpenCategory) { onOpenCategory(item.id); return; }
      setOpening(true);
      try {
        const sections = await client.fetchQuery({
          queryKey: accountQueryKey(user.id, 'spotify', spotifyScope, 'category', item.id),
          queryFn: () => spotifySonoraHomePage(item.id),
        });
        if (!sections.some(section => section.items.length)) throw new Error('Empty Spotify page');
        if (isCurrent()) setLocalCategory({ id: item.id, title: item.title, account: user.id });
      } catch {
        if (isCurrent()) setOpenError(`Could not open ${item.title}.`);
      } finally { if (isCurrent()) setOpening(false); }
      return;
    }
    setOpening(true);
    try {
      if (item.kind === 'playlist') {
        const mix = await loadSpotifyPlaylist(user, item, item.subtitle || 'Spotify');
        if (isCurrent()) openMix(mix);
        return;
      }
      const tracks = await client.fetchQuery({
        queryKey: accountQueryKey(user.id, 'spotify', spotifyScope, 'tracks', item.kind, item.id),
        queryFn: async () => {
          const tracks = await spotifySonoraAlbumTracks(item.id).catch(() => []);
          if (tracks.length) return tracks;
          const url = `https://open.spotify.com/${item.kind}/${item.id}`;
          return (await TauriBackendService.fetchSpotifyPlaylistDetails(url))?.tracks || [];
        },
      });
      if (!isCurrent()) return;
      if (tracks.length === 0) throw new Error('Spotify returned no playable tracks');
      openMix({
        id: `spotify_${item.kind}_${item.id}`,
        title: item.title,
        artistSeed: item.subtitle,
        coverUrl: item.coverUrl || undefined,
        bgGradient: '',
        description: `${item.subtitle || 'Spotify'} · Spotify`,
        tracks,
      });
    } catch {
      if (isCurrent()) setOpenError(`Could not open ${item.title}.`);
    } finally { if (isCurrent()) setOpening(false); }
  }, [busy, client, onInspectArtist, openMix, onOpenCategory, spotifyScope, user]);

  if (!feed && !page) {
    if (!categoryId && !onOpenCategory) return null;
    return <div aria-busy={busy}>{error && <button type="button" className="text-sm text-link" onClick={() => void currentQuery.refetch()}>{error} Try again</button>}</div>;
  }
  const sections = page?.sections ?? [
    ...((feed?.recent.length ?? 0) > 0 ? [{ title: 'Recently played on Spotify', items: feed?.recent ?? [] }] : []),
    ...(feed?.sections ?? []),
  ];
  return (
    <div className="space-y-8" aria-busy={busy}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {page && <button type="button" disabled={busy} onClick={() => onBack ? onBack() : setLocalCategory(null)} aria-label="Back to Spotify Home"
            className="flex size-7 items-center justify-center rounded-full border border-line bg-surface-hover text-ink">
            <SFSymbol name="chevron.left" className="size-3.5" />
          </button>}
          <h1 className="font-special text-xl font-semibold text-ink">{page?.title || 'Spotify for you'}</h1>
        </div>
        {!page && <button type="button" disabled={busy} onClick={() => void currentQuery.refetch()} className="text-xs text-ink-muted hover:text-ink">Refresh</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {sections.map((section, index) => <SpotifyRail key={`${section.title}:${index}`} section={section} onActivate={activate} />)}
    </div>
  );
}
