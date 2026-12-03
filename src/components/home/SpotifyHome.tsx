import { useUser } from '../../context/UserContext';
import { LruCache } from '../../lib/lruCache';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import { usePlayerStatic } from '../../context/PlayerContext';
import type { ArtistTarget, Track } from '../../types';
import {
  spotifySonoraHome,
  spotifySonoraHomePage,
  spotifySonoraAlbumTracks,
  type SpotifyHomeFeed,
  type SpotifyHomeItem,
  type SpotifyHomeSection,
} from '../../utils/backend/spotify';
import { isTauriEnvironment, TauriBackendService } from '../../utils/tauriBackend';
import { loadSpotifyPlaylist } from '../../utils/spotifyBrowse';
import { Art } from '../common/Art';
import { SFSymbol } from '../icons/SFSymbol';

const categoryCache = new LruCache<SpotifyHomeSection[]>({ max: 24, ttlMs: 300_000 });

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
  const [feed, setFeed] = useState<SpotifyHomeFeed | null>(null);
  const [page, setPage] = useState<{ title: string; sections: SpotifyHomeSection[] } | null>(null);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activation = useRef(0);

  useEffect(() => () => {
    activation.current += 1;
    onAvailable(false);
  }, [onAvailable]);

  useEffect(() => {
    if (!isTauriEnvironment()) {
      setFeed(null);
      setPage(null);
      onAvailable(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    if (categoryId) {
      const cacheKey = user.id + ':' + categoryId;
      const cached = categoryCache.get(cacheKey);
      if (cached) {
        setPage({ title: 'Spotify', sections: cached });
        onAvailable(true);
      }
      spotifySonoraHomePage(categoryId).then(sections => {
        if (cancelled) return;
        categoryCache.set(cacheKey, sections);
        setPage({ title: 'Spotify', sections });
        setError(null);
        onAvailable(true);
      }).catch(() => { if (!cancelled) setError('Could not refresh Spotify category.'); })
        .finally(() => { if (!cancelled) setBusy(false); });
      return () => { cancelled = true; };
    }
    spotifySonoraHome().then(result => {
      if (cancelled) return;
      setFeed(result);
      setPage(null);
      setError(null);
      onAvailable(result.sections.length > 0 || result.recent.length > 0);
    }).catch(() => {
      if (cancelled) return;
      setError('Could not refresh Spotify Home.');
    }).finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [retry, onAvailable, categoryId, user.id]);

  const activate = useCallback(async (item: SpotifyHomeItem) => {
    if (busy) return;
    const request = ++activation.current;
    const isCurrent = () => activation.current === request;
    setError(null);
    if (item.kind === 'artist') {
      onInspectArtist(item.title);
      return;
    }
    if (item.kind === 'page') {
      if (onOpenCategory) { onOpenCategory(item.id); return; }
      setBusy(true);
      try {
        const sections = await spotifySonoraHomePage(item.id);
        if (!sections.some(section => section.items.length)) throw new Error('Empty Spotify page');
        if (isCurrent()) setPage({ title: item.title, sections });
      } catch {
        if (isCurrent()) setError(`Could not open ${item.title}.`);
      } finally { if (isCurrent()) setBusy(false); }
      return;
    }
    setBusy(true);
    try {
      if (item.kind === 'playlist') {
        const mix = await loadSpotifyPlaylist(item, item.subtitle || 'Spotify');
        if (isCurrent()) openMix(mix);
        return;
      }
      let tracks = await spotifySonoraAlbumTracks(item.id).catch(() => []);
      if (!isCurrent()) return;
      if (tracks.length === 0) {
        const url = `https://open.spotify.com/${item.kind}/${item.id}`;
        tracks = (await TauriBackendService.fetchSpotifyPlaylistDetails(url))?.tracks || [];
      }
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
      if (isCurrent()) setError(`Could not open ${item.title}.`);
    } finally { if (isCurrent()) setBusy(false); }
  }, [busy, onInspectArtist, openMix, onOpenCategory]);

  if (!feed && !page) {
    if (!categoryId && !onOpenCategory) return null;
    return <div aria-busy={busy}>{error && <button type="button" className="text-sm text-link" onClick={() => setRetry(value => value + 1)}>{error} Try again</button>}</div>;
  }
  const sections = page?.sections ?? [
    ...((feed?.recent.length ?? 0) > 0 ? [{ title: 'Recently played on Spotify', items: feed?.recent ?? [] }] : []),
    ...(feed?.sections ?? []),
  ];
  return (
    <div className="space-y-8" aria-busy={busy}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {page && <button type="button" disabled={busy} onClick={() => onBack ? onBack() : setPage(null)} aria-label="Back to Spotify Home"
            className="flex size-7 items-center justify-center rounded-full border border-line bg-surface-hover text-ink">
            <SFSymbol name="chevron.left" className="size-3.5" />
          </button>}
          <h1 className="font-special text-xl font-semibold text-ink">{page?.title || 'Spotify for you'}</h1>
        </div>
        {!page && <button type="button" disabled={busy} onClick={() => setRetry(value => value + 1)} className="text-xs text-ink-muted hover:text-ink">Refresh</button>}
      </div>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      {sections.map((section, index) => <SpotifyRail key={`${section.title}:${index}`} section={section} onActivate={activate} />)}
    </div>
  );
}
