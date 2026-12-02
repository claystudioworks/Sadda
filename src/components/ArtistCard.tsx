import React from 'react';
import { motion } from 'framer-motion';
import { Art } from './common/Art';

import { usePlayerStatic } from '../context/PlayerContext';



interface ArtistCardProps {
  /** Platform artist id (YT Music `UC…`, sp_/dz_…), forwarded to the context menu. */
  id?: string;
  name: string;
  imageUrl?: string;
  subtitle?: string;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  language?: string;
}

export const ArtistCard: React.FC<ArtistCardProps> = ({
  id,
  name,
  imageUrl,
  subtitle,
  onClick,
  onContextMenu,
  language = 'en',
}) => {
  const { openContextMenu } = usePlayerStatic();
  const handleContextMenu = (e: React.MouseEvent) => {
    if (onContextMenu) {
      onContextMenu(e);
    } else {
      openContextMenu(e, 'artist', {
        id,
        name,
        imageUrl: imageUrl,
      });
    }
  };

  return (
    <motion.div
      onClick={onClick}
      onContextMenu={handleContextMenu}
      whileHover={{ scale: 1.03 }}
      whileTap={{ scale: 0.98 }}
      className="group flex flex-col items-center ak-frame ak-frame-2xl/4 bg-tint hover:bg-tint-strong transition-colors cursor-pointer ak-frame-border border-tint text-center select-none"
    >
      {/* Circle Artwork with Fallback */}
      <div className="relative w-full max-w-36 aspect-square rounded-full overflow-hidden mb-3 shadow-xl bg-surface shrink-0">
        <Art
          src={imageUrl}
          artist={name}
          alt={name}
          size={300}
          className="w-full h-full object-cover transition-transform duration-300"
        />
      </div>

      {/* Artist Name & Subtitle */}
      <h3
        className="text-sm font-semibold truncate w-full text-ink"
      >
        {name}
      </h3>
      <p
        className="text-xs truncate mt-0.5 font-normal w-full text-ink-muted"
      >
        {subtitle || (language === 'ar' ? 'فنان' : 'Artist')}
      </p>
    </motion.div>
  );
};
