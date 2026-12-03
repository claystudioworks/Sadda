import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePlayerStatic } from '../context/PlayerContext';
import { getLivePosition, useLivePosition, usePlaybackDuration } from '../context/playback/positionClock';
import { canSkipNext } from '../context/queue/queueModel';
import { AudioVisualizer } from './AudioVisualizer';
import { Art } from './common/Art';
import { SFSymbol } from './icons/SFSymbol';
import { volumeSymbol } from './icons/volumeSymbol';
import { getCachedDominantColor, extractDominantColor } from '../utils/colorExtractor';
import { getImageB64, fetchImageB64 } from '../services/image/imageService';
import { readFullscreenAutohide, readFullscreenLyricsLayout, readVisualizerStyle } from '../utils/displayPrefs';
import { splitBackgroundVocals } from '../utils/lyricsBgVocals';
import { isTrackLiked } from '../utils/identity';
import { transliterate } from 'transliteration';
import {
  SonoraBreakNotes,
  SonoraLineContent,
  SonoraLiveNow,
  SonoraResolve,
  useSonoraFlip,
  useSonoraVerse,
  type SonoraLineModel,
  type SonoraTextPalette,
} from './lyrics/SonoraLyricLine';
import { INSTRUMENTAL_BREAK, instrumentalGapBefore, progressBetween, stillNow } from './lyrics/sonoraText';
import { artistIdForName } from '../utils/trackArtists';

const FS_LYRIC_PALETTE: SonoraTextPalette = {
  base: 'rgba(255,255,255,.75)',
  active: '#fff',
  karaoke: '#fff',
  past: 'rgba(255,255,255,.45)',
  ahead: 'rgba(255,255,255,.75)',
  lane: 'rgba(255,255,255,.55)',
  laneActive: 'rgba(255,255,255,.9)',
  romanized: 'rgba(255,255,255,.55)',
  note: 'rgba(255,255,255,.4)',
  noteActive: '#fff',
};

/* ── Sonora shells/fullscreen.rs parity ──────────────────────────────────────
 * Pill tabs (Artwork | Lyrics | Queue) · seek with hover bubble · full transport
 * (shuffle/prev/play/next/repeat) · volume popover + wheel NOTCH · centered meta
 * (title→album, artists→artist, explicit badge, like, right-click menu) ·
 * ambient 5-blob field + motion toggle · visualizer styles + veil band ·
 * controls autohide (automatic/always-shown/always-hidden) with idle spring,
 * cursor hide, busy guards · leave button · F/Esc keys · narrow strip mode.
 * Constants mirror fullscreen.rs (REST 1500ms, WAKE_DEBOUNCE 400ms, NOTCH 5 percentage points,
 * SINK 24px, VEIL 34% / 12px blur, SEEK_MAX 420px, VOLUME_RISE 132px).
 */
const REST_MS = 1500;
const WAKE_DEBOUNCE_MS = 400;
const NOTCH = 5;

type FsPanel = 'artwork' | 'lyrics' | 'queue';

function clock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}

/** Ambient blob anchors (Sonora ambient.rs SPECS): [x, y, size, periodSeconds].
 * Positioning lives on an outer wrapper (CSS `translate` property); the drift
 * animation runs on an inner layer so keyframes never fight the centering. */
const BLOBS: Array<[number, number, number, number]> = [
  [0.22, 0.3, 1.1, 34],
  [0.8, 0.24, 1.0, 27],
  [0.52, 0.68, 1.2, 41],
  [0.12, 0.78, 0.9, 24],
  [0.85, 0.72, 0.72, 31],
];

type RGB = [number, number, number];
const rgba = (c: RGB, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const clamp255 = (v: number) => Math.min(255, Math.max(0, Math.round(v)));

/**
 * Render-prop window onto the timestamped position clock: only this
 * subtree re-renders at `hz` while playing, never FullscreenView itself.
 */
const LiveClock: React.FC<{ hz?: number; children: (position: number) => React.ReactNode }> = ({ hz = 10, children }) => {
  const position = useLivePosition(hz);
  return <>{children(position)}</>;
};

export const FullscreenView: React.FC = () => {
  const durationTime = usePlaybackDuration();
  const {
    isFullscreenView, setFullscreenView,
    currentTrack, isPlaying, togglePlayPause, nextTrack, prevTrack,
    seekTrack,
    volume, setVolume,
    isShuffled, toggleShuffle, repeatMode, toggleRepeatMode,
    toggleLike, likedTrackIds,
    queue, queueIndex, playTrack, setCurrentView,
    currentLyrics, currentLyricHit, lyricsState, lyricHits, chooseLyric, lyricsRevision,
    openArtistPage, openAlbumPage, openContextMenu,
    getAnalyser, language,
  } = usePlayerStatic();

  // ── Panel (Sonora Aside: default Lyrics) ──────────────────────────────────
  const [panel, setPanel] = useState<FsPanel>(() => {
    try {
      const v = localStorage.getItem('sadda_fullscreen_panel');
      return v === 'artwork' || v === 'queue' ? v : 'lyrics';
    } catch { return 'lyrics'; }
  });
  const showPanel = useCallback((p: FsPanel) => {
    setPanel(p);
    try { localStorage.setItem('sadda_fullscreen_panel', p); } catch {}
  }, []);

  // ── Prefs (Sonora appearance block) ───────────────────────────────────────
  const [prefs, setPrefs] = useState(() => ({
    ambient: (() => { try { return localStorage.getItem('sadda_ambient') !== 'false'; } catch { return true; } })(),
    ambientMotion: (() => { try { return localStorage.getItem('sadda_ambient_motion') !== 'false'; } catch { return true; } })(),
    visualizerStyle: readVisualizerStyle(),
    visualizerAbsolute: (() => { try { return localStorage.getItem('sadda_visualizer_absolute') === 'true'; } catch { return false; } })(),
    autohide: readFullscreenAutohide(),
    lyricsLayout: readFullscreenLyricsLayout(),
    fsLyricsScale: (() => { try { return parseFloat(localStorage.getItem('sadda_fullscreen_lyrics_scale') || '1') || 1; } catch { return 1; } })(),
    karaoke: (() => { try { return localStorage.getItem('sadda_karaoke_lyrics') !== 'false'; } catch { return true; } })(),
    blurLyrics: (() => { try { return localStorage.getItem('sadda_lyrics_blur') === 'true'; } catch { return false; } })(),
    romanize: (() => { try { return localStorage.getItem('sadda_romanize_lyrics') === 'true'; } catch { return false; } })(),
    reduceMotion: (() => { try { return localStorage.getItem('sadda_reduce_motion') === 'true'; } catch { return false; } })(),
  }));
  useEffect(() => {
    if (!isFullscreenView) return;
    const sync = () => setPrefs({
      ambient: (() => { try { return localStorage.getItem('sadda_ambient') !== 'false'; } catch { return true; } })(),
      ambientMotion: (() => { try { return localStorage.getItem('sadda_ambient_motion') !== 'false'; } catch { return true; } })(),
      visualizerStyle: readVisualizerStyle(),
      visualizerAbsolute: (() => { try { return localStorage.getItem('sadda_visualizer_absolute') === 'true'; } catch { return false; } })(),
      autohide: readFullscreenAutohide(),
      lyricsLayout: readFullscreenLyricsLayout(),
      fsLyricsScale: (() => { try { return parseFloat(localStorage.getItem('sadda_fullscreen_lyrics_scale') || '1') || 1; } catch { return 1; } })(),
      karaoke: (() => { try { return localStorage.getItem('sadda_karaoke_lyrics') !== 'false'; } catch { return true; } })(),
      blurLyrics: (() => { try { return localStorage.getItem('sadda_lyrics_blur') === 'true'; } catch { return false; } })(),
      romanize: (() => { try { return localStorage.getItem('sadda_romanize_lyrics') === 'true'; } catch { return false; } })(),
      reduceMotion: (() => { try { return localStorage.getItem('sadda_reduce_motion') === 'true'; } catch { return false; } })(),
    });
    sync();
    window.addEventListener('storage', sync);
    window.addEventListener('focus', sync);
    return () => { window.removeEventListener('storage', sync); window.removeEventListener('focus', sync); };
  }, [isFullscreenView]);

  // ── Idle / autohide (Sonora stir/flip/hidden) ─────────────────────────────
  const [awake, setAwake] = useState(true);
  const lastMovedRef = useRef<number>(Date.now());
  const awakeRef = useRef(true);
  const restTimer = useRef<number | null>(null);
  const [overTransport, setOverTransport] = useState(false);
  const [overPill, setOverPill] = useState(false);
  const [overLeave, setOverLeave] = useState(false);
  const [volumeHover, setVolumeHover] = useState(false);
  const [volumeHeld, setVolumeHeld] = useState(false);
  const [seekHeld, setSeekHeld] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const busyRef = useRef(false);
  busyRef.current = overTransport || overPill || overLeave || volumeHover || volumeHeld || seekHeld || menuOpen;

  const stir = useCallback(() => {
    if (!awakeRef.current) { awakeRef.current = true; setAwake(true); }
    lastMovedRef.current = Date.now();
    if (restTimer.current) window.clearTimeout(restTimer.current);
    restTimer.current = window.setTimeout(() => {
      if (Date.now() - lastMovedRef.current < REST_MS) return;
      if (busyRef.current) { stir(); return; }
      awakeRef.current = false;
      setAwake(false);
    }, REST_MS);
  }, []);
  const poke = useCallback(() => {
    if (awakeRef.current && Date.now() - lastMovedRef.current < WAKE_DEBOUNCE_MS) return;
    stir();
  }, [stir]);

  useEffect(() => {
    if (!isFullscreenView) return;
    awakeRef.current = true;
    setAwake(true);
    lastMovedRef.current = Date.now();
    stir();
    return () => { if (restTimer.current) window.clearTimeout(restTimer.current); };
  }, [isFullscreenView, stir]);

  // Cursor follows idle (Sonora hide_cursor).
  useEffect(() => {
    if (!isFullscreenView) return;
    document.body.style.cursor = !awake ? 'none' : '';
    return () => { document.body.style.cursor = ''; };
  }, [awake, isFullscreenView]);

  // Keys: Esc dismisses, F toggles (Sonora input: f → ToggleFullscreen).
  useEffect(() => {
    if (!isFullscreenView) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') setFullscreenView(false);
      else if (e.key === 'f' || e.key === 'F') setFullscreenView(false);
      else poke();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreenView, setFullscreenView, poke]);

  // Responsive split (Sonora Room::Wide + panel).
  const [wide, setWide] = useState(() => window.innerWidth >= 1024);
  useEffect(() => {
    const onR = () => setWide(window.innerWidth >= 1024);
    window.addEventListener('resize', onR);
    return () => window.removeEventListener('resize', onR);
  }, []);
  const focusedLyrics = panel === 'lyrics' && prefs.lyricsLayout === 'focused';
  const split = wide && panel !== 'artwork' && !focusedLyrics;

  const hide = prefs.autohide === 'always-shown' ? 0 : prefs.autohide === 'always-hidden' ? 1 : (awake ? 0 : 1);
  const shown = hide < 1;
  const idle = awake ? 0 : 1; // leave button rides the idle spring, not the setting
  const anim = prefs.reduceMotion ? 'none' : 'opacity .25s ease, transform .25s ease';

  // ── Seek (Sonora scrubber + bubble) ───────────────────────────────────────
  const total = durationTime > 0 ? durationTime : (currentTrack?.durationSec || 0);
  const [pending, setPending] = useState<number | null>(null);
  const [hoverAt, setHoverAt] = useState<number | null>(null);
  const progressAt = (position: number) => pending ?? (total > 0 ? Math.min(1, position / total) : 0);
  const seekable = !!currentTrack && total > 0;
  const seekRef = useRef<HTMLDivElement | null>(null);
  const fracFromEvent = (clientX: number) => {
    const el = seekRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - r.left) / Math.max(1, r.width)));
  };

  // ── Volume (Sonora sound(): NOTCH wheel, mute restore, % bubble) ──────────
  const [mutedRestore, setMutedRestore] = useState<number | null>(null);
  const volumeOpen = volumeHover || volumeHeld;
  const volRef = useRef<HTMLDivElement | null>(null);
  const volumeFromPointer = (clientY: number) => {
    const el = volRef.current;
    if (!el) return volume;
    const r = el.getBoundingClientRect();
    return Math.round(100 * Math.min(1, Math.max(0, 1 - (clientY - r.top) / Math.max(1, r.height))));
  };
  const turnVolume = useCallback((deltaY: number) => {
    if (!deltaY) return;
    const notch = deltaY > 0 ? -NOTCH : NOTCH;
    const level = Math.min(100, Math.max(0, volume + notch));
    setMutedRestore(null);
    setVolume(level);
  }, [volume, setVolume]);

  // ── Meta helpers ──────────────────────────────────────────────────────────
  const isLiked = isTrackLiked(likedTrackIds, currentTrack);
  const artists: string[] = useMemo(() => {
    if (!currentTrack) return [];
    if (Array.isArray(currentTrack.artists) && currentTrack.artists.length) return currentTrack.artists;
    return currentTrack.a ? [currentTrack.a] : [];
  }, [currentTrack]);
  const romText = useCallback((s: string, romanized?: string) => {
    if (!prefs.romanize || !s) return s;
    // Sonora aside: the engine's `romanized` lane (japanese.rs hepburn +
    // romanize.rs universal) wins; transliteration is the legacy fallback.
    if (romanized && romanized !== s) return romanized;
    if (/[\u0600-\u06FF]/.test(s)) return s;
    try { return transliterate(s); } catch { return s; }
  }, [prefs.romanize]);
  const goAlbum = useCallback(() => {
    if (!currentTrack?.album) return;
    setFullscreenView(false);
    openAlbumPage({ id: currentTrack.albumId, artist: currentTrack.a, album: currentTrack.album });
  }, [currentTrack, openAlbumPage, setFullscreenView]);
  const goArtist = useCallback((name: string) => {
    if (!name) return;
    setFullscreenView(false);
    openArtistPage({ name, id: currentTrack ? artistIdForName(currentTrack, name) : undefined });
  }, [openArtistPage, setFullscreenView, currentTrack]);

  // Spotify-style restrictions (queue/queueModel.ts): Previous always works
  // with a track loaded (it restarts at the first track), Next only when
  // there is something to skip to.
  const hasPrev = !!currentTrack;
  const hasNext = canSkipNext(queue, queueIndex, repeatMode, isShuffled);
  const repeatIcon = repeatMode === 'one' ? 'repeat.1' : 'repeat';

  // ── Ambient palette from cover (numeric triples → valid rgba() stops) ──────
  // The coverUrl is a remote URL that hits CORS/CSP in Tauri's webview, so
  // canvas pixel-reads on raw URLs always fail. SmartImage fetches every cover
  // via the Rust native HTTP proxy and stores the result as a base64 data URI
  // in its in-memory cache. We read from that cache (or prime it via
  // fetchImageB64 if not ready yet) and pass the data URI to
  // extractDominantColor so the canvas can draw it without any CORS restriction.
  const [tint, setTint] = useState(() =>
    currentTrack?.coverUrl ? getCachedDominantColor(currentTrack.coverUrl) : null
  );
  useEffect(() => {
    const url = currentTrack?.coverUrl;
    if (!url) { setTint(null); return; }
    // 1. Fast path: color already extracted
    const cachedColor = getCachedDominantColor(url);
    if (cachedColor) { setTint(cachedColor); return; }
    let cancelled = false;
    // 2. Get the base64 data URI from SmartImage's Rust-proxy cache.
    //    If it's already there, extract synchronously (avoids a micro-flash).
    //    If not, fetchImageB64 will prime the cache and resolve with the data.
    const go = (b64: string) => {
      if (cancelled) return;
      // Pass `url` as cacheKey so the result is stored under the original URL,
      // not the base64 string — enabling getCachedDominantColor(url) to hit on
      // the next fullscreen open without re-extracting.
      extractDominantColor(b64, url, url).then((color) => {
        if (!cancelled) setTint(color);
      });
    };
    const b64 = getImageB64(url);
    if (b64) {
      go(b64);
    } else {
      fetchImageB64(url).then((data) => {
        if (!cancelled && data) go(data);
      });
    }
    return () => { cancelled = true; };
  }, [currentTrack?.coverUrl]);
  const blobPalette: RGB[] = useMemo(() => {
    if (!tint) return [[88, 92, 120], [120, 130, 170], [70, 80, 130], [52, 54, 72], [42, 42, 54]];
    const { r, g, b } = tint;
    const lift: RGB = [clamp255(r * 1.1 + 34), clamp255(g * 1.1 + 30), clamp255(b * 1.1 + 34)];
    const comp: RGB = [clamp255(255 - r * 0.35), clamp255(255 - g * 0.3), clamp255(255 - b * 0.3)];
    const dark: RGB = [clamp255(r * 0.55), clamp255(g * 0.55), clamp255(b * 0.55)];
    const deep: RGB = [clamp255(r * 0.4), clamp255(g * 0.4), clamp255(b * 0.4)];
    return [[r, g, b], lift, comp, dark, deep];
  }, [tint]);

  // ── Lyrics (karaoke word highlight + autoscroll + scale) ──────────────────
  // Sonora `state::Lyrics` view model: the engine hit carries lanes[] +
  // voice + romanized; the legacy shape (Tauri chain) falls back to the
  // client-side parenthetical split.
  const hitSynced = currentLyricHit?.lyrics.kind === 'synced' ? currentLyricHit.lyrics.lines : undefined;
  const synced: Array<{ time: number; text: string; end?: number; secondary?: string; voice?: 'lead' | 'counter'; romanized?: string; lanes?: Array<{ text: string; romanized?: string; words?: Array<{ start: number; end: number; text: string }> }>; words?: Array<{ start: number; end: number; text: string }> }> =
    hitSynced?.map((l) => ({
      time: l.start,
      text: l.text,
      end: l.end,
      voice: l.voice,
      romanized: l.romanized?.text,
      lanes: l.secondary.map((s) => ({ text: s.text, romanized: s.romanized?.text, words: s.words })),
      words: l.words,
    })) ?? currentLyrics?.syncedLyrics ?? [];
  const plain: string | null = (currentLyricHit?.lyrics.kind === 'plain' ? (currentLyricHit.lyrics.text || null) : null)
    ?? currentLyrics?.plainLyrics ?? currentTrack?.lyrics ?? null;
  const lyricSource = currentLyricHit?.source ?? currentLyrics?.source;
  const lyricWriters = currentLyricHit?.writers?.length ? currentLyricHit.writers : currentLyrics?.writers;
  const activeLineRef = useRef<HTMLParagraphElement | null>(null);
  // Shared text model: engine lanes/voice/romanized direct; legacy lines go
  // through the client parenthetical split (words redistributed off bg spans).
  const sonoraLines: SonoraLineModel[] = useMemo(
    () => synced.map((l) => {
      if (l.lanes) {
        return {
          start: l.time,
          end: l.end,
          text: l.text,
          romanized: l.romanized,
          words: l.words,
          lanes: l.lanes.map((lane) => ({
            text: lane.text,
            romanized: lane.romanized,
            words: lane.words,
          })),
          voice: l.voice ?? 'lead',
        };
      }
      const split = splitBackgroundVocals(l.text, l.words);
      return {
        start: l.time,
        end: l.end,
        text: split.main,
        words: split.mainWords,
        lanes: split.lanes.map((lane) => ({ text: lane.text, words: lane.words })),
        voice: 'lead' as const,
      };
    }),
    [synced]
  );
  const lyricStarts = useMemo(() => sonoraLines.map((l) => l.start), [sonoraLines]);
  // B2: flip detection at 4Hz without parent renders; the 20Hz sweep lives
  // inside SonoraLiveNow on the active line only.
  const activeIdx = useSonoraFlip(
    lyricStarts,
    isFullscreenView && panel === 'lyrics' && isPlaying,
  ) ?? -1;
  // Sonora verse flip: the departing line shrinks back while lanes fold
  // away; the arriving line grows with lanes unfolding (Base 200ms).
  const { departingIdx, arrival, departure } = useSonoraVerse(activeIdx === -1 ? null : activeIdx);
  // Inactive lines only need past/future, which changes with the active
  // index (a re-render), so reading the clock once per render is exact.
  const clockNow = getLivePosition();
  useEffect(() => {
    activeLineRef.current?.scrollIntoView({ block: 'center', behavior: prefs.reduceMotion ? 'auto' : 'smooth' });
  }, [activeIdx, focusedLyrics, prefs.reduceMotion, lyricsRevision]);

  if (!isFullscreenView) return null;

  const visualizerOn = panel === 'artwork' && prefs.visualizerStyle !== 'none';
  const pill = (
    <div
      className="flex-none rounded-full border border-tint-strong bg-black/20 dark:bg-white/10 backdrop-blur-md px-1 py-1 flex items-center gap-1"
      onMouseEnter={() => { setOverPill(true); poke(); }}
      onMouseLeave={() => setOverPill(false)}
      role="tablist"
      aria-label="Fullscreen view"
    >
      {([
        { id: 'artwork' as FsPanel, icon: 'opticaldisc', hint: language === 'ar' ? 'الغلاف' : 'Artwork' },
        { id: 'lyrics' as FsPanel, icon: 'music.mic', hint: language === 'ar' ? 'الكلمات' : 'Lyrics' },
        { id: 'queue' as FsPanel, icon: 'music.note.list', hint: language === 'ar' ? 'القائمة' : 'Queue' },
      ]).map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={panel === t.id}
          aria-label={t.hint}
          title={t.hint}
          onClick={() => { showPanel(t.id); poke(); }}
          className={`p-2 rounded-full cursor-pointer transition-colors ${panel === t.id ? 'bg-white/25 text-white' : 'text-white/60 hover:text-white hover:bg-white/10'}`}
        >
          <SFSymbol name={t.icon as never} className="w-4 h-4" />
        </button>
      ))}
    </div>
  );

  const transport = (
    <div
      className="flex items-center gap-2"
      onMouseEnter={() => setOverTransport(true)}
      onMouseLeave={() => setOverTransport(false)}
    >
      <button
        aria-label={language === 'ar' ? 'خلط' : 'Shuffle'}
        title={language === 'ar' ? 'خلط' : 'Shuffle'}
        onClick={toggleShuffle}
        className={`p-2.5 rounded-full cursor-pointer transition-colors ${isShuffled ? 'text-primary' : 'text-white/60 hover:text-white hover:bg-white/10'}`}
      >
        <SFSymbol name="shuffle" className="w-5 h-5" />
      </button>
      <button
        aria-label={language === 'ar' ? 'السابق' : 'Previous'}
        title={language === 'ar' ? 'السابق' : 'Previous'}
        disabled={!hasPrev}
        onClick={prevTrack}
        className="p-2.5 rounded-full text-white/80 hover:text-white hover:bg-white/10 cursor-pointer disabled:opacity-30 disabled:cursor-default transition-colors"
      >
        <SFSymbol name="backward.fill" className="w-5 h-5 fill-current" />
      </button>
      <button
        aria-label={isPlaying ? (language === 'ar' ? 'إيقاف مؤقت' : 'Pause') : (language === 'ar' ? 'تشغيل' : 'Play')}
        title={isPlaying ? (language === 'ar' ? 'إيقاف مؤقت' : 'Pause') : (language === 'ar' ? 'تشغيل' : 'Play')}
        disabled={!currentTrack}
        onClick={togglePlayPause}
        className="p-4 rounded-full bg-primary text-white hover:bg-primary-hover cursor-pointer shadow-lg disabled:opacity-40 transition-colors"
      >
        <SFSymbol name={isPlaying ? 'pause.fill' : 'play.fill'} className="w-7 h-7 fill-current" />
      </button>
      <button
        aria-label={language === 'ar' ? 'التالي' : 'Next'}
        title={language === 'ar' ? 'التالي' : 'Next'}
        disabled={!hasNext}
        onClick={nextTrack}
        className="p-2.5 rounded-full text-white/80 hover:text-white hover:bg-white/10 cursor-pointer disabled:opacity-30 disabled:cursor-default transition-colors"
      >
        <SFSymbol name="forward.fill" className="w-5 h-5 fill-current" />
      </button>
      <button
        aria-label={repeatMode === 'off' ? (language === 'ar' ? 'تكرار' : 'Repeat') : repeatMode === 'all' ? (language === 'ar' ? 'تكرار الكل' : 'Repeat all') : (language === 'ar' ? 'تكرار واحد' : 'Repeat one')}
        title={repeatMode === 'off' ? (language === 'ar' ? 'تكرار' : 'Repeat') : repeatMode === 'all' ? (language === 'ar' ? 'تكرار الكل' : 'Repeat all') : (language === 'ar' ? 'تكرار واحد' : 'Repeat one')}
        onClick={toggleRepeatMode}
        className={`p-2.5 rounded-full cursor-pointer transition-colors ${repeatMode === 'off' ? 'text-white/60 hover:text-white hover:bg-white/10' : 'text-primary'}`}
      >
        <SFSymbol name={repeatIcon as never} className="w-5 h-5" />
      </button>
    </div>
  );

  const volumeCtl = (
    <div
      className="relative flex items-center"
      onMouseEnter={() => setVolumeHover(true)}
      onMouseLeave={() => setVolumeHover(false)}
      onWheel={(e) => { turnVolume(e.deltaY); poke(); }}
    >
      <button
        aria-label={language === 'ar' ? 'الصوت' : 'Volume'}
        title={language === 'ar' ? 'الصوت' : 'Volume'}
        onClick={() => {
          if (volume <= 0) { setVolume(mutedRestore ?? 70); setMutedRestore(null); }
          else { setMutedRestore(volume); setVolume(0); }
          poke();
        }}
        className={`p-2.5 rounded-full cursor-pointer transition-colors ${volumeOpen ? 'text-white bg-white/10' : 'text-white/60 hover:text-white hover:bg-white/10'}`}
      >
        <SFSymbol name={volumeSymbol(volume)} className="w-5 h-5" />
      </button>
      {volumeOpen && (
        <div className="absolute bottom-full left-1/2 -translate-x-1/2 pb-3 z-20">
          <div className="rounded-xl border border-white/15 bg-black/70 backdrop-blur-md px-2.5 py-3 flex flex-col items-center gap-2">
            {(volumeHover || volumeHeld) && (
              <span className="text-2xs text-white/90 tabular-nums">{Math.round(volume)}%</span>
            )}
            <div
              ref={volRef}
              className="relative w-6 flex justify-center cursor-pointer touch-none"
              style={{ height: 116 }}
              onPointerDown={(e) => {
                (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
                setVolumeHeld(true); setMutedRestore(null);
                setVolume(volumeFromPointer(e.clientY)); poke();
              }}
              onPointerMove={(e) => { if (volumeHeld) { setVolume(volumeFromPointer(e.clientY)); poke(); } }}
              onPointerUp={() => setVolumeHeld(false)}
              onPointerCancel={() => setVolumeHeld(false)}
            >
              <div className="absolute inset-y-0 w-1.5 rounded-full bg-white/20" />
              <div className="absolute bottom-0 w-1.5 rounded-full bg-primary" style={{ height: `${volume}%` }} />
              <div
                className="absolute w-3.5 h-3.5 rounded-full bg-white shadow"
                style={{ bottom: `calc(${volume}% - 7px)` }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const meta = (
    <div className="flex flex-col items-center gap-1 w-full min-w-0" style={{ transition: anim, opacity: shown ? 1 : 0 }}>
      <div className="flex items-center gap-2 w-full min-w-0">
        <div className="flex-1 min-w-0" />
        <div
          className={`min-w-0 truncate text-center font-semibold text-white text-2xl ${currentTrack?.album ? 'cursor-pointer hover:underline' : ''}`}
          onClick={currentTrack?.album ? goAlbum : undefined}
          onContextMenu={(e) => { if (currentTrack) { e.preventDefault(); setMenuOpen(true); openContextMenu(e, 'track', currentTrack); setTimeout(() => setMenuOpen(false), 500); } }}
          title={currentTrack?.t || ''}
        >
          {currentTrack?.t || (language === 'ar' ? 'لا شيء يعمل' : 'Nothing playing')}
        </div>
        <div className="flex-1 min-w-0 flex items-center gap-2">
          {currentTrack?.explicit && (
            <span className="flex-none text-3xs font-semibold border border-white/50 rounded px-1 text-white/80">E</span>
          )}
          <button
            aria-label={isLiked ? (language === 'ar' ? 'إزالة من المكتبة' : 'Remove from library') : (language === 'ar' ? 'إضافة إلى المكتبة' : 'Add to library')}
            title={isLiked ? (language === 'ar' ? 'إزالة من المكتبة' : 'Remove from library') : (language === 'ar' ? 'إضافة إلى المكتبة' : 'Add to library')}
            disabled={!currentTrack}
            onClick={() => { if (currentTrack) { toggleLike(currentTrack); poke(); } }}
            className={`flex-none p-1.5 rounded-full cursor-pointer transition-colors ${isLiked ? 'text-primary' : 'text-white/50 hover:text-white'}`}
          >
            <SFSymbol name="liked-songs-star" className="w-4 h-4 fill-current" />
          </button>
        </div>
      </div>
      {currentTrack && (
        <div className="flex w-full min-w-0 justify-center">
          <div className="truncate text-white/60 text-sm-plus">
            {artists.map((name, i) => (
              <React.Fragment key={`${name}-${i}`}>
                {i > 0 && <span className="opacity-60">, </span>}
                <button className="hover:underline hover:text-white/90 cursor-pointer" onClick={() => goArtist(name)}>
                  {romText(name)}
                </button>
              </React.Fragment>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  const seek = (
    <div className="flex items-center gap-2 w-full" style={{ transition: anim, opacity: shown ? 1 : 0 }}>
      <LiveClock>
        {(position) => (
          <span className="w-11 flex-none text-end tabular-nums text-xs text-white/60">{clock(pending != null ? pending * total : position)}</span>
        )}
      </LiveClock>
      <div className="flex-1 min-w-0 relative flex items-center" style={{ height: 20 }}>
        <div
          ref={seekRef}
          className={`relative flex-1 flex items-center ${seekable ? 'cursor-pointer' : 'cursor-default'} touch-none`}
          style={{ height: 20 }}
          onPointerDown={(e) => {
            if (!seekable) return;
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
            const f = fracFromEvent(e.clientX);
            setPending(f); setSeekHeld(true); setHoverAt(f); poke();
          }}
          onPointerMove={(e) => {
            const f = fracFromEvent(e.clientX);
            setHoverAt(f);
            if (seekHeld && seekable) { setPending(f); poke(); }
          }}
          onPointerLeave={() => setHoverAt(null)}
          onPointerUp={(e) => {
            if (!seekHeld) return;
            const f = fracFromEvent(e.clientX);
            seekTrack(f * total);
            setPending(null); setSeekHeld(false); poke();
          }}
        >
          <div className="absolute inset-x-0 h-1 rounded-full bg-white/20" style={{ top: 8 }} />
          <LiveClock>
            {(position) => {
              const progress = progressAt(position);
              return (
                <>
                  <div className="absolute h-1 rounded-full bg-primary" style={{ top: 8, width: `${progress * 100}%` }} />
                  <div
                    className="absolute w-3 h-3 rounded-full bg-white shadow"
                    style={{ left: `calc(${progress * 100}% - 6px)`, top: 4.5, opacity: seekable && (seekHeld || hoverAt != null) ? 1 : 0, transition: 'opacity .15s' }}
                  />
                </>
              );
            }}
          </LiveClock>
          {(hoverAt != null || pending != null) && seekable && (
            <span
              className="absolute -top-6 -translate-x-1/2 text-2xs tabular-nums bg-black/80 text-white rounded px-1.5 py-0.5 pointer-events-none"
              style={{ left: `${((hoverAt ?? pending) ?? 0) * 100}%` }}
            >
              {clock(((hoverAt ?? pending) ?? 0) * total)}
            </span>
          )}
        </div>
      </div>
      <span className="w-11 flex-none tabular-nums text-xs text-white/60">{clock(total)}</span>
    </div>
  );

  const strip = (
    <div className="flex items-center gap-3 w-full min-w-0" style={{ transition: anim, opacity: shown ? 1 : 0 }}>
      {currentTrack?.coverUrl ? (
        <Art
          src={currentTrack.coverUrl}
          alt={currentTrack.t}
          className="w-11 h-11 rounded-control object-cover flex-none cursor-pointer"
          onClick={currentTrack.album ? goAlbum : undefined}
        />
      ) : (
        <div className="w-11 h-11 rounded-control bg-white/10 flex-none flex items-center justify-center">
          <SFSymbol name="music.note" className="w-5 h-5 opacity-40 text-white" />
        </div>
      )}
      <div className="flex-1 min-w-0">
        <div
          className={`truncate font-semibold text-white text-sm-plus ${currentTrack?.album ? 'cursor-pointer hover:underline' : ''}`}
          onClick={currentTrack?.album ? goAlbum : undefined}
          onContextMenu={(e) => { if (currentTrack) { e.preventDefault(); setMenuOpen(true); openContextMenu(e, 'track', currentTrack); setTimeout(() => setMenuOpen(false), 500); } }}
        >
          {currentTrack?.t || '—'}
        </div>
        <div className="truncate text-white/60 text-xs-plus">
          {artists.map((name, i) => (
            <React.Fragment key={`${name}-${i}`}>
              {i > 0 && <span>, </span>}
              <button className="hover:underline cursor-pointer" onClick={() => goArtist(name)}>{romText(name)}</button>
            </React.Fragment>
          ))}
        </div>
      </div>
      <button
        aria-label={isLiked ? (language === 'ar' ? 'إزالة من المكتبة' : 'Remove from library') : (language === 'ar' ? 'إضافة إلى المكتبة' : 'Add to library')}
        disabled={!currentTrack}
        onClick={() => { if (currentTrack) toggleLike(currentTrack); }}
        className={`flex-none p-2 rounded-full ${isLiked ? 'text-primary' : 'text-white/50 hover:text-white'}`}
      >
        <SFSymbol name="liked-songs-star" className="w-4 h-4 fill-current" />
      </button>
    </div>
  );

  const lyricsScale = Math.min(1.35, Math.max(0.8, prefs.fsLyricsScale));
  const lyricsPanel = (
    <section
      aria-label={language === 'ar' ? 'كلمات الأغاني' : 'Song lyrics'}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto px-2"
      style={{ fontSize: `calc(${focusedLyrics ? 'clamp(1.75rem, 3.8vw, 4.75rem)' : '1rem'} * ${lyricsScale})` }}
    >
      {sonoraLines.length > 0 ? (
        <div className={focusedLyrics
          ? 'mx-auto flex max-w-[min(100%,52rem)] flex-col gap-[0.7em] py-[28vh]'
          : 'mx-auto flex max-w-lg flex-col gap-3 py-4'}>
        <SonoraResolve take={lyricsRevision} animated={!prefs.reduceMotion}>
          {sonoraLines.map((line, idx) => {
            const active = idx === activeIdx;
            const past = idx < activeIdx;
            const departing = idx === departingIdx;
            const counter = line.voice === 'counter';
            const gap = instrumentalGapBefore(
              sonoraLines.map((l) => ({ start: l.start, end: l.end, words: l.words })),
              idx,
            );
            // Sonora `background_line_singing`: a finished line still inside
            // its sung window thins its blur instead of hazing fully.
            // Frozen-equivalent clock: identical output without renders.
            const still = stillNow(
              { start: line.start, end: line.end, words: line.words },
              clockNow,
            );
            const singingTail = !active && prefs.blurLyrics && (() => {
              const end = line.words
                ? [...line.words].reverse().find((w) => w.text.trim())
                : undefined;
              const sungEnd = end ? Math.max(end.end, end.start) : line.end;
              return sungEnd !== undefined && still >= line.start && still < sungEnd;
            })();
            const lineProps = {
              line,
              active,
              singing: isPlaying,
              karaokeOn: prefs.karaoke,
              animated: !prefs.reduceMotion,
              palette: FS_LYRIC_PALETTE,
              showRomanized: prefs.romanize,
              laneTake: active ? arrival : departing ? departure : 0,
              laneDir: (active ? 'in' : departing ? 'out' : null) as 'in' | 'out' | null,
            };
            return (
              <React.Fragment key={idx}>
              {gap >= INSTRUMENTAL_BREAK && (active ? (
                <SonoraLiveNow enabled={isPlaying}>
                  {(now) => (
                    <SonoraBreakNotes
                      progress={progressBetween(line.start - gap, line.start, now)}
                      past={now >= line.start}
                      palette={FS_LYRIC_PALETTE}
                      noteClass={focusedLyrics ? 'self-start text-[0.72em]' : 'text-lg'}
                      noteCount={focusedLyrics ? 1 : 3}
                      onSeek={() => seekTrack(line.start - gap)}
                    />
                  )}
                </SonoraLiveNow>
              ) : (
                <SonoraBreakNotes
                  progress={progressBetween(line.start - gap, line.start, still)}
                  past={still >= line.start}
                  palette={FS_LYRIC_PALETTE}
                  noteClass={focusedLyrics ? 'self-start text-[0.72em]' : 'text-lg'}
                  noteCount={focusedLyrics ? 1 : 3}
                  onSeek={() => seekTrack(line.start - gap)}
                />
              ))}
              <p
                ref={active ? activeLineRef : undefined}
                className={`sn-line-anim transition ${focusedLyrics ? 'text-start leading-tight tracking-tight' : 'text-center leading-relaxed'}${counter ? (focusedLyrics ? ' italic' : ' italic text-right') : ''}`}
                dir={focusedLyrics ? 'auto' : undefined}
                style={{
                  color: active ? '#fff' : past ? 'rgba(255,255,255,.45)' : counter ? 'rgba(255,255,255,.55)' : 'rgba(255,255,255,.75)',
                  fontWeight: focusedLyrics || active ? 700 : 400,
                  transform: !focusedLyrics && active ? 'scale(1.04)' : undefined,
                  filter: !active && prefs.blurLyrics ? (singingTail ? 'blur(0.75px)' : 'blur(1.5px)') : 'none',
                  opacity: !active && prefs.blurLyrics ? 0.6 : 1,
                }}
              >
                {active ? (
                  <SonoraLiveNow enabled={isPlaying}>
                    {(now) => <SonoraLineContent {...lineProps} now={now} />}
                  </SonoraLiveNow>
                ) : (
                  <SonoraLineContent {...lineProps} now={still} />
                )}
              </p>
              </React.Fragment>
            );
          })}
          {(lyricSource || lyricWriters?.length || lyricHits.length > 1) && (
            <div className="pt-1 text-center text-2xs text-white/40">
              {lyricSource && <span>{lyricSource}</span>}
              {lyricWriters && lyricWriters.length > 0 && (
                <span className="block truncate" title={lyricWriters.join(', ')}>
                  {lyricWriters.join(', ')}
                </span>
              )}
              {lyricHits.length > 1 && (
                <span className="mt-1 inline-flex items-center gap-1">
                  <span>{language === 'ar' ? 'النسخة:' : 'Version:'}</span>
                  <select
                    aria-label={language === 'ar' ? 'اختيار نسخة الكلمات' : 'Choose lyrics version'}
                    className="max-w-[180px] cursor-pointer rounded bg-transparent px-1 py-0.5 text-2xs text-white/70 underline"
                    value={lyricHits.indexOf(currentLyricHit as never)}
                    onChange={(e) => chooseLyric(Number(e.target.value))}
                  >
                    {lyricHits.map((hit, i) => (
                      <option key={`${hit.source}-${i}`} value={i} className="text-black">
                        {hit.source}{hit.lyrics.kind === 'synced' ? (hit.lyrics.lines.some((l) => (l.words?.length ?? 0) > 0) ? ' • karaoke' : ' • synced') : ''}
                      </option>
                    ))}
                  </select>
                </span>
              )}
            </div>
          )}
        </SonoraResolve>
        </div>
      ) : plain ? (
        <>
          <p
            dir={focusedLyrics ? 'auto' : undefined}
            className={`mx-auto whitespace-pre-line text-white/80 ${focusedLyrics ? 'max-w-[min(100%,52rem)] py-[28vh] text-start font-bold leading-relaxed tracking-tight' : 'max-w-lg py-6 text-center leading-loose'}`}
          >{romText(plain)}</p>
          {prefs.romanize && currentLyricHit?.lyrics.kind === 'plain' && currentLyricHit.lyrics.romanized &&
            currentLyricHit.lyrics.romanized.text !== plain && (
            <p className={`mx-auto whitespace-pre-line pb-6 text-[0.85em] leading-loose text-white/50 ${focusedLyrics ? 'max-w-[min(100%,52rem)] text-start' : 'max-w-lg text-center'}`}>
              {currentLyricHit.lyrics.romanized.text}
            </p>
          )}
        </>
      ) : lyricsState.kind === 'instrumental' ? (
        <div className="h-full flex flex-col items-center justify-center gap-2 text-white/40 text-sm">
          <SFSymbol name="music.mic" className="w-6 h-6" />
          <span>{language === 'ar' ? 'مقطوعة موسيقية بدون كلمات' : 'Instrumental — no lyrics to show'}</span>
        </div>
      ) : lyricsState.kind === 'failed' ? (
        <div className="h-full flex items-center justify-center text-white/40 text-sm">
          {language === 'ar' ? 'تعذر تحميل الكلمات. تحقق من الاتصال.' : 'Could not load lyrics. Check your connection.'}
        </div>
      ) : (
        <div className="h-full flex items-center justify-center text-white/40 text-sm">
          {language === 'ar' ? 'لا توجد كلمات متاحة' : 'No lyrics available'}
        </div>
      )}
    </section>
  );

  const queuePanel = (
    <div className="flex-1 min-w-0 min-h-0 overflow-y-auto px-2 py-2">
      <div className="flex flex-col gap-1 max-w-lg mx-auto">
        {queue.map((t, i) => {
          const active = i === queueIndex;
          return (
            <button
              key={t.queueSlotId || `${t.t}_${t.a}_${i}`}
              onClick={() => { playTrack(t, queue, i); poke(); }}
              className={`flex items-center gap-3 rounded-xl px-3 py-2 text-start cursor-pointer transition-colors ${active ? 'bg-white/15' : 'hover:bg-white/8'}`}
            >
              {t.coverUrl ? (
                <Art src={t.coverUrl} alt={t.t} className="w-10 h-10 rounded-control object-cover flex-none" />
              ) : (
                <div className="w-10 h-10 rounded-control bg-white/10 flex-none" />
              )}
              <div className="flex-1 min-w-0">
                <div className={`truncate text-sm ${active ? 'text-white font-semibold' : 'text-white/85'}`}>{t.t}</div>
                <div className="truncate text-xs text-white/50">{t.a}</div>
              </div>
              <span className="text-xs text-white/40 tabular-nums flex-none">{t.d || '--:--'}</span>
            </button>
          );
        })}
        {queue.length === 0 ? (
          <div className="flex flex-col items-center gap-3 text-center py-10 px-6">
            <div className="text-white/40 text-sm">
              {language === 'ar' ? 'القائمة فارغة' : 'Queue is empty'}
            </div>
            <button
              type="button"
              onClick={() => { setCurrentView('home'); setFullscreenView(false); poke(); }}
              className="px-4 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-xs font-semibold cursor-pointer transition-colors"
            >
              {language === 'ar' ? 'تصفح الموسيقى' : 'Browse music'}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-fullscreen overflow-hidden"
      style={{ background: focusedLyrics ? '#34343d' : '#0b0b10', cursor: !awake ? 'none' : undefined }}
      onMouseMove={poke}
      onMouseDown={poke}
      onWheel={poke}
    >
      <style>{`
        @keyframes sadda-blob-a { 0%,100% { transform: translate(0,0) scale(1); } 50% { transform: translate(6vw,4vh) scale(1.12); } }
        @keyframes sadda-blob-b { 0%,100% { transform: translate(0,0) scale(1.05); } 50% { transform: translate(-5vw,6vh) scale(0.94); } }
        @keyframes sadda-blob-c { 0%,100% { transform: translate(0,0) scale(0.96); } 50% { transform: translate(4vw,-5vh) scale(1.1); } }
        @keyframes sadda-fs-in { from { opacity: 0; } to { opacity: 1; } }
      `}</style>

      {/* Ambient: Apple-style dark stage + cover-tinted glow field.
          Outer wrapper anchors (CSS `translate`); inner layer carries the
          gradient + blur + drift so the animation never fights centering. */}
      {focusedLyrics ? null : prefs.ambient ? (
        <div className="absolute inset-0 overflow-hidden bg-black" style={{ transition: 'opacity .8s ease' }}>
          {BLOBS.map((s, i) => {
            const c = blobPalette[i];
            return (
              <div
                key={i}
                className="absolute"
                style={{
                  left: `${s[0] * 100}%`,
                  top: `${s[1] * 100}%`,
                  width: `min(${s[2] * 46}vw, ${s[2] * 66}vh)`,
                  aspectRatio: '1',
                  translate: '-50% -50%',
                }}
              >
                <div
                  className="absolute inset-0 rounded-full"
                  style={{
                    background: `radial-gradient(circle, ${rgba(c, 0.85)} 0%, ${rgba(c, 0.38)} 45%, transparent 70%)`,
                    filter: 'blur(60px)',
                    opacity: 0.8,
                    willChange: 'transform',
                    animation: prefs.ambientMotion && !prefs.reduceMotion
                      ? `${['sadda-blob-a', 'sadda-blob-b', 'sadda-blob-c'][i % 3]} ${s[3]}s ease-in-out infinite`
                      : 'none',
                    transition: 'background .8s ease',
                  }}
                />
              </div>
            );
          })}
          {/* Soft white atmosphere over the field. */}
          <div
            aria-hidden="true"
            className="absolute left-1/2 top-[8%] pointer-events-none rounded-full"
            style={{
              width: 'min(720px, 80vw)',
              height: 300,
              translate: '-50% -50%',
              background: 'radial-gradient(ellipse at center, rgba(255,255,255,0.20) 0%, rgba(140,160,255,0.10) 45%, transparent 75%)',
              filter: 'blur(90px)',
            }}
          />
          {/* Grain overlay removed — was causing visible static/distortion on some displays. */}
          {/* Readability scrims: darken low end for controls, lift the top. */}
          <div className="absolute inset-0" style={{ background: 'linear-gradient(to bottom, rgba(0,0,0,.30) 0%, transparent 30%, transparent 55%, rgba(0,0,0,.55) 100%)' }} />
        </div>
      ) : (
        <div className="absolute inset-0" style={{ background: 'linear-gradient(to bottom, #101014 0%, #0b0b10 40%, #060608 100%)' }} />
      )}

      {/* Visualizer behind the artwork (Sonora: bottom-anchored, only in artwork tab). */}
      {visualizerOn && (
        <div className="absolute left-0 right-0 bottom-0 pointer-events-none" style={{ height: '38%' }}>
          <AudioVisualizer
            getAnalyser={getAnalyser}
            isPlaying={isPlaying}
            visualStyle={prefs.visualizerStyle === 'both' || prefs.visualizerStyle === 'bars' || prefs.visualizerStyle === 'wave' ? prefs.visualizerStyle : 'both'}
            absolute={prefs.visualizerAbsolute}
            volume={volume}
            barColor={tint ? tint.rgb : '#FF0436'}
            className="absolute inset-0 w-full h-full"
          />
        </div>
      )}
      {/* Veil band over the visualizer under the controls (Sonora VEIL 34% / 12px). */}
      {visualizerOn && shown && !prefs.reduceMotion && (
        <div
          className="absolute left-0 right-0 bottom-0 pointer-events-none"
          style={{
            height: '34%',
            background: 'linear-gradient(to top, rgba(5,5,10,.72) 0%, rgba(5,5,10,.35) 55%, transparent 100%)',
            backdropFilter: 'blur(12px)',
            WebkitBackdropFilter: 'blur(12px)',
            maskImage: 'linear-gradient(to top, black 40%, transparent 100%)',
            WebkitMaskImage: 'linear-gradient(to top, black 40%, transparent 100%)',
            opacity: 1 - hide,
            transition: anim,
          }}
        />
      )}

      {/* Content */}
      <div
        className="relative h-full flex flex-col px-6 sm:px-10 pb-6 pt-4"
        style={{ animation: prefs.reduceMotion ? 'none' : 'sadda-fs-in .25s ease' }}
      >
        <div className={`relative flex-1 min-h-0 w-full flex items-center justify-center gap-8 ${split ? 'flex-row' : 'flex-col'}`}>
          {/* Cover + meta column */}
          {!focusedLyrics && (
          <div className={`flex flex-col items-center justify-center gap-5 min-w-0 ${split ? 'flex-1 h-full' : 'w-full'}`}>
            {currentTrack?.coverUrl ? (
              <div
                key={currentTrack.coverUrl}
                className={`${split ? 'w-[min(34vw,46vh,420px)]' : 'w-[min(58vw,32vh,320px)]'} aspect-square`}
                style={{ animation: prefs.reduceMotion ? 'none' : 'sadda-fs-in .3s ease' }}
              >
                <Art
                  src={currentTrack.coverUrl}
                  alt={currentTrack.t}
                  className={`w-full h-full rounded-2xl object-cover shadow-2xl ${currentTrack.album ? 'cursor-pointer' : ''}`}
                  onClick={currentTrack.album ? goAlbum : undefined}
                />
              </div>
            ) : (
              <div className={`${split ? 'w-[min(34vw,46vh,420px)]' : 'w-[min(58vw,32vh,320px)]'} aspect-square rounded-2xl bg-white/10 flex items-center justify-center`}>
                <SFSymbol name="music.note" className="w-16 h-16 opacity-30 text-white" />
              </div>
            )}
            {meta}
            {split && (
              <div className="w-full max-w-[420px] flex flex-col items-center gap-3" style={{ transform: `translateY(${24 * hide}px)`, transition: anim }}>
                {seek}
                <div className="w-full flex items-center">
                  <div className="flex-1 min-w-0" />
                  {transport}
                  <div className="flex-1 min-w-0 flex justify-end">{volumeCtl}</div>
                </div>
              </div>
            )}
          </div>
          )}

          {/* Side panel (Lyrics | Queue) */}
          {panel !== 'artwork' && (
            <div className={`relative flex flex-col min-w-0 min-h-0 ${focusedLyrics ? 'w-full flex-1' : split ? 'flex-1 h-full' : 'w-full flex-none'}`} style={{ maxHeight: split || focusedLyrics ? '100%' : '32vh' }}>
              {panel === 'lyrics' ? lyricsPanel : queuePanel}
              {shown && (
                <div className="flex justify-center pt-2" style={{ opacity: 1 - hide, transition: anim }}>
                  {pill}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Strip (narrow + panel open) + dock */}
        {!split && !focusedLyrics && panel !== 'artwork' && (
          <div className="w-full max-w-2xl mx-auto">{strip}</div>
        )}
        {!split && (
          <div
            className="w-full max-w-[420px] mx-auto flex flex-col items-center gap-3"
            style={{ opacity: shown ? 1 : 0, transform: `translateY(${shown ? 0 : 24}px)`, transition: anim, pointerEvents: shown ? 'auto' : 'none', visibility: shown ? 'visible' : 'hidden' }}
          >
            {panel === 'artwork' && pill}
            {seek}
            <div className="w-full flex items-center">
              <div className="flex-1 min-w-0" />
              {transport}
              <div className="flex-1 min-w-0 flex justify-end">{volumeCtl}</div>
            </div>
          </div>
        )}
        {panel === 'artwork' && split && (
          <div className="flex justify-center pt-2" style={{ opacity: shown ? 1 : 0, transition: anim }}>
            {pill}
          </div>
        )}
      </div>

      {/* Leave button (Sonora: bottom-right, rides idle spring, not the setting). */}
      {idle < 1 && (
        <div
          className="absolute right-5 bottom-5"
          style={{ opacity: 1 - idle, transform: `translateY(${24 * idle}px)`, transition: anim }}
          onMouseEnter={() => { setOverLeave(true); poke(); }}
          onMouseLeave={() => setOverLeave(false)}
        >
          <button
            aria-label={language === 'ar' ? 'مغادرة ملء الشاشة' : 'Leave fullscreen'}
            title={language === 'ar' ? 'مغادرة ملء الشاشة' : 'Leave fullscreen'}
            onClick={() => setFullscreenView(false)}
            className="p-2.5 rounded-full bg-white/10 hover:bg-white/20 text-white backdrop-blur-md cursor-pointer transition-colors"
          >
            <SFSymbol name="chevron.down" className="w-5 h-5" />
          </button>
        </div>
      )}
    </div>
  );
};
