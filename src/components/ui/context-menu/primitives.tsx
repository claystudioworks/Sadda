import * as React from 'react';

import { createPortal } from 'react-dom';

import { motion, AnimatePresence } from 'framer-motion';

import { cn } from '../../../lib/utils';

import { getDuration, popoverDown } from '../../../lib/animation-config';

import { SFSymbol } from '../../icons/SFSymbol';

import { Track, Playlist } from '../../../types';

import { usePlayerStatic } from '../../../context/PlayerContext';

import { createLogger } from '../../../utils/logger';

import { getTrackSource, getTrackExternalUrl, getSourceBadgeLabel, isTrackFromRealAlbum, isSoundCloudTrack, isSoundCloudUnresolvedCreator,  } from '../../../utils/trackSource';

import { useSelection } from '../../../context/SelectionContext';

interface ContextMenuContextValue {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  position: { x: number; y: number };
  setPosition: (pos: { x: number; y: number }) => void;
}

const defaultContextValue: ContextMenuContextValue = {
  open: false,
  onOpenChange: () => { },
  position: { x: 0, y: 0 },
  setPosition: () => { },
};

export const ContextMenuContext = React.createContext<ContextMenuContextValue>(defaultContextValue);

export function useContextMenuContext(): ContextMenuContextValue {
  return React.useContext(ContextMenuContext) || defaultContextValue;
}

// ============================================================================
// Context Menu Root
// ============================================================================

export interface ContextMenuRootProps {
  children: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function ContextMenuRoot({
  children,
  open: controlledOpen,
  onOpenChange,
}: ContextMenuRootProps) {
  const [internalOpen, setInternalOpen] = React.useState(false);
  const [position, setPosition] = React.useState({ x: 0, y: 0 });

  const open = controlledOpen !== undefined ? controlledOpen : internalOpen;
  const handleOpenChange = onOpenChange || setInternalOpen;

  // Handle click outside and escape
  React.useEffect(() => {
    if (!open) return;

    const handleClickOutside = (event: MouseEvent) => {
      const contentElement = document.querySelector('[data-context-menu-content]');
      if (contentElement && !contentElement.contains(event.target as Node)) {
        handleOpenChange(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        handleOpenChange(false);
      }
    };

    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      const contentElement = document.querySelector('[data-context-menu-content]');
      if (target && contentElement?.contains(target)) {
        return;
      }
      handleOpenChange(false);
    };

    const timeoutId = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    document.addEventListener('keydown', handleEscape);
    document.addEventListener('scroll', handleScroll, true);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
      document.removeEventListener('scroll', handleScroll, true);
    };
  }, [open, handleOpenChange]);

  return (
    <ContextMenuContext.Provider
      value={{
        open,
        onOpenChange: handleOpenChange,
        position,
        setPosition,
      }}
    >
      {children}
    </ContextMenuContext.Provider>
  );
}

// ============================================================================
// Context Menu Trigger
// ============================================================================

export interface ContextMenuTriggerProps {
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
}

export function ContextMenuTrigger({
  children,
  className,
  disabled = false,
}: ContextMenuTriggerProps) {
  const { onOpenChange, setPosition } = useContextMenuContext();

  const handleContextMenu = (e: React.MouseEvent) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();

    // Adjust position to fit within viewport
    const menuWidth = 288;
    const estimatedHeight = 360;
    const padding = 12;
    const x = Math.max(padding, Math.min(e.clientX, window.innerWidth - menuWidth - padding));
    let y = e.clientY;

    if (e.clientY + estimatedHeight > window.innerHeight - padding) {
      if (e.clientY - estimatedHeight >= padding) {
        y = e.clientY - estimatedHeight;
      } else {
        y = Math.max(padding, window.innerHeight - estimatedHeight - padding);
      }
    }

    setPosition({ x, y });
    onOpenChange(true);
  };

  if (React.isValidElement(children)) {
    return React.cloneElement(
      children as React.ReactElement<{
        onContextMenu?: (e: React.MouseEvent) => void;
        className?: string;
      }>,
      {
        onContextMenu: handleContextMenu,
      }
    );
  }

  return (
    <div onContextMenu={handleContextMenu} className={className}>
      {children}
    </div>
  );
}

// ============================================================================
// Context Menu Content (with Darwin UI Framer Motion Animations)
// ============================================================================

export interface ContextMenuContentProps {
  children: React.ReactNode;
  className?: string;
  /** Enable frosted glass effect */
  glass?: boolean;
}

export function ContextMenuContent({
  children,
  className,
  glass = true,
}: ContextMenuContentProps) {
  const { open, position } = useContextMenuContext();
  const [mounted, setMounted] = React.useState(false);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [adjustedPos, setAdjustedPos] = React.useState(position);

  React.useEffect(() => {
    setMounted(true);
  }, []);

  React.useLayoutEffect(() => {
    if (open && contentRef.current) {
      const rect = contentRef.current.getBoundingClientRect();
      const padding = 12;
      let newX = position.x;
      let newY = position.y;

      if (position.x + rect.width > window.innerWidth - padding) {
        newX = Math.max(padding, window.innerWidth - rect.width - padding);
      }
      if (position.y + rect.height > window.innerHeight - padding) {
        if (position.y - rect.height >= padding) {
          newY = position.y - rect.height;
        } else {
          newY = Math.max(padding, window.innerHeight - rect.height - padding);
        }
      }
      setAdjustedPos({ x: newX, y: newY });
    } else {
      setAdjustedPos(position);
    }
  }, [open, position]);

  if (!mounted) return null;

  const content = (
    <AnimatePresence mode="wait">
      {open && (
        <motion.div
          key="darwin-context-menu-content"
          ref={contentRef}
          data-context-menu-content
          role="menu"
          aria-orientation="vertical"
          initial={popoverDown.initial}
          animate={popoverDown.animate}
          exit={popoverDown.exit}
          transition={popoverDown.transition}
          className={cn(
            'fixed z-menu w-72 max-w-[calc(100vw-24px)] overflow-hidden ak-frame ak-frame-2xl/1.5 shadow-2xl backdrop-blur-2xl ak-frame-border text-sm select-none [&_[role=menuitem]]:py-2.5 [&_[role=menuitem]]:text-sm',
            glass && 'bg-surface-prompt/95 border-line text-ink shadow-popover',
            className
          )}
          style={{
            top: `${adjustedPos.y}px`,
            left: `${adjustedPos.x}px`,
          }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );

  return createPortal(content, document.body);
}

// ============================================================================
// Context Menu Item
// ============================================================================

export interface ContextMenuItemProps {
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
  onSelect?: () => void;
  onMouseEnter?: () => void;
  destructive?: boolean;
  icon?: React.ReactNode;
  shortcut?: string;
}

export function ContextMenuItem({
  children,
  className,
  disabled,
  onSelect,
  onMouseEnter,
  destructive,
  icon,
  shortcut,
}: ContextMenuItemProps) {
  const context = useContextMenuContext();

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    onSelect?.();
    context?.onOpenChange(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (disabled) return;
      onSelect?.();
      context?.onOpenChange(false);
    }
  };

  return (
    <motion.button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={handleClick}
      onMouseEnter={onMouseEnter}
      onKeyDown={handleKeyDown}
      whileTap={!disabled ? { scale: 0.98 } : undefined}
      transition={{ duration: getDuration('fast') }}
      className={cn(
        'flex w-full items-center gap-2.5 ak-frame ak-frame-xl/2 px-2.5 text-xs font-medium text-ink outline-none transition-colors duration-150 hover:bg-surface-hover hover:text-ink focus:bg-surface-hover focus:text-ink cursor-pointer active:scale-98',
        disabled && 'pointer-events-none opacity-40',
        destructive &&
        'text-danger hover:text-danger hover:bg-danger/15 focus:bg-danger/15',
        className
      )}
    >
      {icon && <span className="w-4 h-4 shrink-0 flex items-center justify-center text-ink-muted">{icon}</span>}
      <span className="flex-1 text-start truncate">{children}</span>
      {shortcut && <ContextMenuShortcut>{shortcut}</ContextMenuShortcut>}
    </motion.button>
  );
}

// ============================================================================
// Context Menu Label
// ============================================================================

export interface ContextMenuLabelProps {
  children: React.ReactNode;
  className?: string;
}

export function ContextMenuLabel({ children, className }: ContextMenuLabelProps) {
  return (
    <div
      className={cn(
        'px-2.5 py-1.5 text-2xs font-semibold text-ink-muted',
        className
      )}
    >
      {children}
    </div>
  );
}

// ============================================================================
// Context Menu Separator
// ============================================================================

export interface ContextMenuSeparatorProps {
  className?: string;
}

export function ContextMenuSeparator({ className }: ContextMenuSeparatorProps) {
  return (
    <div className={cn('-mx-1 my-1 h-px bg-surface-hover', className)} />
  );
}

// ============================================================================
// Context Menu Shortcut
// ============================================================================

export interface ContextMenuShortcutProps {
  children: React.ReactNode;
  className?: string;
}

export function ContextMenuShortcut({
  children,
  className,
}: ContextMenuShortcutProps) {
  return (
    <span
      className={cn(
        'ms-auto text-3xs tracking-widest font-mono text-ink-faint',
        className
      )}
    >
      {children}
    </span>
  );
}

import { useOptionalUser } from '../../../context/UserContext';

// ============================================================================
// Types & Context
// ============================================================================

