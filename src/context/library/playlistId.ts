/** Collision-proof custom-playlist id (crypto UUID first, timestamp+random fallback). */
export function newPlaylistId(salt?: number | string): string {
  try {
    const uuid = crypto?.randomUUID?.();
    if (uuid) return `custom_${uuid}`;
  } catch { /* fall through */ }
  return `custom_${Date.now()}_${salt ?? ''}_${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`;
}
