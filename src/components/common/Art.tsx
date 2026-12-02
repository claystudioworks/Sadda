/**
 * Art.tsx — the ONE image component (perf F1, covers D1–D4).
 *
 * Replaces SmartImage + every raw cover <img>: canonical URL normalization,
 * single in-flight pipeline (imageService), thumbnail size buckets, explicit
 * aspect ratio (no layout shift), lazy/async decode, fetchpriority only for
 * visible art. Final fallback is a local initials tile — zero network.
 */
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  fetchImage,
  getImageB64,
  normalizeImageUrl,
  type ArtSize,
} from '../../services/image/imageService';
import { resolveTrackCover, resolveHighResArtistImage } from '../../services/catalogService';

interface ArtProps {
  src?: string;
  alt?: string;
  className?: string;
  style?: React.CSSProperties;
  artist?: string;
  title?: string;
  album?: string;
  fallbackLetter?: string;
  fallbackColor?: string;
  loading?: 'lazy' | 'eager';
  /** Thumbnail bucket: lists pass 64/128/300, heroes 640 or omit. */
  size?: ArtSize;
  /** CSS aspect-ratio to reserve space (default square, no shift). */
  aspectRatio?: string;
  /** Only 'high' for visible above-the-fold art; 'low'/omit elsewhere. */
  fetchPriority?: 'high' | 'low' | 'auto';
  onClick?: (e: React.MouseEvent<HTMLImageElement | HTMLDivElement>) => void;
}

function initialsOf(letter: string | undefined, title?: string, artist?: string): string {
  if (letter) return letter.slice(0, 1).toUpperCase();
  const base = (title || artist || '?').trim();
  return (base.slice(0, 1) || '?').toUpperCase();
}

/**
 * Already-local URLs need no pipeline: blob:/data: (uploads, camera, pasted
 * art) and Tauri asset-protocol URLs render directly with zero invoke.
 * (Without this, local previews such as the playlist-cover picker would break.)
 */
function isDirectUrl(raw?: string): boolean {
  if (!raw) return false;
  const t = raw.trim();
  const lower = t.toLowerCase();
  if (
    lower.startsWith('blob:') ||
    lower.startsWith('data:') ||
    lower.startsWith('http://asset.localhost') ||
    lower.startsWith('https://asset.localhost')
  ) {
    return true;
  }
  // Bundled relative assets (imported PNGs, /assets/…): the browser + HTTP
  // cache own these. Never send them through the invoke pipeline.
  if (t.startsWith('/') || t.startsWith('./') || t.startsWith('../')) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(t);
}

/**
 * Network art waits until the tile is near the viewport, so a Home screen
 * full of shelves fetches what you can see first instead of every card at
 * once (competing with the first song's stream). Offscreen tiles (e.g. the
 * clipped end of a horizontal shelf, which an IntersectionObserver never
 * reports) still load once the browser goes idle.
 */
const NEAR_MARGIN = '600px';
const IDLE_LOAD_TIMEOUT_MS = 2500;
const nearCallbacks = new WeakMap<Element, () => void>();
let nearObserver: IntersectionObserver | null = null;

function observeNear(el: Element, onNear: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onNear();
    return () => {};
  }
  if (!nearObserver) {
    nearObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const cb = nearCallbacks.get(entry.target);
        nearCallbacks.delete(entry.target);
        nearObserver?.unobserve(entry.target);
        cb?.();
      }
    }, { rootMargin: NEAR_MARGIN });
  }
  nearCallbacks.set(el, onNear);
  nearObserver.observe(el);
  return () => {
    nearCallbacks.delete(el);
    nearObserver?.unobserve(el);
  };
}

function whenIdle(cb: () => void): () => void {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    const id = window.requestIdleCallback(cb, { timeout: IDLE_LOAD_TIMEOUT_MS });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(cb, IDLE_LOAD_TIMEOUT_MS);
  return () => clearTimeout(id);
}

export const Art: React.FC<ArtProps> = ({
  src,
  alt = '',
  className = 'w-full h-full object-cover',
  style,
  artist,
  title,
  album,
  fallbackLetter,
  fallbackColor,
  loading = 'lazy',
  size,
  aspectRatio = '1 / 1',
  fetchPriority,
  onClick,
}) => {
  const direct = isDirectUrl(src);
  const key = useMemo(() => (direct ? '' : normalizeImageUrl(src, size)), [src, size, direct]);
  const [current, setCurrent] = useState<string | null>(() =>
    direct ? null : getImageB64(src ?? '', size),
  );
  const [dead, setDead] = useState(false);
  const retriedRef = useRef(false);
  const [near, setNear] = useState(
    () => direct || loading === 'eager' || fetchPriority === 'high' || !!current,
  );
  const elRef = useRef<HTMLElement | null>(null);
  const setEl = useCallback((node: HTMLElement | null) => { elRef.current = node; }, []);

  useEffect(() => {
    if (near) return;
    const el = elRef.current;
    if (!el) {
      setNear(true);
      return;
    }
    const markNear = () => setNear(true);
    const stopObserving = observeNear(el, markNear);
    const cancelIdle = whenIdle(markNear);
    return () => {
      stopObserving();
      cancelIdle();
    };
  }, [near]);

  useEffect(() => {
    if (direct) return;
    let live = true;
    retriedRef.current = false;
    setDead(false);
    if (key) {
      const hit = getImageB64(src ?? '', size);
      if (hit) {
        setCurrent(hit);
        return;
      }
      if (!near) return;
      fetchImage(src ?? '', size).then((b64) => {
        if (!live) return;
        if (b64) setCurrent(b64);
        else if (artist && (title || album)) resolveMissing();
        else setDead(true);
      });
      return () => {
        live = false;
      };
    }
    if (!near && artist) return;
    if (artist && (title || album)) {
      resolveMissing();
      return () => {
        live = false;
      };
    }
    if (artist) {
      resolveHighResArtistImage(artist).then((img) => {
        if (!live) return;
        if (img) fetchImage(img, size).then((b64) => live && (b64 ? setCurrent(b64) : setDead(true)));
        else setDead(true);
      });
      return () => {
        live = false;
      };
    }
    setDead(true);

    function resolveMissing() {
      resolveTrackCover(artist ?? '', title || album || '', album).then((resolved) => {
        if (!live) return;
        if (resolved) {
          fetchImage(resolved, size).then((b64) => {
            if (!live) return;
            if (b64) setCurrent(b64);
            else setDead(true);
          });
        } else setDead(true);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, direct, artist, title, album, near]);

  const handleError = () => {
    // Single retry through the (deduped) resolver, then the local tile.
    if (!retriedRef.current && artist && (title || album)) {
      retriedRef.current = true;
      resolveTrackCover(artist, title || album || '', album).then((resolved) => {
        if (resolved) {
          fetchImage(resolved, size).then((b64) => {
            if (b64) {
              setCurrent(b64);
              setDead(false);
            } else setDead(true);
          });
        } else setDead(true);
      });
      return;
    }
    setDead(true);
  };

  // Local URLs render directly (all hooks above have run — no cond. return). 
  if (direct && !dead) {
    return (
      <img
        src={src}
        alt={alt || title || album || artist || ''}
        loading={loading}
        decoding="async"
        fetchPriority={fetchPriority ?? 'auto'}
        onError={() => setDead(true)}
        className={className}
        style={{ aspectRatio, ...style }}
        onClick={onClick}
      />
    );
  }

  if (dead || !current) {
    return (
      <div
        ref={setEl}
        className={`flex items-center justify-center overflow-hidden ${fallbackColor == null ? 'bg-surface' : ''} ${className}`}
        style={{ aspectRatio, background: fallbackColor, ...style }}
        aria-label={alt}
        onClick={onClick}
      >
        <span className="font-semibold opacity-60 select-none" style={{ fontSize: '40%' }}>
          {initialsOf(fallbackLetter, title ?? album, artist)}
        </span>
      </div>
    );
  }

  return (
    <img
      ref={setEl}
      src={current}
      alt={alt || title || album || artist || ''}
      referrerPolicy="no-referrer"
      loading={loading}
      decoding="async"
      fetchPriority={fetchPriority ?? 'auto'}
      onError={handleError}
      className={className}
      style={{ aspectRatio, ...style }}
      onClick={onClick}
    />
  );
};

// Re-exported so ambient extractors keep working without SmartImage.
export { getImageB64, fetchImage as fetchImageB64 } from '../../services/image/imageService';
