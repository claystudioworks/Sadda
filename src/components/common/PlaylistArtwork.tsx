import { Art } from './Art';
import { SFSymbol } from '../icons/SFSymbol';

type ArtworkSize = 'compact' | 'card' | 'hero';

const sizeClasses: Record<ArtworkSize, { icon: string; letter: string; shadow: string }> = {
  compact: { icon: 'w-6 h-6', letter: 'text-lg', shadow: '' },
  card: { icon: 'w-12 h-12', letter: 'text-5xl', shadow: 'shadow-md' },
  hero: { icon: 'w-20 h-20', letter: 'text-7xl', shadow: 'shadow-lg' },
};

interface PlaylistArtworkProps {
  id: string;
  title: string;
  coverUrl?: string;
  fallbackColor?: string;
  size: ArtworkSize;
  /** The detail hero shows a saved cover before built-in playlist artwork. */
  preferCover?: boolean;
}

/** Playlist art and its built-in or initial fallback, shared by all playlist views. */
export function PlaylistArtwork({
  id,
  title,
  coverUrl,
  fallbackColor,
  size,
  preferCover = false,
}: PlaylistArtworkProps) {
  const styles = sizeClasses[size];
  const isLiked = id === 'liked_songs';
  const isDownloaded = id === 'downloaded_tracks';

  if (coverUrl && (preferCover || (!isLiked && !isDownloaded))) {
    return <Art src={coverUrl} alt={title} className="w-full h-full object-cover" />;
  }

  if (isLiked || isDownloaded) {
    return (
      <div
        className={`w-full h-full bg-gradient-to-br flex items-center justify-center ${styles.shadow} ${
          isLiked ? 'from-primary to-playlist-liked-end' : 'from-playlist-download-start to-playlist-download-end'
        }`}
      >
        <SFSymbol
          name={isLiked ? 'heart.fill' : 'arrow.down.circle.fill'}
          className={`${styles.icon} text-white`}
        />
      </div>
    );
  }

  return (
    <div
      className={`w-full h-full flex items-center justify-center font-semibold select-none ${styles.letter}`}
      style={{ background: fallbackColor, color: 'var(--color-artwork-ink)' }}
    >
      {title.slice(0, 1).toUpperCase()}
    </div>
  );
}
