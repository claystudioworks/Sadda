import { useCallback, useInsertionEffect, useRef } from 'react';

/**
 * Returns a function with a permanently stable identity that always calls the
 * latest `fn`. Use it for handlers passed to memoized list rows so a parent
 * re-render does not invalidate every row's props.
 *
 * Do not call the returned function during render — only from events/effects.
 */
// oxlint-disable-next-line typescript/no-explicit-any
export function useStableCallback<F extends (...args: any[]) => any>(fn: F): F {
  const ref = useRef(fn);
  useInsertionEffect(() => {
    ref.current = fn;
  });
  return useCallback(((...args) => ref.current(...args)) as F, []);
}
