import React, { useEffect, useMemo, useState } from 'react';
import { RecommendedStation } from '../services/recommendationEngine';
import { Art } from './common/Art';
import {
  extractDominantColor,
  getCachedDominantColor,
  getFallbackColor,
  type ExtractedColor,
} from '../utils/colorExtractor';

interface StationCardProps {
  station: RecommendedStation;
  onClick: (station: RecommendedStation) => void;
  isPlaying?: boolean;
  className?: string;
}

/**
 * Field colour: the seed artist's dominant colour pulled down toward the
 * canvas, so every card reads as one family (dark, tinted) and the photos
 * stay the brightest thing on it.
 */
function fieldColor(c: ExtractedColor): { base: string; edge: string } {
  const mix = (v: number, t: number, k: number) => Math.round(v * k + t * (1 - k));
  return {
    base: `rgb(${mix(c.r, 18, 0.42)}, ${mix(c.g, 18, 0.42)}, ${mix(c.b, 20, 0.42)})`,
    edge: `rgb(${mix(c.r, 255, 0.55)}, ${mix(c.g, 255, 0.55)}, ${mix(c.b, 255, 0.55)})`,
  };
}

/**
 * Tile placement for 1–3 seed images. Index 0 is the seed artist and sits on
 * top in the centre; the neighbours fan out behind it (wider on hover).
 */
const TILE_LAYOUTS: Record<number, Array<{ pos: string; rest: string; hover: string; z: string; size: string }>> = {
  1: [
    { pos: 'left-1/2 top-1/2', rest: '-translate-x-1/2 -translate-y-1/2', hover: 'group-hover:-translate-y-[54%] group-hover:scale-[1.03]', z: 'z-20', size: 'w-[44%]' },
  ],
  2: [
    { pos: 'left-[52%] top-1/2', rest: '-translate-x-[38%] -translate-y-1/2 rotate-[3deg]', hover: 'group-hover:-translate-x-[30%] group-hover:-translate-y-[54%] group-hover:rotate-[5deg]', z: 'z-20', size: 'w-[40%]' },
    { pos: 'left-[48%] top-1/2', rest: '-translate-x-[72%] -translate-y-[46%] -rotate-[7deg]', hover: 'group-hover:-translate-x-[82%] group-hover:-rotate-[10deg]', z: 'z-10', size: 'w-[36%]' },
  ],
  3: [
    { pos: 'left-1/2 top-1/2', rest: '-translate-x-1/2 -translate-y-[54%]', hover: 'group-hover:-translate-y-[58%] group-hover:scale-[1.04]', z: 'z-20', size: 'w-[38%]' },
    { pos: 'left-1/2 top-1/2', rest: '-translate-x-[118%] -translate-y-[44%] -rotate-[8deg]', hover: 'group-hover:-translate-x-[128%] group-hover:-rotate-[11deg]', z: 'z-10', size: 'w-[33%]' },
    { pos: 'left-1/2 top-1/2', rest: 'translate-x-[18%] -translate-y-[42%] rotate-[7deg]', hover: 'group-hover:translate-x-[28%] group-hover:rotate-[10deg]', z: 'z-10', size: 'w-[32%]' },
  ],
};

export const StationCard: React.FC<StationCardProps> = ({ station, onClick, className = '' }) => {
  const seedName = station.artistSeed || station.title;
  // Distinct images only (artist photos first, then covers).
  const tiles = useMemo(
    () => Array.from(new Set((station.images || []).filter(Boolean))).slice(0, 3),
    [station.images]
  );
  const seedImage = tiles[0];

  const [color, setColor] = useState<ExtractedColor>(
    () => (seedImage && getCachedDominantColor(seedImage)) || getFallbackColor(seedName)
  );
  useEffect(() => {
    if (!seedImage) {
      setColor(getFallbackColor(seedName));
      return;
    }
    let alive = true;
    extractDominantColor(seedImage, seedName).then((c) => {
      if (alive) setColor(c);
    });
    return () => { alive = false; };
  }, [seedImage, seedName]);

  const { base, edge } = fieldColor(color);
  const layout = TILE_LAYOUTS[Math.max(1, tiles.length)] ?? TILE_LAYOUTS[1];
  const title = station.title;
  const subtitle = station.subtitle || `${station.tracks.length} tracks`;

  const open = () => onClick(station);

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${title}. ${subtitle}`}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      }}
      className={`group cursor-pointer select-none w-full ${className}`}
    >
      {/* Collage field */}
      <div
        className="relative w-full aspect-[1.6/1] rounded-2xl overflow-hidden border border-white/[0.06] transition-[box-shadow,transform] duration-300 ease-out group-hover:shadow-[0_12px_32px_-12px_rgba(0,0,0,0.6)] group-active:scale-[0.99] group-focus-visible:ring-2 group-focus-visible:ring-primary"
        style={{ backgroundColor: base, transition: 'background-color 400ms ease, box-shadow 300ms ease, transform 300ms ease' }}
      >
        {/* Soft light from the top edge, tinted by the field colour. */}
        <div
          aria-hidden
          className="absolute inset-0 pointer-events-none opacity-60"
          style={{ background: `radial-gradient(120% 80% at 50% -10%, ${edge.replace('rgb', 'rgba').replace(')', ', 0.22)')}, transparent 60%)` }}
        />

        {tiles.length > 0 ? (
          tiles.map((src, i) => {
            const t = layout[i];
            return (
              <div
                key={src}
                className={`absolute ${t.pos} ${t.size} ${t.z} aspect-square rounded-xl overflow-hidden shadow-[0_8px_24px_-6px_rgba(0,0,0,0.55)] ring-1 ring-black/20 transition-transform duration-500 ease-[cubic-bezier(0.2,0,0,1)] ${t.rest} ${t.hover}`}
              >
                <Art
                  src={src}
                  alt=""
                  artist={i === 0 ? seedName : undefined}
                  size={300}
                  loading="lazy"
                  className="w-full h-full object-cover"
                />
              </div>
            );
          })
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-5xl font-semibold font-special text-white/70">
            {seedName.slice(0, 1).toUpperCase()}
          </div>
        )}

      </div>

      {/* Caption */}
      <div className="mt-2.5 px-0.5 min-w-0">
        <h3 className="text-sm font-semibold text-ink truncate">{title}</h3>
        <p className="text-xs text-ink-muted truncate mt-0.5">{subtitle}</p>
      </div>
    </div>
  );
};
