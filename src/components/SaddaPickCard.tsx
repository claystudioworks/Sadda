import { Art } from './common/Art';
import React from 'react';
import { SaddaPick } from '../data/saddaPicks';
import { SFSymbol } from './icons/SFSymbol';

interface SaddaPickCardProps {
  pick: SaddaPick;
  /** True while the pick's playlist is being built for the first time */
  opening?: boolean;
  onOpen: (pick: SaddaPick) => void;
}

/**
 * Same 3D hover card used by the Daily Mixes section.
 */
export const SaddaPickCard: React.FC<SaddaPickCardProps> = ({ pick, opening = false, onOpen }) => (
  <div
    onClick={() => !opening && onOpen(pick)}
    className={`hover-3d group w-full ${opening ? 'opacity-60 pointer-events-none' : 'cursor-pointer'}`}
  >
    <figure className="w-full aspect-square rounded-2xl relative overflow-hidden shadow-lg border border-white/10 select-none">
      {/* Designed cover artwork */}
      <Art
        src={pick.coverUrl}
        alt={pick.artist}
        className="absolute inset-0 w-full h-full object-cover"
        loading="lazy"
      />
      {opening && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/40">
          <span className="w-8 h-8 rounded-full bg-white/90 text-black flex items-center justify-center shadow-md">
            <SFSymbol name="ellipsis" className="w-4 h-4 animate-pulse" />
          </span>
        </div>
      )}
    </figure>

    {/* 8 empty divs needed for the 3D effect */}
    <div></div>
    <div></div>
    <div></div>
    <div></div>
    <div></div>
    <div></div>
    <div></div>
    <div></div>
  </div>
);
