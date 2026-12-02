import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useUI } from '../context/UIContext';

/**
 * Transient in-app feedback ("Playlist created", "Couldn't play track").
 * Deliberately NOT a notification: nothing is persisted to the bell and no
 * OS notification is sent — notifications are Jam-only.
 */
export const AppToast: React.FC = () => {
  const { toastMessage } = useUI();

  const dot =
    toastMessage?.type === 'error'
      ? 'bg-error'
      : toastMessage?.type === 'success'
        ? 'bg-success'
        : 'bg-base-content/40';

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-[104px] z-[9998] flex justify-center px-4"
      role="status"
      aria-live="polite"
    >
      <AnimatePresence mode="wait">
        {toastMessage && (
          <motion.div
            key={toastMessage.id}
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
            className="pointer-events-auto flex max-w-[min(520px,90vw)] items-center gap-2.5 rounded-full border border-base-content/10 bg-base-200/90 px-4 py-2 text-xs-plus font-medium text-base-content shadow-lg backdrop-blur-xl"
          >
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} aria-hidden />
            <span className="truncate">{toastMessage.text}</span>
            {toastMessage.action && (
              <button
                type="button"
                onClick={toastMessage.action.onClick}
                className="ml-1 shrink-0 font-semibold text-primary hover:underline"
              >
                {toastMessage.action.label}
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
