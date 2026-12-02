import React from 'react';
import { cn } from '../../lib/utils';

/**
 * Single skeleton pattern for the whole app.
 *
 * Blocks use the `.skeleton` class (input.css): one shared shimmer sweep
 * across the viewport, and a short delayed fade-in so fast loads never flash
 * a skeleton. Page skeletons below mirror the real layouts (same sizes and
 * offsets), so content lands exactly where the placeholder was.
 */
type SkeletonVariant = 'line' | 'card' | 'row' | 'circle' | 'hero' | 'pill';

const variantClass: Record<SkeletonVariant, string> = {
  line: 'h-3.5 rounded-control',
  card: 'aspect-square rounded-2xl',
  row: 'h-16 rounded-2xl',
  circle: 'aspect-square rounded-full',
  hero: 'h-48 rounded-2xl',
  pill: 'h-8 rounded-tile',
};

export const Skeleton: React.FC<{
  variant?: SkeletonVariant;
  className?: string;
  style?: React.CSSProperties;
}> = ({ variant = 'line', className, style }) => (
  <div aria-hidden className={cn('skeleton', variantClass[variant], className)} style={style} />
);

/** Screen-reader announcement shared by the page skeletons. */
const LoadingLabel: React.FC<{ label?: string }> = ({ label = 'Loading' }) => (
  <span className="sr-only" role="status">{label}…</span>
);

/** Deterministic "random" widths so rows look like real titles, not bars. */
const TITLE_WIDTHS = ['46%', '62%', '38%', '55%', '70%', '42%', '58%', '50%', '66%', '35%', '60%', '48%'];
const ARTIST_WIDTHS = ['22%', '30%', '18%', '26%', '24%', '20%', '28%', '16%', '32%', '22%', '19%', '27%'];

/** Grid of card skeletons (track/album/artist loading states). */
export const SkeletonGrid: React.FC<{ count?: number; className?: string; aspect?: string; rounded?: string }> = ({
  count = 12,
  className,
  aspect = 'aspect-square',
  rounded = 'rounded-2xl',
}) => (
  <div className={cn('media-grid', className)}>
    {Array.from({ length: count }).map((_, i) => (
      <div key={i} className="flex flex-col">
        <div aria-hidden className={cn('skeleton mb-2.5', aspect, rounded)} />
        <Skeleton variant="line" className="mb-1.5" style={{ width: `${60 + ((i * 11) % 30)}%` }} />
        <Skeleton variant="line" className="h-2.5" style={{ width: `${30 + ((i * 7) % 20)}%` }} />
      </div>
    ))}
  </div>
);

/** Horizontal shelf (home / artist sections): heading + one row of cards. */
export const SkeletonShelf: React.FC<{ count?: number; cardClassName?: string; className?: string }> = ({
  count = 6,
  cardClassName = 'w-40',
  className,
}) => (
  <div className={cn('space-y-3', className)}>
    <Skeleton variant="line" className="h-6 w-44" />
    <div className="flex gap-4 overflow-hidden">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className={cn('shrink-0', cardClassName)}>
          <Skeleton variant="card" className="w-full rounded-control" />
          <Skeleton variant="line" className="mt-2" style={{ width: TITLE_WIDTHS[i % TITLE_WIDTHS.length] }} />
          <Skeleton variant="line" className="mt-1.5 h-3" style={{ width: '45%' }} />
        </div>
      ))}
    </div>
  </div>
);

/** Track list rows: number · title (+artist) · time, like the real table. */
export const SkeletonTrackRows: React.FC<{ count?: number; withArtwork?: boolean; withArtistColumn?: boolean }> = ({
  count = 8,
  withArtwork = false,
  withArtistColumn = true,
}) => (
  <div>
    <div className="flex items-center gap-4 px-4 pb-3 mb-1 border-b border-line">
      <Skeleton variant="line" className="h-2.5 w-10" />
      {withArtistColumn && <Skeleton variant="line" className="h-2.5 w-12 ms-auto me-[18%]" />}
      <Skeleton variant="line" className={cn('h-2.5 w-9', !withArtistColumn && 'ms-auto')} />
    </div>
    {Array.from({ length: count }).map((_, i) => (
      <div key={i} className="flex items-center gap-4 h-[60px] px-4">
        {withArtwork ? (
          <Skeleton className="w-10 h-10 rounded-lg shrink-0" />
        ) : (
          <Skeleton variant="line" className="w-3 h-3 shrink-0" />
        )}
        <div className="flex-1 min-w-0 space-y-1.5">
          <Skeleton variant="line" style={{ width: TITLE_WIDTHS[i % TITLE_WIDTHS.length] }} />
          {withArtwork && <Skeleton variant="line" className="h-2.5" style={{ width: ARTIST_WIDTHS[i % ARTIST_WIDTHS.length] }} />}
        </div>
        {withArtistColumn && (
          <div className="hidden md:block w-[30%]">
            <Skeleton variant="line" className="h-3" style={{ width: `${40 + ((i * 13) % 35)}%` }} />
          </div>
        )}
        <Skeleton variant="line" className="h-3 w-9 shrink-0" />
      </div>
    ))}
  </div>
);

/**
 * Album / playlist / single: mirrors AlbumPage's header (270px cover, title,
 * artist, meta, description, Play + Shuffle pills) and track table.
 */
export const AlbumPageSkeleton: React.FC<{ title?: string; subtitle?: string; label?: string }> = ({
  title,
  subtitle,
  label,
}) => (
  <div className="relative min-h-full pb-16 select-none" aria-busy="true">
    <LoadingLabel label={label} />
    <div className="relative flex flex-col sm:flex-row gap-8 sm:gap-9 pt-3 pb-6">
      <Skeleton className="w-[270px] h-[270px] max-w-full rounded-tile shrink-0 self-start" />
      <div className="min-w-0 flex-1 pt-9 text-center sm:text-start">
        {/* Known title/artist render as real text immediately: the page
            fills in around them instead of everything popping in at once. */}
        {title ? (
          <h1 className="text-2xl-plus font-display-regular leading-tight tracking-tight truncate text-ink">{title}</h1>
        ) : (
          <Skeleton variant="line" className="h-7 w-[min(60%,320px)] mx-auto sm:mx-0" />
        )}
        {subtitle ? (
          <p className="mt-3 text-2xl font-display-regular text-primary truncate">{subtitle}</p>
        ) : (
          <Skeleton variant="line" className="mt-4 h-5 w-36 mx-auto sm:mx-0" />
        )}
        <Skeleton variant="line" className="mt-3 h-3 w-44 mx-auto sm:mx-0" />
        <div className="mt-7 max-w-xl space-y-2">
          <Skeleton variant="line" className="h-3 w-full" />
          <Skeleton variant="line" className="h-3 w-[92%]" />
          <Skeleton variant="line" className="h-3 w-[64%]" />
        </div>
        <div className="mt-8 flex items-center gap-3 justify-center sm:justify-start">
          <Skeleton variant="pill" className="w-[87px]" />
          <Skeleton variant="pill" className="w-[112px]" />
        </div>
      </div>
    </div>
    <SkeletonTrackRows count={8} />
  </div>
);

/** Artist: banner hero, name + actions, top songs, then a release shelf. */
export const ArtistPageSkeleton: React.FC<{ name?: string; label?: string }> = ({ name, label }) => (
  <div className="space-y-8 pb-16" aria-busy="true">
    <LoadingLabel label={label} />
    <div className="relative h-80 w-full rounded-2xl overflow-hidden">
      <Skeleton className="absolute inset-0 rounded-2xl" />
      <div className="absolute bottom-6 start-6 end-6 space-y-4">
        {name ? (
          <h1 className="text-4xl sm:text-5xl font-semibold text-ink truncate">{name}</h1>
        ) : (
          <Skeleton variant="line" className="h-10 w-72 max-w-full" />
        )}
        <div className="flex gap-3">
          <Skeleton variant="pill" className="w-24 h-9 rounded-full" />
          <Skeleton variant="pill" className="w-24 h-9 rounded-full" />
        </div>
      </div>
    </div>
    <div className="space-y-3">
      <Skeleton variant="line" className="h-6 w-36" />
      <SkeletonTrackRows count={5} withArtwork withArtistColumn={false} />
    </div>
    <SkeletonShelf count={6} />
  </div>
);

/** Generic browse page: optional hero + a card grid. */
export const BrowsePageSkeleton: React.FC<{ hero?: boolean; count?: number; label?: string; aspect?: string }> = ({
  hero = true,
  count = 12,
  label,
  aspect,
}) => (
  <div className="space-y-8 pb-16" aria-busy="true">
    <LoadingLabel label={label} />
    {hero && <Skeleton className="w-full h-64 rounded-2xl" />}
    <div className="space-y-4">
      <Skeleton variant="line" className="h-6 w-40" />
      <SkeletonGrid count={count} aspect={aspect} />
    </div>
  </div>
);
