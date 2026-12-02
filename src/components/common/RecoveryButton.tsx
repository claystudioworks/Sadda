import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/utils';

interface RecoveryButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary';
}

/** Shared action shape for empty, missing, and failed view states. */
export function RecoveryButton({ variant = 'primary', className, ...props }: RecoveryButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'px-5 py-2 rounded-full text-sm font-semibold transition-colors cursor-pointer',
        variant === 'primary'
          ? 'bg-primary text-white hover:bg-primary-hover'
          : 'border border-line text-ink-muted',
        className,
      )}
      {...props}
    />
  );
}
