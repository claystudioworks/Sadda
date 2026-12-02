import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { motion } from 'framer-motion';
import { popoverDown } from '../../lib/animation-config';
import { cn } from '../../lib/utils';

interface PopoverMenuProps {
  children: ReactNode;
  label: string;
  align?: 'left' | 'right';
  origin?: 'left' | 'right';
  width?: 'sm' | 'md';
  className?: string;
}

/** Anchored action menu shared by toolbar popovers. */
export function PopoverMenu({ children, label, align = 'right', origin = align, width = 'md', className }: PopoverMenuProps) {
  return (
    <motion.div
      role="menu"
      aria-label={label}
      initial={popoverDown.initial}
      animate={popoverDown.animate}
      exit={popoverDown.exit}
      transition={popoverDown.transition}
      style={{ transformOrigin: `top ${origin}` }}
      className={cn(
        'absolute top-full mt-2 ak-frame ak-frame-2xl/1.5 shadow-2xl backdrop-blur-2xl ak-frame-border border-line bg-surface-prompt/95 text-ink shadow-[0_20px_50px_rgba(0,0,0,0.25)] space-y-0.5 text-xs select-none',
        align === 'left' ? 'left-0' : 'right-0',
        width === 'sm' ? 'w-48' : 'w-56',
        className,
      )}
    >
      {children}
    </motion.div>
  );
}

interface PopoverMenuItemProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  destructive?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
}

export function PopoverMenuItem({
  children, selected, destructive, leading, trailing, className, ...props
}: PopoverMenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      className={cn(
        'w-full text-start rtl:text-end px-3 py-2 rounded-xl transition flex items-center gap-2.5 cursor-pointer text-xs',
        selected ? 'bg-surface-active text-ink font-semibold' : 'hover:bg-surface-hover text-ink-muted hover:text-ink',
        destructive && 'bg-danger/15 text-danger hover:bg-danger/20 hover:text-danger',
        className,
      )}
      {...props}
    >
      {leading}
      <span className="flex-1 min-w-0 truncate">{children}</span>
      {trailing}
    </button>
  );
}
