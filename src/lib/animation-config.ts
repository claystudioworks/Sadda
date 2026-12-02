import type { Transition } from 'framer-motion';

export type AnimationSpeed = 'fast' | 'normal' | 'slow';

export function getDuration(speed: AnimationSpeed = 'normal'): number {
  switch (speed) {
    case 'fast':
      return 0.15;
    case 'normal':
      return 0.25;
    case 'slow':
      return 0.4;
    default:
      return 0.25;
  }
}

/* ============================================================
   CANONICAL MOTION SYSTEM — single source of truth.
   Audit (AUDIT-ANIMATIONS-2026-10-06.md): exactly ONE animation
   per purpose. Anything opening a centered dialog uses DIALOG_*,
   anything opening a floating menu/popover uses POPOVER_*.
   Do NOT invent new initial/animate/transition values inline —
   import from here.
   ============================================================ */

/** Shared expo-out easing used by every enter/exit animation. */
export const EASE = [0.16, 1, 0.3, 1] as const;

/* ---------- Centered dialogs ----------
   Matches Darwin UI <Modal> exactly (backdrop fade `fast`,
   panel scale .95 + y10 tween `slow`), and matches the CSS
   `.animate-center-expand` / `.animate-fade-in` pair. */
export const dialogBackdropTransition: Transition = { duration: getDuration('fast') };

export const dialogPanel = {
  initial: { opacity: 0, scale: 0.95, y: 10 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.95, y: 10 },
  transition: { duration: getDuration('slow'), ease: [...EASE] },
} as const;

/* ---------- Floating menus / popovers / dropdowns ----------
   One spring for all: scale .94 with a small anchor-dependent
   y offset (y:-4 opens downward, y:6/8 opens upward). The offset
   direction is positional, not a separate animation. */
export const popoverTransition: Transition = {
  type: 'spring',
  stiffness: 380,
  damping: 25,
  mass: 0.5,
};

export const popoverDown = {
  initial: { opacity: 0, scale: 0.94, y: -4 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.94, y: -4 },
  transition: popoverTransition,
} as const;

export const popoverUp = {
  initial: { opacity: 0, scale: 0.94, y: 6 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.94, y: 6 },
  transition: popoverTransition,
} as const;
