import type { MouseEventHandler } from 'react';
import { SFSymbol } from '../icons/SFSymbol';

interface PagePlayButtonProps {
  isPlaying: boolean;
  language: 'ar' | 'en';
  onClick: MouseEventHandler<HTMLButtonElement>;
}

/** Compact labelled Play/Pause action used on detail and song pages. */
export function PagePlayButton({ isPlaying, language, onClick }: PagePlayButtonProps) {
  const label = isPlaying
    ? (language === 'ar' ? 'إيقاف' : 'Pause')
    : (language === 'ar' ? 'تشغيل' : 'Play');

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="inline-flex items-center justify-center gap-1.5 h-8 w-[87px] rounded-tile bg-primary text-white text-xs-plus font-semibold hover:opacity-90 active:scale-98 transition cursor-pointer border-0"
    >
      <SFSymbol name={isPlaying ? 'pause.fill' : 'play.fill'} className="w-3.5 h-3.5 fill-current" />
      <span>{label}</span>
    </button>
  );
}
