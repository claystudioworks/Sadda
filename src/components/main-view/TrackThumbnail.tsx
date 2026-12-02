import React from 'react';

import { Track } from '../../types';

import type { SharedPlaylistResult } from '../../services/saddaCloud';

import { Art } from '../common/Art';


export const TrackThumbnail: React.FC<{
  coverUrl?: string;
  artist: string;
  title: string;
  album?: string;
  className?: string;
  fallbackLetter?: string;
}> = ({ coverUrl, artist, title, album, className = 'w-10 h-10 rounded-control', fallbackLetter }) => {
  return (
    <div
      className={`${className} overflow-hidden shrink-0 relative bg-surface shadow-sm pointer-events-none select-none`}
    >
      <Art
        src={coverUrl}
        artist={artist}
        title={title}
        album={album}
        fallbackLetter={fallbackLetter}
        className="w-full h-full object-cover"
      />
    </div>
  );
};
