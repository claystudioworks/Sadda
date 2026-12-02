/**
 * Uniform Fisher–Yates shuffle. Returns a new array; the input is untouched.
 *
 * `[...xs].sort(() => Math.random() - 0.5)` is NOT a shuffle: the comparator
 * is inconsistent, so the result depends on the engine's sort algorithm and
 * is heavily biased (items tend to stay near their original position).
 */
export function shuffled<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
