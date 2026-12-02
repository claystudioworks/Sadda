import { useRef, useCallback } from 'react';

import { createLogger } from '../../utils/logger';

const log = createLogger('Library');

export function useUndoStack() {
  const pushUndo = useCallback((undoAction: () => void, label?: string) => {
    undoStackRef.current.push({ undo: undoAction, label });
    if (undoStackRef.current.length > 50) {
      undoStackRef.current.shift();
    }
  }, []);

  const triggerUndo = useCallback(() => {
    const item = undoStackRef.current.pop();
    if (item) {
      log.info('Executing undo action', { label: item.label });
      item.undo();
      return true;
    }
    return false;
  }, []);

  // Undo & Clipboard Stack for Shortcuts (Ctrl+Z, Ctrl+C, Ctrl+V)
  const undoStackRef = useRef<{ label?: string; undo: () => void }[]>([]);

  return { pushUndo, triggerUndo };
}
