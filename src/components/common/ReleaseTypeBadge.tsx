import React from 'react';

/**
 * Release-type badge (Sonora parity: releases say whether they are an album,
 * EP, single or compilation instead of calling everything an album).
 * Renders nothing when the type is missing/unknown — never guess.
 */

const LABELS: Record<string, { en: string; ar: string }> = {
  album: { en: 'Album', ar: 'ألبوم' },
  ep: { en: 'EP', ar: 'EP' },
  single: { en: 'Single', ar: 'أغنية منفردة' },
  compilation: { en: 'Compilation', ar: 'تجميعية' },
};

function normalizeType(type?: string): string | null {
  const t = (type || '').trim().toLowerCase();
  if (!t) return null;
  if (t === 'ep' || t === 'e.p.' || t === 'mini album' || t === 'mini-album') return 'ep';
  if (t === 'single' || t === 'singles') return 'single';
  if (t === 'compilation' || t === 'anthology' || t === 'greatest hits' || t === 'best of') return 'compilation';
  if (t === 'album' || t === 'lp' || t === 'studio album') return 'album';
  return null;
}

export const ReleaseTypeBadge: React.FC<{
  type?: string;
  language?: string;
  className?: string;
}> = ({ type, language = 'en', className = '' }) => {
  const key = normalizeType(type);
  if (!key) return null;
  const label = language === 'ar' ? LABELS[key].ar : LABELS[key].en;
  return (
    <span
      className={`inline-flex items-center text-4xs font-semibold capitalize px-1.5 py-px rounded-control bg-black/5 dark:bg-white/10 text-ink-muted align-middle ${className}`}
    >
      {label}
    </span>
  );
};
