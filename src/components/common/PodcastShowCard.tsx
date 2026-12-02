import { motion } from 'framer-motion';
import { Art } from './Art';
import { SFSymbol } from '../icons/SFSymbol';

interface PodcastShowCardProps {
  title: string;
  subtitle: string;
  coverUrl?: string;
  onClick: () => void;
}

/** Podcast show tile used in search, featured, and category shelves. */
export function PodcastShowCard({ title, subtitle, coverUrl, onClick }: PodcastShowCardProps) {
  return (
    <motion.div
      role="button"
      tabIndex={0}
      aria-label={`${title}. ${subtitle}`}
      whileHover={{ scale: 1.03 }}
      whileTap={{ scale: 0.98 }}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      }}
      className="group flex flex-col ak-frame ak-frame-2xl/3 bg-tint hover:bg-tint-strong transition-colors cursor-pointer ak-frame-border border-tint text-start min-w-0"
    >
      <div className="relative aspect-square rounded-xl overflow-hidden mb-3 shadow-lg w-full">
        <Art src={coverUrl} alt="" className="w-full h-full object-cover transition-transform duration-300" />
        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center" aria-hidden="true">
          <div className="w-11 h-11 rounded-full bg-primary text-white flex items-center justify-center shadow-xl">
            <SFSymbol name="play.fill" className="w-5 h-5 ms-0.5" />
          </div>
        </div>
      </div>
      <h3 className="text-sm font-semibold text-ink truncate w-full">{title}</h3>
      <p className="text-xs text-ink-muted truncate mt-1 w-full">{subtitle}</p>
    </motion.div>
  );
}
