/**
 * Sonora lyric text — shared text + animation layer ported from
 * `sonora/crates/views/src/chrome/aside.rs`.
 *
 * Scope is deliberately the *text and its animation only* (sweep, shades,
 * lane transitions, resolve-in, instrumental breaks) — panel chrome,
 * scrolling and menus stay Sadda's own.
 *
 * Rendering model per line:
 * - base text in the shade color, with a per-word lit overlay clipped to the
 *   word's sweep share (`karaoke_lane`/`lit` in Sonora) and a soft landing
 *   edge, so wrapping lines sweep correctly with zero measurement.
 * - secondary lanes at lane size with their own active/passed shading and
 *   karaoke, fading/unfolding with the line (`lane-in`/`lane-out`).
 * - romanized as a muted sub-lane (Sonora `romanized_lyrics_lane`), never a
 *   replacement of the original.
 */
import React, { useEffect, useRef, useState } from 'react';
import { SFSymbol } from '../icons/SFSymbol';
import { getLivePosition, subscribePosition, usePositionSnapshot } from '../../context/playback/positionClock';
import './sonoraLyrics.css';
import {
  AHEAD,
  INSTRUMENTAL_BREAK,
  LANDING,
  MOTION_BASE_MS,
  PAST,
  KARAOKE_TICK_MS,
  instrumentalGapBefore,
  lineHasPassed,
  mixColor,
  primaryKaraokeFade,
  primaryKaraokeVisible,
  withAlpha,
  wordShare,
  type LyricWordLike,
  type SungLineLike,
} from './sonoraText';

export interface SonoraLaneModel {
  text: string;
  romanized?: string;
  words?: LyricWordLike[];
  start?: number;
  end?: number;
}

export interface SonoraLineModel extends SungLineLike {
  text: string;
  romanized?: string;
  lanes: SonoraLaneModel[];
  voice: 'lead' | 'counter';
}

export interface SonoraTextPalette {
  /** Unsung base for worded lines / plain line color. */
  base: string;
  /** Active line color (non-worded lines light up in this). */
  active: string;
  /** Karaoke sweep tint. */
  karaoke: string;
  /** Passed line tint (paused). */
  past: string;
  /** Upcoming line tint (paused). */
  ahead: string;
  /** Secondary lane base / active. */
  lane: string;
  laneActive: string;
  /** Romanized sub-lane. */
  romanized: string;
  /** Instrumental notes: idle + filled. */
  note: string;
  noteActive: string;
}

/** Tracks the departing line + arrival/departure takes (aside.rs verse flip). */
export function useSonoraVerse(activeIdx: number | null) {
  const [departing, setDeparting] = useState<number | null>(null);
  const [arrival, setArrival] = useState(0);
  const [departure, setDeparture] = useState(0);
  const prev = useRef<number | null>(activeIdx);
  useEffect(() => {
    if (prev.current === activeIdx) return;
    const was = prev.current;
    prev.current = activeIdx;
    if (was !== null && was !== undefined) {
      setDeparting(was);
      setDeparture((d) => d + 1);
    }
    if (activeIdx !== null && activeIdx !== undefined) {
      setArrival((a) => a + 1);
    }
    const t = window.setTimeout(() => {
      setDeparting((d) => (d === activeIdx ? d : null));
    }, MOTION_BASE_MS);
    return () => window.clearTimeout(t);
  }, [activeIdx]);
  const departingIdx = departing === activeIdx ? null : departing;
  return { departingIdx, arrival, departure };
}

/** Interpolated karaoke clock (~Sonora's 45Hz sweep frame). */
export function useSonoraNow(enabled: boolean): number {
  const [tick, setTick] = useState(0);
  // Re-render on clock transitions (seek, pause, buffer) even when idle.
  usePositionSnapshot();
  useEffect(() => {
    if (!enabled) return;
    // Hidden-tab guard: ticks only force re-renders; `now` derives from
    // the timestamped position clock so resume is exact.
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setTick((t) => t + 1);
    }, KARAOKE_TICK_MS);
    return () => window.clearInterval(id);
  }, [enabled]);
  void tick;
  return getLivePosition();
}

interface LineContentProps {
  line: SonoraLineModel;
  now: number;
  active: boolean;
  singing: boolean;
  karaokeOn: boolean;
  animated: boolean;
  palette: SonoraTextPalette;
  showRomanized: boolean;
  /** Lane transition: arrival take (enter), departure take (exit), or 0. */
  laneTake: number;
  laneDir: 'in' | 'out' | null;
}

/** Primary + romanized + secondary lanes for one lyric line. */
export const SonoraLineContent: React.FC<LineContentProps> = ({
  line,
  now,
  active,
  singing,
  karaokeOn,
  animated,
  palette,
  showRomanized,
  laneTake,
  laneDir,
}) => {
  const words = line.words ?? [];
  const worded = words.length > 0;
  const ended = lineHasPassed(line, now);
  const karaoke = karaokeOn && worded && primaryKaraokeVisible(line, active, now);
  const fade = primaryKaraokeFade(line, active, now);
  const overlayOpacity = animated ? 1 - fade : fade >= 1 ? 0 : 1;

  const showRoman = showRomanized && line.romanized && line.romanized !== line.text;

  return (
    <>
      {karaoke ? (
        <span>
          {words.map((w, i) => {
            const share = wordShare(line.start, words, i, now);
            if (!animated) {
              const lit = now >= w.start;
              return (
                <span key={i} style={{ color: lit ? palette.karaoke : undefined }}>
                  {w.text}
                </span>
              );
            }
            if (share <= 0) return <span key={i}>{w.text}</span>;
            const landing = share < 1 ? Math.min((1 - share) / LANDING, 1) : 0;
            return (
              <span key={i} className="sn-word">
                {w.text}
                <span
                  className="sn-word-lit"
                  style={{
                    width: `${share * 100}%`,
                    opacity: overlayOpacity,
                    maskImage:
                      landing > 0
                        ? `linear-gradient(to right, #000 calc(100% - ${(0.6 * landing).toFixed(3)}em), transparent)`
                        : undefined,
                    WebkitMaskImage:
                      landing > 0
                        ? `linear-gradient(to right, #000 calc(100% - ${(0.6 * landing).toFixed(3)}em), transparent)`
                        : undefined,
                  }}
                >
                  <span className="sn-word-lit-inner" style={{ color: palette.karaoke }}>
                    {w.text}
                  </span>
                </span>
              </span>
            );
          })}
        </span>
      ) : (
        <span>{line.text}</span>
      )}
      {showRoman && (
        <span
          style={{
            display: 'block',
            fontSize: '0.8em',
            color: palette.romanized,
            fontWeight: 400,
          }}
        >
          {line.romanized}
        </span>
      )}
      {line.lanes.length > 0 && (
        <span
          key={laneTake}
          className={
            animated && laneDir
              ? `sn-lanes ${laneDir === 'in' ? 'sn-lanes-enter' : 'sn-lanes-exit'}`
              : 'sn-lanes'
          }
          style={{ fontSize: '0.8em' }}
        >
          <span className="sn-lanes-inner" style={{ display: 'flex', flexDirection: 'column' }}>
            {line.lanes.map((lane, li) => (
              <SonoraLane
                key={li}
                lane={lane}
                lineStart={line.start}
                lineActive={active}
                linePassed={ended}
                now={now}
                singing={singing}
                karaokeOn={karaokeOn}
                animated={animated}
                palette={palette}
                showRomanized={showRomanized}
              />
            ))}
          </span>
        </span>
      )}
    </>
  );
};

interface LaneProps {
  lane: SonoraLaneModel;
  lineStart: number;
  lineActive: boolean;
  linePassed: boolean;
  now: number;
  singing: boolean;
  karaokeOn: boolean;
  animated: boolean;
  palette: SonoraTextPalette;
  showRomanized: boolean;
}

const SonoraLane: React.FC<LaneProps> = ({
  lane,
  lineStart,
  lineActive,
  linePassed,
  now,
  singing,
  karaokeOn,
  animated,
  palette,
  showRomanized,
}) => {
  const laneWords = lane.words ?? [];
  const laneWorded = laneWords.length > 0;
  const laneEnd = lane.end ?? laneWords[laneWords.length - 1]?.end;
  const started = lane.start === undefined || now >= lane.start;
  const laneActive = started && (laneEnd === undefined || now < laneEnd);
  const passed = linePassed || (laneEnd !== undefined && now >= laneEnd);
  const karaoke = karaokeOn && lineActive && started && laneWorded;
  const color = karaoke && laneWorded
    ? palette.lane
    : laneActive
      ? palette.laneActive
      : passed
        ? withAlpha(palette.lane, 0.85)
        : palette.lane;
  const showRoman = showRomanized && lane.romanized && lane.romanized !== lane.text;
  return (
    <span
      style={{ color, fontStyle: 'italic', opacity: passed && !laneActive ? 0.75 : 1 }}
      title="Background vocals"
    >
      {karaoke ? (
        <span>
          {laneWords.map((w, i) => {
            const share = wordShare(lane.start ?? 0, laneWords, i, now);
            if (!animated) {
              return (
                <span key={i} style={now >= w.start ? { color: palette.karaoke } : undefined}>
                  {w.text}
                </span>
              );
            }
            if (share <= 0) return <span key={i}>{w.text}</span>;
            const landing = share < 1 ? Math.min((1 - share) / LANDING, 1) : 0;
            return (
              <span key={i} className="sn-word">
                {w.text}
                <span
                  className="sn-word-lit"
                  style={{
                    width: `${share * 100}%`,
                    maskImage:
                      landing > 0
                        ? `linear-gradient(to right, #000 calc(100% - ${(0.6 * landing).toFixed(3)}em), transparent)`
                        : undefined,
                    WebkitMaskImage:
                      landing > 0
                        ? `linear-gradient(to right, #000 calc(100% - ${(0.6 * landing).toFixed(3)}em), transparent)`
                        : undefined,
                  }}
                >
                  <span className="sn-word-lit-inner" style={{ color: palette.karaoke }}>
                    {w.text}
                  </span>
                </span>
              </span>
            );
          })}
        </span>
      ) : (
        <span>{lane.text.startsWith('(') ? lane.text : `(${lane.text})`}</span>
      )}
      {showRoman && (
        <span style={{ display: 'block', fontSize: '0.9em', color: palette.romanized }}>
          {lane.romanized}
        </span>
      )}
    </span>
  );
};

interface BreakProps {
  progress: number;
  past: boolean;
  palette: SonoraTextPalette;
  noteClass?: string;
  noteCount?: 1 | 3;
  onSeek?: () => void;
  title?: string;
}

/** Sonora `instrumental_row`: three notes filling with the break progress. */
export const SonoraBreakNotes: React.FC<BreakProps> = ({
  progress,
  past,
  palette,
  noteClass,
  noteCount = 3,
  onSeek,
  title,
}) => {
  return (
    <button
      type="button"
      onClick={onSeek}
      title={title}
      className={noteClass}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '0.5em',
        padding: '0.45em 0',
        cursor: onSeek ? 'pointer' : 'default',
        background: 'transparent',
        border: 'none',
      }}
    >
      {Array.from({ length: noteCount }, (_, i) => {
        const p = Math.min(1, Math.max(0, progress * noteCount - i));
        const color = past
          ? withAlpha(palette.note, PAST)
          : mixColor(withAlpha(palette.note, AHEAD), palette.noteActive, p);
        return (
          <SFSymbol
            key={i}
            name="music.note"
            className="fill-current"
            style={{ width: '1em', height: '1em', color }}
          />
        );
      })}
    </button>
  );
};

/** One-shot resolve-in wrapper (aside.rs `verse-sheet` animation). */
export const SonoraResolve: React.FC<{
  take: number | string;
  animated: boolean;
  className?: string;
  children: React.ReactNode;
}> = ({ take, animated, className, children }) => {
  return (
    <div key={take} className={`${animated ? 'sn-resolve' : ''} ${className ?? ''}`}>
      {children}
    </div>
  );
};

/**
 * Active-line flip detection at 4Hz (250ms) against the timestamped
 * position clock. The parent re-renders only when the index actually
 * changes — never on the tick itself, nor on clock transitions that leave
 * the index alone — while line flips land within ~250ms of the boundary.
 * Seeks while paused flip immediately via the clock subscription.
 */
export function useSonoraFlip(starts: number[], playing: boolean): number | null {
  const startsRef = useRef(starts);
  startsRef.current = starts;
  const [idx, setIdx] = useState<number | null>(() => computeFlipIdx(starts, getLivePosition()));
  useEffect(() => {
    const tick = (): void => {
      // Hidden-tab guard: same clock derivation, zero wasted renders.
      if (document.hidden) return;
      const next = computeFlipIdx(startsRef.current, getLivePosition());
      setIdx((prev) => (prev === next ? prev : next));
    };
    tick();
    const unsubscribe = subscribePosition(tick);
    if (!playing) return unsubscribe;
    const id = window.setInterval(tick, 250);
    return () => {
      unsubscribe();
      window.clearInterval(id);
    };
  }, [playing, starts]);
  return idx;
}

function computeFlipIdx(starts: number[], now: number): number | null {
  let best: number | null = null;
  for (let i = 0; i < starts.length; i++) {
    if (now >= starts[i]) best = i;
  }
  return best;
}

/**
 * Isolates the 20Hz karaoke tick to its subtree: only the wrapped content
 * re-renders on the sweep clock, never the parent.
 */
export function SonoraLiveNow({
  enabled,
  children,
}: {
  enabled: boolean;
  children: (now: number) => React.ReactNode;
}): React.JSX.Element {
  const now = useSonoraNow(enabled);
  return <>{children(now)}</>;
}
