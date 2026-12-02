import React from 'react';
import { SFSymbol } from './icons/SFSymbol';

export type PlayButtonSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
export type PlayButtonVariant = 'apple' | 'contrast' | 'ghost' | 'glass' | 'spotify';

export interface PlayButtonProps {
  isPlaying?: boolean | null;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  size?: PlayButtonSize;
  variant?: PlayButtonVariant;
  title?: string;
  className?: string;
  stopPropagation?: boolean;
  disabled?: boolean;
}

const SIZE_STYLES: Record<PlayButtonSize, { button: string; icon: string }> = {
  xs: {
    button: 'w-7 h-7',
    icon: 'w-3 h-3',
  },
  sm: {
    button: 'w-8 h-8',
    icon: 'w-3.5 h-3.5',
  },
  md: {
    button: 'w-10 h-10',
    icon: 'w-4 h-4',
  },
  lg: {
    button: 'w-12 h-12',
    icon: 'w-5 h-5',
  },
  xl: {
    button: 'w-14 h-14',
    icon: 'w-6 h-6',
  },
};

const VARIANT_STYLES: Record<PlayButtonVariant, string> = {
  apple:
    'bg-primary hover:bg-primary-hover text-white shadow-md active:scale-95',
  contrast:
    'bg-[var(--ink,#ffffff)] hover:opacity-90 text-[var(--bg-base,#121212)] shadow-md active:scale-95',
  ghost:
    'bg-transparent hover:bg-surface-hover text-ink active:scale-95',
  glass:
    'bg-white/20 hover:bg-white/30 text-white backdrop-blur-md shadow-md active:scale-95 border border-white/10',
  spotify:
    'bg-primary hover:bg-primary-hover text-white shadow-md active:scale-95',
};

export const PlayButton: React.FC<PlayButtonProps> = ({
  isPlaying = false,
  onClick,
  size = 'md',
  variant = 'apple',
  title,
  className = '',
  stopPropagation = true,
  disabled = false,
}) => {
  const sizeConfig = SIZE_STYLES[size] || SIZE_STYLES.md;
  const variantClass = VARIANT_STYLES[variant] || VARIANT_STYLES.apple;
  const defaultTitle = isPlaying ? 'Pause' : 'Play';

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (stopPropagation) {
      e.stopPropagation();
    }
    if (!disabled) {
      onClick(e);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled}
      title={title || defaultTitle}
      aria-label={title || defaultTitle}
      className={`rounded-full flex items-center justify-center transition duration-200 cursor-pointer select-none shrink-0 border-0 ${sizeConfig.button} ${variantClass} ${className} ${
        disabled ? 'opacity-50 cursor-not-allowed pointer-events-none' : ''
      }`}
    >
      {isPlaying ? (
        <SFSymbol
          name="pause.fill"
          className={`${sizeConfig.icon} fill-current`}
          aria-hidden="true"
        />
      ) : (
        <SFSymbol
          name="play.fill"
          className={`${sizeConfig.icon} fill-current`}
          aria-hidden="true"
        />
      )}
    </button>
  );
};
