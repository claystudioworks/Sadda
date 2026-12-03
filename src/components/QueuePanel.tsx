import React, { useState, useEffect, useRef } from 'react';
import { usePlayerStatic } from '../context/PlayerContext';
import { getLivePosition } from '../context/playback/positionClock';
import { useJam } from '../context/JamContext';
import { SFSymbol } from './icons/SFSymbol';
import { Art } from './common/Art';
import { Track, SyncedLyricLine } from '../types';
import { createLogger } from '../utils/logger';
import { isTrackFromRealAlbum } from '../utils/trackSource';
import { Button } from '@pikoloo/darwin-ui';
import { Tabs, TabsList, TabsTrigger } from './ui/Tabs';
import { transliterate } from 'transliteration';

const log = createLogger('QueuePanel');

const MIN_WIDTH = 280;
const MAX_WIDTH = 480;
const DEFAULT_WIDTH = 320;
const STORAGE_KEY = 'sadda_queue_panel_width';

const formatLyricTime = (seconds: number): string => {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
};

import { DropZone } from './dnd/DropZone';
import { DraggableTrackSource } from './dnd/DraggableTrackSource';
import { JamQueueList, QueueList } from './queue/QueueList';
import { useStableCallback } from '../hooks/useStableCallback';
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

const QUEUE_LYRIC_PALETTE: SonoraTextPalette = {
  base: 'var(--ink)',
  active: '#FF0436',
  karaoke: '#FF0436',
  past: 'var(--ink-faint)',
  ahead: 'var(--ink-faint)',
  lane: 'var(--ink-faint)',
  laneActive: 'var(--ink)',
  romanized: 'var(--ink-faint)',
  note: 'rgba(130,130,140,1)',
  noteActive: '#FF0436',
};

export const QueuePanel: React.FC = () => {
  const {
    queue,
    queueIndex,
    playTrack,
    seekTrack,
    isQueueOpen,
    toggleQueuePanel,
    language,
    currentLyrics,
    lyricsState,
    lyricHits,
    currentLyricHit,
    chooseLyric,
    lyricsRevision,
    isPlaying,
    openContextMenu,
    currentTrack,
    activeQueueTab,
    setActiveQueueTab,
    openArtworkModal,
    openAlbumPage,
    openTrackPage,
    setCurrentView,
  } = usePlayerStatic();

  const {
    isJamActive,
    isHost,
    joinCode,
    participants,
    leaveJam,
    openJamModal,
    isWebRTCStreaming,
  } = useJam();

  const [copied, setCopied] = useState(false);
  const activeLyricRef = useRef<HTMLParagraphElement | null>(null);
  const queueScrollRef = useRef<HTMLDivElement | null>(null);
  const jamQueueScrollRef = useRef<HTMLDivElement | null>(null);
  const onJamRowPlay = useStableCallback((tr: Track, i: number) => playTrack(tr, queue, i));
  // Stable handlers: this panel re-renders on every clock tick, the memoized
  // QueueList must not.
  const onQueueRowPlay = useStableCallback((tr: Track, i: number) => {
    log.debug('Queue row click', { track: tr.t, index: i });
    playTrack(tr, queue, i);
  });
  const onQueueRowContextMenu = useStableCallback((e: React.MouseEvent, tr: Track, i: number) => {
    log.debug('Queue row right-click context menu', { track: tr.t, index: i });
    openContextMenu(e, 'track', tr);
  });
  // Romanization (Sonora romanize.rs parity, client-side): transliterate
  // CJK/Kana/Hangul/Cyrillic when enabled; leave Arabic/Latin untouched
  // (the lib mangles Arabic, and Latin needs nothing). Sonora romanizes
  // server-side (japanese.rs kana→hepburn + romanize.rs homoglyph fix); the
  // writing-system regex below is the client twin of that scope — every
  // rendered lane (lead line, background lane, words) goes through it.
  // Toggle: Settings → Comfort & Display.
  let romanizeOn = false;
  try { romanizeOn = localStorage.getItem('sadda_romanize_lyrics') === 'true'; } catch {}
  let karaokeOn = true;
  try { karaokeOn = localStorage.getItem('sadda_karaoke_lyrics') !== 'false'; } catch {}
  let reduceMotion = false;
  try { reduceMotion = localStorage.getItem('sadda_reduce_motion') === 'true'; } catch {}
  const lyricsAnimated = !reduceMotion;
  const romText = (s: string) => {
    if (!romanizeOn || !s) return s;
    if (!/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\u0400-\u04ff]/.test(s)) return s;
    try {
      const out = transliterate(s);
      return out && !/[@]/.test(out) ? out : s;
    } catch { return s; }
  };
  // ── Sonora `state::Lyrics` view model ───────────────────────────────────
  // Prefer the engine hit (lanes[] + voice + romanized); fall back to the
  // legacy single-`secondary` shape (Tauri Rust chain).
  interface LaneView {
    text: string;
    words?: Array<{ start: number; end: number; text: string }>;
    romanized?: string;
    start?: number;
    end?: number;
  }
  interface LineView {
    time: number;
    end?: number;
    text: string;
    romanized?: string;
    words?: Array<{ start: number; end: number; text: string }>;
    lanes: LaneView[];
    voice: 'lead' | 'counter';
  }
  const viewLines: LineView[] | undefined = React.useMemo(() => {
    if (currentLyricHit?.lyrics.kind === 'synced') {
      return currentLyricHit.lyrics.lines.map((l) => ({
        time: l.start,
        end: l.end,
        text: l.text,
        romanized: l.romanized?.text,
        words: l.words,
        lanes: l.secondary.map((s) => ({
          text: s.text,
          words: s.words,
          romanized: s.romanized?.text,
          start: s.start,
          end: s.end,
        })),
        voice: l.voice,
      }));
    }
    if (currentLyrics?.syncedLyrics?.length) {
      return currentLyrics.syncedLyrics.map((l: SyncedLyricLine) => ({
        time: l.time,
        end: l.end,
        text: romanizeOn ? romText(l.text) : l.text,
        words: l.words,
        lanes: l.secondary ? [{ text: romanizeOn ? romText(l.secondary) : l.secondary }] : [],
        voice: 'lead' as const,
      }));
    }
    return undefined;
    // romText is a render-scope helper reading the same romanizeOn flag.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [currentLyricHit, currentLyrics, romanizeOn]);
  const lyricStarts = React.useMemo(() => viewLines?.map((l) => l.time) ?? [], [viewLines]);
  // Sonora flip: line changes land within ~250ms without re-rendering the
  // parent on any clock — renders happen only when the index changes.
  const lyricActiveIdx = useSonoraFlip(
    lyricStarts,
    isPlaying && activeQueueTab === 'lyrics',
  );
  const { departingIdx, arrival, departure } = useSonoraVerse(lyricActiveIdx);
  // Inactive lines only need past/future, which changes with the active
  // index (a re-render), so reading the clock once per render is exact.
  const clockNow = getLivePosition();
  const plainText = currentLyricHit?.lyrics.kind === 'plain'
    ? (currentLyricHit.lyrics.text || undefined)
    : currentLyrics?.plainLyrics;
  const lyricSource = currentLyricHit?.source ?? currentLyrics?.source;
  const lyricWriters = currentLyricHit?.writers?.length
    ? currentLyricHit.writers
    : currentLyrics?.writers;
  const showLyricsLoading = currentLyrics === null || lyricsState.kind === 'loading';

  // Resizable Panel State with LocalStorage persistence
  const [width, setWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (!isNaN(parsed) && parsed >= MIN_WIDTH && parsed <= MAX_WIDTH) {
          return parsed;
        }
      }
    } catch (e) {
      log.warn('Failed to read panel width from localStorage', e);
    }
    return DEFAULT_WIDTH;
  });

  const [isDragging, setIsDragging] = useState(false);

  // Auto-scroll active lyric into center view
  useEffect(() => {
    if (activeQueueTab === 'lyrics' && activeLyricRef.current) {
      activeLyricRef.current.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    }
  }, [lyricActiveIdx, activeQueueTab, lyricsRevision, reduceMotion]);

  // Drag event handler for left edge handle
  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      const x = typeof e?.clientX === 'number' ? e.clientX : NaN;
      const vw = typeof window?.innerWidth === 'number' ? window.innerWidth : NaN;
      if (!Number.isFinite(x) || !Number.isFinite(vw)) return;
      let newWidth: number;
      if (language === 'ar') {
        newWidth = x;
      } else {
        newWidth = vw - x;
      }
      if (!Number.isFinite(newWidth)) return;
      const clamped = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, newWidth));
      if (!Number.isFinite(clamped)) return;
      setWidth(clamped);
    };

    const handleMouseUp = () => {
      setIsDragging(false);
    };

    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, language]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, width.toString());
    } catch (e) {
      log.warn('Failed to save panel width to localStorage', e);
    }
  }, [width]);

  // Listen for custom event 'open-queue-tab' if dispatched from JamContext or PlayerBar
  useEffect(() => {
    const handleOpenTab = (e: CustomEvent<string>) => {
      if (e.detail && ['queue', 'lyrics', 'jam'].includes(e.detail)) {
        if (!isQueueOpen) {
          toggleQueuePanel();
        }
        setActiveQueueTab(e.detail as 'queue' | 'lyrics' | 'jam');
      }
    };
    window.addEventListener('open-queue-tab', handleOpenTab);
    return () => window.removeEventListener('open-queue-tab', handleOpenTab);
  }, [isQueueOpen, toggleQueuePanel, setActiveQueueTab]);

  useEffect(() => {
    if (
      activeQueueTab === 'lyrics' &&
      !(currentLyrics?.syncedLyrics && currentLyrics.syncedLyrics.length > 0) &&
      !currentLyrics?.plainLyrics
    ) {
      log.debug('Lyrics unavailable: showing no-lyrics fallback');
    }
  }, [activeQueueTab, currentLyrics]);

  const copyCode = async () => {
    if (!joinCode) return;
    try {
      await navigator.clipboard.writeText(joinCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = joinCode;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div
      // Collapsed, the panel is only visually hidden (width 0 / opacity 0):
      // inert keeps its buttons out of the tab order and the accessibility
      // tree, so a keyboard user cannot land inside an invisible panel.
      inert={!isQueueOpen}
      aria-hidden={!isQueueOpen}
      className="relative shrink-0 flex h-full select-none overflow-hidden transition duration-300"
      style={{
        width: isQueueOpen ? `${width}px` : '0px',
        opacity: isQueueOpen ? 1 : 0,
        marginRight: isQueueOpen ? 0 : language === 'ar' ? 0 : '-8px',
        marginLeft: isQueueOpen ? 0 : language === 'ar' ? '-8px' : 0,
        pointerEvents: isQueueOpen ? 'auto' : 'none',
        transition: isDragging
          ? 'none'
          : 'width 300ms cubic-bezier(0.16, 1, 0.3, 1), opacity 300ms cubic-bezier(0.16, 1, 0.3, 1), margin 300ms cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      {/* Draggable Handle centered in the gap/padding between cards */}
      {isQueueOpen && (
        <div
          onMouseDown={handleMouseDown}
          className={`absolute top-0 bottom-0 w-4 z-50 cursor-col-resize flex items-center justify-center ${
            language === 'ar' ? '-right-1 translate-x-1/2' : '-left-1 -translate-x-1/2'
          }`}
          title={language === 'ar' ? 'اسحب لتعديل الحجم' : 'Drag to resize panel'}
        >
          <div className="w-1 h-12 rounded-full bg-[var(--line,rgba(255,255,255,0.22))]" />
        </div>
      )}

      <aside
        className="shrink-0 border-s space-y-4 overflow-hidden flex flex-col h-full transition duration-300 border-line bg-canvas"
        style={{
          width: `${width}px`,
        }}
      >
        {/* Header Tabs: Up Next / Live Lyrics / Jam Session */}
        <div className="px-4 pt-4 pb-2 border-b border-line">
          <Tabs
            value={activeQueueTab}
            onValueChange={(val) => setActiveQueueTab(val as 'queue' | 'lyrics' | 'jam')}
          >
            <TabsList className="w-full grid grid-cols-3">
              <TabsTrigger value="queue" icon={<SFSymbol name="music.note.list" className="w-3.5 h-3.5" />}>
                {language === 'ar' ? 'التالي' : 'Up Next'}
              </TabsTrigger>
              <TabsTrigger value="lyrics" icon={<SFSymbol name="quote.bubble" className="w-3.5 h-3.5" />}>
                {language === 'ar' ? 'الكلمات' : 'Lyrics'}
              </TabsTrigger>
              <TabsTrigger value="jam" icon={<SFSymbol name="person.2.fill" className="w-3.5 h-3.5" />}>
                {language === 'ar' ? 'الجلسة' : 'Jam'}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {activeQueueTab === 'queue' ? (
          <div id="tabpanel-queue" role="tabpanel" aria-labelledby="tab-queue" className="flex flex-col flex-1 min-h-0">
          <DropZone id="queue_panel" data={{ type: 'queue' }} className="flex flex-col gap-4 flex-1 min-h-0 px-4 pb-4 overflow-hidden rounded">
            {/* Now Playing artwork header */}
            {currentTrack && (
              <DraggableTrackSource
                track={currentTrack}
                listId="queue_now_playing_artwork"
                onClick={() => {
                  if (isTrackFromRealAlbum(currentTrack) && currentTrack.album) {
                    log.debug('Navigate to album from QueuePanel artwork click', { artist: currentTrack.a, album: currentTrack.album });
                    openAlbumPage(currentTrack.a, currentTrack.album);
                  } else {
                    openTrackPage(currentTrack);
                  }
                }}
                className="relative rounded overflow-hidden shrink-0 border border-tint cursor-pointer bg-surface touch-none active:scale-100"
              >
                <Art
                  src={currentTrack.coverUrl}
                  alt={currentTrack.t}
                  artist={currentTrack.a}
                  album={currentTrack.album}
                  fallbackLetter={currentTrack.t.slice(0, 1).toUpperCase()}
                  size={640}
                  className="w-full aspect-square object-cover"
                />
              </DraggableTrackSource>
            )}

            <div ref={queueScrollRef} className="space-y-1 overflow-y-auto flex-1 min-h-0 will-change-scroll">
              {queue.length === 0 ? (
                /* Empty state (FullscreenView parity): icon + copy + browse CTA */
                <div className="flex flex-col items-center justify-center text-center py-14 px-6 gap-3">
                  <div
                    className="w-14 h-14 rounded-full flex items-center justify-center bg-surface-hover text-ink-faint"
                  >
                    <SFSymbol name="music.note.list" className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-ink">
                      {language === 'ar' ? 'قائمة الانتظار فارغة' : 'Queue is empty'}
                    </p>
                    <p className="text-xs leading-relaxed text-ink-faint">
                      {language === 'ar'
                        ? 'شغّل أي أغنية لتبدأ قائمة الانتظار هنا'
                        : 'Play anything and it will show up here'}
                    </p>
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setCurrentView('home');
                      if (isQueueOpen) toggleQueuePanel();
                    }}
                    className="font-semibold"
                  >
                    {language === 'ar' ? 'تصفح الموسيقى' : 'Browse music'}
                  </Button>
                </div>
              ) : (
              <QueueList
                queue={queue}
                queueIndex={queueIndex}
                language={language}
                scrollRef={queueScrollRef}
                onPlay={onQueueRowPlay}
                onContextMenu={onQueueRowContextMenu}
              />
              )}
            </div>
          </DropZone>
          </div>
        ) : activeQueueTab === 'lyrics' ? (
          <div id="tabpanel-lyrics" role="tabpanel" aria-labelledby="tab-lyrics" className="lyric-sheet flex-1 overflow-y-auto space-y-3 p-4 text-center text-sm font-medium leading-relaxed">
            {showLyricsLoading ? (
              <div className="flex flex-col items-center justify-center py-20 space-y-3">
                <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                <p className="text-xs font-medium text-ink-faint">
                  {language === 'ar' ? 'جاري تحميل الكلمات...' : 'Loading lyrics...'}
                </p>
              </div>
            ) : viewLines && viewLines.length > 0 ? (
              <SonoraResolve take={lyricsRevision} animated={lyricsAnimated}>
              {viewLines.map((line: LineView, idx: number) => {
                const isActive = lyricActiveIdx === idx;
                const isDeparting = departingIdx === idx;
                const gap = instrumentalGapBefore(
                  viewLines.map((l) => ({ start: l.time, end: l.end, words: l.words })),
                  idx,
                );
                const hasBreak = gap >= INSTRUMENTAL_BREAK;
                const sonoraLine: SonoraLineModel = {
                  start: line.time,
                  end: line.end,
                  text: line.text,
                  romanized: line.romanized,
                  words: line.words,
                  lanes: line.lanes,
                  voice: line.voice,
                };
                const lineProps = {
                  line: sonoraLine,
                  active: isActive,
                  singing: isPlaying,
                  karaokeOn,
                  animated: lyricsAnimated,
                  palette: QUEUE_LYRIC_PALETTE,
                  showRomanized: romanizeOn,
                  laneTake: isActive ? arrival : isDeparting ? departure : 0,
                  laneDir: (isActive ? 'in' : isDeparting ? 'out' : null) as 'in' | 'out' | null,
                };
                // B2: the 20Hz sweep clock lives inside SonoraLiveNow — only
                // the active line's subtree re-renders on the tick. Inactive
                // lines render against a frozen-equivalent clock (identical
                // output, no renders).
                const still = stillNow(
                  { start: line.time, end: line.end, words: line.words },
                  clockNow,
                );
                return (
                  <React.Fragment key={idx}>
                  {hasBreak && (isActive ? (
                    <SonoraLiveNow enabled={isPlaying}>
                      {(now) => (
                        <SonoraBreakNotes
                          progress={progressBetween(line.time - gap, line.time, now)}
                          past={now >= line.time}
                          palette={QUEUE_LYRIC_PALETTE}
                          noteClass="lyric-line text-base rounded-control px-3 hover:bg-surface-hover"
                          title={language === 'ar' ? `الانتقال إلى ${formatLyricTime(line.time - gap)}` : `Skip to ${formatLyricTime(line.time - gap)}`}
                          onSeek={() => seekTrack(line.time - gap)}
                        />
                      )}
                    </SonoraLiveNow>
                  ) : (
                    <SonoraBreakNotes
                      progress={progressBetween(line.time - gap, line.time, still)}
                      past={still >= line.time}
                      palette={QUEUE_LYRIC_PALETTE}
                      noteClass="lyric-line text-base rounded-control px-3 hover:bg-surface-hover"
                      title={language === 'ar' ? `الانتقال إلى ${formatLyricTime(line.time - gap)}` : `Skip to ${formatLyricTime(line.time - gap)}`}
                      onSeek={() => seekTrack(line.time - gap)}
                    />
                  ))}
                  <p
                    ref={isActive ? activeLyricRef : null}
                    onClick={() => {
                      log.debug('Seek to lyric timestamp', { time: line.time, text: line.text });
                      seekTrack(line.time);
                    }}
                    className={`sn-line-anim lyric-line transition duration-300 cursor-pointer rounded-control px-3 py-1.5 hover:bg-surface-hover hover:opacity-100 ${
                      isActive
                        ? 'lyric-active text-primary scale-105 font-semibold text-base my-2 bg-surface-hover shadow-sm'
                        : 'opacity-40 text-xs hover:text-ink'
                    }${line.voice === 'counter' ? ' italic text-right' : ''}`}
                    style={line.voice === 'counter' && !isActive ? { opacity: 0.3 } : undefined}
                    title={
                      language === 'ar'
                        ? `الانتقال إلى ${formatLyricTime(line.time)}`
                        : `Skip to ${formatLyricTime(line.time)}`
                    }
                  >
                    {isActive ? (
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
              {/* Sonora aside footer: winning source + writers + picker. */}
              {(lyricSource || lyricWriters?.length || lyricHits.length > 1) && (
                <div className="pt-2 text-2xs text-ink-faint">
                  {lyricSource && (
                    <span>{language === 'ar' ? `المصدر: ${lyricSource}` : `Source: ${lyricSource}`}</span>
                  )}
                  {lyricWriters && lyricWriters.length > 0 && (
                    <span className="block truncate" title={lyricWriters.join(', ')}>
                      {language === 'ar' ? 'كلمات: ' : 'Writers: '}{lyricWriters.join(', ')}
                    </span>
                  )}
                  {lyricHits.length > 1 && (
                    <span className="mt-1 flex items-center justify-center gap-1">
                      <span>{language === 'ar' ? 'النسخة:' : 'Version:'}</span>
                      <select
                        aria-label={language === 'ar' ? 'اختيار نسخة الكلمات' : 'Choose lyrics version'}
                        className="max-w-[180px] cursor-pointer rounded bg-transparent px-1 py-0.5 text-2xs underline"
                        value={lyricHits.indexOf(currentLyricHit as never)}
                        onChange={(e) => chooseLyric(Number(e.target.value))}
                      >
                        {lyricHits.map((hit, i) => (
                          <option key={`${hit.source}-${i}`} value={i}>
                            {hit.source}{hit.lyrics.kind === 'synced' ? (hit.lyrics.lines.some((l) => (l.words?.length ?? 0) > 0) ? ' • karaoke' : ' • synced') : ''}
                          </option>
                        ))}
                      </select>
                    </span>
                  )}
                </div>
              )}
              </SonoraResolve>
            ) : plainText ? (
              <>
                <p className="whitespace-pre-line text-xs opacity-75 text-start">{romText(plainText)}</p>
                {romanizeOn && currentLyricHit?.lyrics.kind === 'plain' && currentLyricHit.lyrics.romanized &&
                  currentLyricHit.lyrics.romanized.text !== plainText && (
                  <p className="whitespace-pre-line text-xs text-start text-ink-faint">
                    {currentLyricHit.lyrics.romanized.text}
                  </p>
                )}
              </>
            ) : lyricsState.kind === 'instrumental' ? (
              <div className="flex flex-col items-center justify-center py-20 space-y-2 opacity-60">
                <SFSymbol name="music.mic" className="w-6 h-6" />
                <p className="text-xs font-medium">
                  {language === 'ar' ? 'مقطوعة موسيقية بدون كلمات' : 'Instrumental — no lyrics to show'}
                </p>
              </div>
            ) : lyricsState.kind === 'failed' ? (
              <div className="p-8 text-xs opacity-50">
                {language === 'ar' ? 'تعذر تحميل الكلمات. تحقق من الاتصال.' : 'Could not load lyrics. Check your connection.'}
              </div>
            ) : (
              <div className="p-8 text-xs opacity-50">
                {language === 'ar' ? 'لا تتوفر كلمات لهذه الأغنية' : 'No lyrics available for this track'}
              </div>
            )}
          </div>
        ) : (
        /* JAM TAB CONTENT */
        <div id="tabpanel-jam" role="tabpanel" aria-labelledby="tab-jam" className="flex-1 flex flex-col min-h-0 overflow-hidden px-4 pb-4">
          {isJamActive ? (
            <div className="flex-1 flex flex-col min-h-0 space-y-3">
              {/* Header Status */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between pb-1 border-b border-tint-strong">
                  <div className="flex items-center gap-2">
                    <SFSymbol name="person.2.fill" className="w-4 h-4 text-primary" />
                    <span className="text-xs font-semibold text-ink">
                      {language === 'ar' ? 'جلسة الاستماع الجماعية' : 'Jam Session'}
                    </span>
                  </div>
                </div>

                {isWebRTCStreaming && (
                  <div
                    className="flex items-center gap-2 px-2.5 py-1.5 rounded-control text-xs font-medium"
                    style={{ background: 'rgba(250, 35, 59, 0.08)', color: '#FF0436' }}
                  >
                    <SFSymbol name="antenna.radiowaves.left.and.right" className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {isHost
                        ? (language === 'ar' ? 'بث مباشر لملف محلي (WebRTC)' : 'Live P2P Broadcasting Local File')
                        : (language === 'ar' ? 'استقبال بث مباشر من المستضيف' : 'Receiving Host WebRTC Audio Stream')}
                    </span>
                  </div>
                )}
              </div>

              {/* Join Code Box */}
              {joinCode && (
                <button
                  onClick={copyCode}
                  className="w-full flex items-center justify-center gap-2 py-2 rounded-control transition cursor-pointer group bg-tint hover:bg-tint-strong border border-tint-strong"
                  title={language === 'ar' ? 'انقر لنسخ رمز الجلسة' : 'Click to copy code'}
                  aria-label={language === 'ar' ? 'نسخ رمز الجلسة' : 'Copy session code'}
                >
                  <span
                    className="text-sm font-semibold tracking-[0.25em] text-ink"
                    style={{ fontFamily: 'var(--font-numeral)' }}
                  >
                    {joinCode}
                  </span>
                  {copied ? (
                    <SFSymbol name="checkmark" className="w-3.5 h-3.5 text-ink-muted shrink-0" strokeWidth={2.5} />
                  ) : (
                    <SFSymbol name="doc.on.doc" className="w-3.5 h-3.5 text-ink-muted group-hover:text-ink shrink-0 transition-colors" />
                  )}
                </button>
              )}

              {/* Participants Section */}
              <div className="space-y-1.5">
                <span className="text-3xs font-semibold text-ink-faint">
                  {language === 'ar' ? 'المستمعون' : 'Listeners'} ({participants.length})
                </span>
                <div className="space-y-1 max-h-36 overflow-y-auto">
                  {participants.map((p) => (
                    <div
                      key={p.id}
                      className={`flex items-center gap-2.5 px-2 py-1.5 rounded-control text-xs ${p.isHost ? 'bg-surface-hover' : ''}`}
                    >
                      <div className="shrink-0">
                        {/* F1: local initials fallback (unsplash onError swap removed). */}
                        <Art
                          src={p.avatar}
                          alt={p.name}
                          title={p.name}
                          className="w-6 h-6 rounded-full object-cover border border-tint-strong"
                          size={64}
                        />
                      </div>
                      <span className="font-medium truncate flex-1 text-ink">
                        {p.name}
                      </span>
                      {p.isHost && (
                        <span className="text-3xs text-ink-muted font-normal">
                          {language === 'ar' ? 'المستضيف' : 'Host'}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Shared Queue Section */}
              <div className="flex-1 min-h-0 overflow-hidden flex flex-col pt-2 border-t border-line">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-3xs font-semibold text-ink-faint">
                    {language === 'ar' ? 'قائمة التشغيل المشتركة' : 'Shared Queue'} ({queue.length})
                  </span>
                </div>
                <div ref={jamQueueScrollRef} className="flex-1 overflow-y-auto space-y-1">
                  {queue.length > 0 ? (
                    <JamQueueList queue={queue} queueIndex={queueIndex} scrollRef={jamQueueScrollRef} onPlay={onJamRowPlay} />
                  ) : (
                    <div className="text-xs text-center py-6 text-ink-faint">
                      {language === 'ar' ? 'قائمة التشغيل فارغة' : 'Queue is empty'}
                    </div>
                  )}
                </div>
              </div>

              {/* End/Leave Jam Footer */}
              <div className="pt-2 border-t shrink-0 border-line">
                <button
                  onClick={leaveJam}
                  className="btn w-full btn-sm rounded-control text-xs font-semibold cursor-pointer transition hover:bg-red-500/10 hover:text-red-400 gap-1.5"
                  style={{ background: 'var(--bg-hover)', color: 'var(--ink-muted)', border: 'none' }}
                >
                  <SFSymbol name="rectangle.portrait.and.arrow.right" className="w-3.5 h-3.5 me-1" />
                  {isHost
                    ? (language === 'ar' ? 'إنهاء الجلسة' : 'End Jam')
                    : (language === 'ar' ? 'مغادرة الجلسة' : 'Leave Jam')}
                </button>
              </div>
            </div>
          ) : (
            /* Inactive Jam Card Promo */
            <div className="flex-1 flex flex-col items-center justify-center text-center p-4 space-y-4 my-auto">
              <div
                className="w-16 h-16 rounded-full flex items-center justify-center jam-pulse-ring bg-[rgba(250,35,59,0.15)] text-primary"
              >
                <SFSymbol name="person.2.fill" className="w-8 h-8 fill-current" />
              </div>

              <div className="space-y-1">
                <h3 className="text-base font-semibold text-ink">
                  {language === 'ar' ? 'جلسات الاستماع الجماعية' : 'Jam'}
                </h3>
                <p className="text-xs leading-relaxed max-w-xs text-ink-faint">
                  {language === 'ar' ? 'استمع مع أصدقائك.' : 'Listen with friends.'}
                </p>
              </div>

              <Button
                variant="primary"
                size="default"
                onClick={openJamModal}
                className="w-full font-semibold !bg-primary hover:!bg-primary-hover !text-white !border-0 shadow-md"
              >
                {language === 'ar' ? 'بدء أو انضمام لجلسة' : 'Start or Join a Jam'}
              </Button>
            </div>
          )}
        </div>
      )}
    </aside>
  </div>
  );
};
