/** Max entries kept in Recent Searches. */
export const SEARCH_HISTORY_LIMIT = 20;

/**
 * Idle time after the last keystroke before a query counts as "committed"
 * and lands in history. Typing pauses between letters are far shorter, so
 * partial queries ("ad", "adel") never get stored.
 */
export const SEARCH_HISTORY_COMMIT_MS = 1500;

const startsWithCi = (s: string, prefix: string) => s.toLowerCase().startsWith(prefix.toLowerCase());

/**
 * Returns the history with `query` pushed to the front, dropping
 * case-insensitive duplicates. When the most recent entry is a prefix of the
 * new query the user just kept typing, so it is replaced rather than kept.
 * Returns `prev` unchanged (same reference) when there is nothing to do.
 */
export function pushSearchHistory(prev: string[], query: string, limit = SEARCH_HISTORY_LIMIT): string[] {
  const trimmed = query.trim();
  if (!trimmed) return prev;
  const lower = trimmed.toLowerCase();
  if (prev[0] !== undefined && prev[0].toLowerCase() === lower) return prev;
  const rest = prev[0] !== undefined && startsWithCi(trimmed, prev[0]) ? prev.slice(1) : prev;
  const filtered = rest.filter((item) => item.toLowerCase() !== lower);
  return [trimmed, ...filtered].slice(0, limit);
}

/**
 * One-time cleanup for history written by older builds, which stored every
 * debounced keystroke ("adele hello", "adele hell", "adele hel", …). Drops
 * entries that are a prefix of the newer entry kept just before them, and
 * case-insensitive duplicates.
 */
export function cleanSearchHistory(list: string[], limit = SEARCH_HISTORY_LIMIT): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const item = raw.trim();
    const lower = item.toLowerCase();
    if (!item || seen.has(lower)) continue;
    const newer = out[out.length - 1];
    if (newer !== undefined && startsWithCi(newer, item)) continue;
    seen.add(lower);
    out.push(item);
  }
  return out.slice(0, limit);
}
