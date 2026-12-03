import { useEffect } from 'react';

/**
 * U1: global focus trap for modal dialogs (a11y).
 *
 * darwin-ui `Modal` renders `role="dialog" aria-modal="true"` but ships no
 * focus management, and it doesn't forward refs — so instead of touching
 * every modal call site, one always-mounted guard confines Tab/Shift+Tab to
 * the topmost open dialog and moves initial focus inside newly opened ones.
 */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), ' +
  'input:not([disabled]), select:not([disabled]), ' +
  '[tabindex]:not([tabindex="-1"])';

function openDialogs(): HTMLElement[] {
  // Native modal dialogs already manage focus and make other dialogs inert.
  if (document.querySelector('dialog:modal')) return [];
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      '[role="dialog"][aria-modal="true"], [role="alertdialog"]',
    ),
  ).filter((el) => el.isConnected && el.offsetParent !== null);
}

function focusablesIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.offsetParent !== null && !el.hasAttribute('disabled'),
  );
}

export function DialogFocusTrap(): null {
  useEffect(() => {
    const seen = new WeakSet<HTMLElement>();

    // Initial focus: first field for forms, first control otherwise.
    // (Confirm dialogs render Cancel first, so destructive actions are
    // never pre-focused.)
    const observer = new MutationObserver(() => {
      for (const dialog of openDialogs()) {
        if (seen.has(dialog)) continue;
        seen.add(dialog);
        if (dialog.contains(document.activeElement) && document.activeElement !== document.body) {
          continue;
        }
        const targets = focusablesIn(dialog);
        const field = targets.find(
          (el) =>
            el instanceof HTMLInputElement &&
            !/^(hidden|checkbox|radio|button|submit)$/.test(el.type),
        );
        (field ?? targets[0])?.focus({ preventScroll: true });
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const dialogs = openDialogs();
      if (dialogs.length === 0) return;
      const top = dialogs[dialogs.length - 1];
      const targets = focusablesIn(top);
      if (targets.length === 0) {
        e.preventDefault();
        return;
      }
      const first = targets[0];
      const last = targets[targets.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (!top.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus({ preventScroll: true });
        return;
      }
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      observer.disconnect();
      document.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, []);
  return null;
}
