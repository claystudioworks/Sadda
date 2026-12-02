import React, { useCallback, useMemo, useRef, useState } from 'react';
import { usePlayerStatic } from '../context/PlayerContext';
import { SFSymbol } from './icons/SFSymbol';
import { Switch, Button } from '@pikoloo/darwin-ui';
import { Select, type SelectOption } from './ui/Select';
import {
  BAND_LABELS,
  BAND_FREQS_HZ,
  NUM_BANDS,
  MIN_GAIN_DB,
  MAX_GAIN_DB,
  PRESET_NAMES,
} from '../lib/equalizerUtils';

// ─── Band Description Subtitles ───────────────────────────────────────────────

const BAND_SUBTITLES_EN = ['Sub-Bass', 'Bass', 'Low Mid', 'Mid', 'High Mid', 'Presence', 'Treble', 'Brilliance', 'Air', 'Air'];
const BAND_SUBTITLES_AR = ['جهير عميق', 'جهير', 'وسط منخفض', 'وسط', 'وسط عالي', 'حضور', 'تردد حاد', 'لمعان', 'أعلى', 'أعلى']; 

// ─── SVG Frequency Response Curve ─────────────────────────────────────────────

const SVG_W = 560;
const SVG_H = 88;
const SVG_PAD_X = 28;
const SVG_PAD_Y = 12;

function dbToY(db: number): number {
  const range = MAX_GAIN_DB - MIN_GAIN_DB;
  const t = 1 - (db - MIN_GAIN_DB) / range;
  return SVG_PAD_Y + t * (SVG_H - SVG_PAD_Y * 2);
}

function yToDb(y: number): number {
  const range = MAX_GAIN_DB - MIN_GAIN_DB;
  const t = (y - SVG_PAD_Y) / (SVG_H - SVG_PAD_Y * 2);
  const clampedT = Math.max(0, Math.min(1, t));
  const rawDb = MAX_GAIN_DB - clampedT * range;
  return Math.round(rawDb * 2) / 2;
}

function bandToX(i: number): number {
  return SVG_PAD_X + (i / (NUM_BANDS - 1)) * (SVG_W - SVG_PAD_X * 2);
}

interface FreqCurveProps {
  gains: number[];
  enabled: boolean;
  onBandGainChange?: (bandIndex: number, gainDb: number) => void;
}

const FreqCurve: React.FC<FreqCurveProps> = ({ gains, enabled, onBandGainChange }) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [draggingBand, setDraggingBand] = useState<number | null>(null);

  // Build smooth bezier curve path
  const pathD = useMemo(() => {
    const coords = gains.map((g, i) => ({ x: bandToX(i), y: dbToY(g) }));
    if (coords.length === 0) return '';

    let d = `M ${coords[0].x},${coords[0].y}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const curr = coords[i];
      const next = coords[i + 1];
      const cpX = (curr.x + next.x) / 2;
      d += ` C ${cpX},${curr.y} ${cpX},${next.y} ${next.x},${next.y}`;
    }
    return d;
  }, [gains]);

  const midY = dbToY(0);
  const areaD = useMemo(() => {
    if (!pathD) return '';
    return `${pathD} L ${SVG_W - SVG_PAD_X},${midY} L ${SVG_PAD_X},${midY} Z`;
  }, [pathD, midY]);

  const activeColor = 'var(--color-eq-accent)';
  const strokeColor = enabled ? activeColor : 'var(--ink-faint)';

  const handlePointerDown = (bandIdx: number, e: React.PointerEvent<SVGGElement>) => {
    if (!enabled || !onBandGainChange) return;
    e.preventDefault();
    e.stopPropagation();
    setDraggingBand(bandIdx);
    (e.currentTarget as SVGGElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (bandIdx: number, e: React.PointerEvent<SVGGElement>) => {
    if (draggingBand !== bandIdx || !svgRef.current || !onBandGainChange) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.height === 0) return;
    const clientY = e.clientY - rect.top;
    const svgY = (clientY / rect.height) * SVG_H;
    const newDb = yToDb(svgY);
    onBandGainChange(bandIdx, Math.max(MIN_GAIN_DB, Math.min(MAX_GAIN_DB, newDb)));
  };

  const handlePointerUp = (e: React.PointerEvent<SVGGElement>) => {
    setDraggingBand(null);
    try {
      (e.currentTarget as SVGGElement).releasePointerCapture(e.pointerId);
    } catch { }
  };

  return (
    <div className="relative w-full overflow-hidden select-none">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        className="w-full"
        style={{ height: SVG_H }}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="eqCurveGradient" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#0A84FF" stopOpacity={enabled ? 0.28 : 0.05} />
            <stop offset="100%" stopColor="#0A84FF" stopOpacity={0} />
          </linearGradient>
        </defs>

        {/* Reference grid lines */}
        <line
          x1={SVG_PAD_X}
          y1={dbToY(12)}
          x2={SVG_W - SVG_PAD_X}
          y2={dbToY(12)}
          stroke="var(--ink-faint)"
          strokeWidth="0.5"
          strokeDasharray="2 3"
          opacity="0.25"
        />
        <line
          x1={SVG_PAD_X}
          y1={midY}
          x2={SVG_W - SVG_PAD_X}
          y2={midY}
          stroke="var(--ink-faint)"
          strokeWidth="1"
          strokeDasharray="4 3"
          opacity="0.4"
        />
        <line
          x1={SVG_PAD_X}
          y1={dbToY(-12)}
          x2={SVG_W - SVG_PAD_X}
          y2={dbToY(-12)}
          stroke="var(--ink-faint)"
          strokeWidth="0.5"
          strokeDasharray="2 3"
          opacity="0.25"
        />

        {/* Filled region under curve */}
        <path d={areaD} fill="url(#eqCurveGradient)" />

        {/* Smooth curve stroke */}
        <path
          d={pathD}
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.25"
          strokeLinecap="round"
          style={{ transition: draggingBand !== null ? 'none' : 'all 0.15s cubic-bezier(0.16, 1, 0.3, 1)' }}
        />

        {/* Draggable Band Point Dots */}
        {gains.map((g, i) => {
          const isDraggingThis = draggingBand === i;
          return (
            <g
              key={i}
              onPointerDown={(e) => handlePointerDown(i, e)}
              onPointerMove={(e) => handlePointerMove(i, e)}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={enabled ? 'cursor-ns-resize group' : 'cursor-default'}
              style={{
                touchAction: 'none',
                transition: isDraggingThis ? 'none' : 'all 0.15s cubic-bezier(0.16, 1, 0.3, 1)',
              }}
            >
              {/* Invisible larger hit circle for easy touch/drag target */}
              <circle
                cx={bandToX(i)}
                cy={dbToY(g)}
                r="14"
                fill="transparent"
              />
              {/* Visible dot node */}
              <circle
                cx={bandToX(i)}
                cy={dbToY(g)}
                r={isDraggingThis ? '6.5' : '4.5'}
                fill={enabled ? '#FFFFFF' : 'var(--bg-surface)'}
                stroke={isDraggingThis ? '#FF0436' : strokeColor}
                strokeWidth={isDraggingThis ? '3' : '2'}
                className="transition duration-100"
                style={{
                  filter: isDraggingThis ? 'drop-shadow(0 2px 6px rgba(0,0,0,0.4))' : undefined,
                }}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
};

// ─── Vertical Band Slider Component ───────────────────────────────────────────

interface BandSliderProps {
  index: number;
  label: string;
  subtitle: string;
  gain: number;
  disabled: boolean;
  onChange: (band: number, db: number) => void;
}

const BandSlider: React.FC<BandSliderProps> = ({
  index,
  label,
  subtitle,
  gain,
  disabled,
  onChange,
}) => {
  const TRACK_H = 128;
  const pct = ((gain - MIN_GAIN_DB) / (MAX_GAIN_DB - MIN_GAIN_DB)) * 100;

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      onChange(index, parseFloat(e.target.value));
    },
    [index, onChange]
  );

  const handleDoubleClick = useCallback(() => {
    if (!disabled) {
      onChange(index, 0);
    }
  }, [disabled, index, onChange]);

  const isBoost = gain > 0;
  const isCut = gain < 0;

  return (
    <div
      className="flex flex-col items-center gap-1.5 select-none transition-opacity"
      style={{ width: 54, opacity: disabled ? 0.45 : 1 }}
      onDoubleClick={handleDoubleClick}
      title="Double-click to reset to 0 dB"
    >
      {/* dB Gain value readout */}
      <span
        className={`text-2xs font-mono font-medium tabular-nums transition-colors ${
          disabled
            ? 'text-ink-faint'
            : isBoost
              ? 'text-eq-accent'
              : isCut
                ? 'text-ink-muted'
                : 'text-ink-faint'
        }`}
      >
        {isBoost ? `+${gain.toFixed(1)}` : gain.toFixed(1)}
      </span>

      {/* Vertical Slider Track & Thumb */}
      <div className="relative flex justify-center py-1" style={{ height: TRACK_H, width: 36 }}>
        {/* Track groove */}
        <div
          className="absolute rounded-full w-[5px] h-full left-1/2 -translate-x-1/2 bg-surface-hover shadow-[inset_0_1px_2px_rgba(0,0,0,0.1)]"
        />

        {/* Center 0 dB marker tick */}
        <div
          className="absolute w-2.5 h-[1px] bg-black/20 dark:bg-white/20"
          style={{
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 1,
          }}
        />

        {/* Active fill bar from 0dB */}
        <div
          className={`absolute rounded-full transition w-[5px] left-1/2 -translate-x-1/2 ${disabled ? 'bg-ink-faint opacity-30' : 'bg-eq-accent'}`}
          style={{
            top: `${100 - Math.max(50, pct)}%`,
            height: `${Math.abs(pct - 50)}%`,
          }}
        />

        {/* Native range input (rotated 90deg vertical) */}
        <input
          type="range"
          min={MIN_GAIN_DB}
          max={MAX_GAIN_DB}
          step={0.5}
          value={gain}
          disabled={disabled}
          onChange={handleChange}
          aria-label={`Band ${label}`}
          className="absolute opacity-0 z-10"
          style={{
            width: TRACK_H,
            height: 36,
            top: '50%',
            left: '50%',
            transform: 'rotate(-90deg) translate(-50%, -50%)',
            transformOrigin: '0 0',
            cursor: disabled ? 'not-allowed' : 'ns-resize',
            touchAction: 'none',
          }}
        />

        {/* Apple macOS style Slider Thumb Handle */}
        <div
          className={`absolute rounded-full border-2 transition pointer-events-none w-[18px] h-[18px] left-1/2 -translate-x-1/2 ${
            disabled
              ? 'bg-surface border-ink-faint shadow-none'
              : 'bg-white border-eq-accent shadow-[0_1px_3px_rgba(0,0,0,0.25),0_0_0_1px_rgba(0,0,0,0.05)]'
          }`}
          style={{ top: `calc(${100 - pct}% - 9px)` }}
        />
      </div>

      {/* Frequency Label */}
      <span className="text-xs font-semibold text-ink mt-0.5">{label}</span>

      {/* Subtitle / Band Role */}
      <span className="text-3xs text-ink-faint leading-none text-center truncate max-w-full">
        {subtitle}
      </span>
    </div>
  );
};

// ─── Main Equalizer Panel Component ───────────────────────────────────────────

export const EqualizerPanel: React.FC = () => {
  const { eqState, setEqBand, setEqPreset, setEqEnabled, resetEq, language } = usePlayerStatic();

  const isAr = language === 'ar';

  // Build options list for Darwin UI Select
  const presetSelectOptions: SelectOption[] = useMemo(() => {
    const list: SelectOption[] = [];
    if (eqState.preset === 'Custom') {
      list.push({
        value: 'Custom',
        label: isAr ? 'مخصص (يدوي)' : 'Custom (Manual)',
      });
    }
    PRESET_NAMES.forEach((name) => {
      list.push({
        value: name,
        label: name,
      });
    });
    return list;
  }, [eqState.preset, isAr]);

  return (
    <div className="flex flex-col gap-6">
      {/* Card 1: Master Equalizer & Preset Control */}
      <div className="card-surface panel">
        <div className="panel-header">
          <h3 className="font-medium text-base">
            {isAr ? 'المعادل الصوتي' : 'Equalizer'}
          </h3>
          <Switch
            checked={eqState.enabled}
            onChange={(checked) => setEqEnabled(checked)}
            glass
          />
        </div>

        {/* Preset Selection Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
          <div className="space-y-0.5">
            <h4 className="font-medium text-sm text-ink">
              {isAr ? 'الإعداد المسبق للصوت' : 'Equalizer Preset'}
            </h4>
            <p className="text-xs text-ink-muted">
              {isAr
                ? 'اختر من بين ١٢ إعداد مسبق مهيأ لأنواع الموسيقى المختلفة'
                : 'Choose from 12 presets (Sonora set) or adjust sliders freely'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Select
              size="sm"
              disabled={!eqState.enabled}
              value={eqState.preset}
              options={presetSelectOptions}
              onChange={(e) => setEqPreset(e.target.value)}
              className="min-w-[170px]"
              glass
              leftIcon={<SFSymbol name="slider.vertical.3" className="w-3.5 h-3.5" />}
            />

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={!eqState.enabled}
              onClick={resetEq}
              leftIcon={
                <SFSymbol name="arrow.triangle.2.circlepath" className="w-3.5 h-3.5" />
              }
              title={isAr ? 'إعادة ضبط المنحنى' : 'Reset Curve'}
            >
              {isAr ? 'إعادة' : 'Reset'}
            </Button>
          </div>
        </div>
      </div>

      {/* Card 2: Frequency Curve & 6-Band Sliders */}
      <div className="card-surface panel">
        <div className="flex items-center justify-between">
          <h2 className="eyebrow font-semibold">
            {isAr ? 'النطاقات' : 'Bands'}
          </h2>
          <span className="text-xs text-ink-muted font-mono">
            {eqState.preset} {eqState.enabled ? '' : `(${isAr ? 'معطل' : 'Off'})`}
          </span>
        </div>

        {/* Visual Frequency Response Curve Canvas (Directly Draggable Dots) */}
        <div className="ak-frame ak-frame-xl/3 bg-surface-hover ak-frame-border border-tint">
          <FreqCurve gains={eqState.gains} enabled={eqState.enabled} onBandGainChange={setEqBand} />
        </div>

        {/* 10 Band Sliders (Sonora equalizer.rs octave bands) */}
        <div className="flex items-end justify-between sm:justify-around pt-2 px-1">
          {eqState.gains.map((gain, i) => (
            <BandSlider
              key={i}
              index={i}
              label={BAND_LABELS[i]}
              subtitle={isAr ? BAND_SUBTITLES_AR[i] : BAND_SUBTITLES_EN[i]}
              gain={gain}
              disabled={!eqState.enabled}
              onChange={setEqBand}
            />
          ))}
        </div>

        {/* Range Legend Scale */}
        <div className="flex justify-between items-center text-3xs text-ink-faint pt-2 border-t border-tint px-2">
          <span>{isAr ? '-١٢ ديسيبل (قطع)' : '-12 dB (Cut)'}</span>
          <span className="font-medium text-ink-muted">
            {isAr ? '٠ ديسيبل (مستوٍ)' : '0 dB (Flat)'}
          </span>
          <span>{isAr ? '+١٢ ديسيبل (تعزيز)' : '+12 dB (Boost)'}</span>
        </div>
      </div>
    </div>
  );
};
