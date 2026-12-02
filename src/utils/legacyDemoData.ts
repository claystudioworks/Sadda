/**
 * Placeholder artists from the early mock UI. Builds from that time could
 * save them into localStorage (player state, queue, recently played,
 * follows and activity), so those stores drop them when they load.
 *
 * Nothing in the app creates these entries any more. This used to be
 * spelled out inline in five contexts; it lives here so the clean-up has
 * one owner. Delete this module and its call sites once no install still
 * carries data from those builds.
 */

const LEGACY_DEMO_ARTISTS: ReadonlySet<string> = new Set([
  'Fleet Junction',
  'Marnie Cole',
  'Dana Voss',
]);

/** Follow lists from the mock UI also held these artists. */
const LEGACY_DEMO_FOLLOWED_ARTISTS: ReadonlySet<string> = new Set([
  ...LEGACY_DEMO_ARTISTS,
  'River Hollow',
  'Tempo Palace',
  'Otherside',
]);

/** True for a saved track that came from the old mock data. */
export function isLegacyDemoTrack(track: { a?: string } | null | undefined): boolean {
  return !!track && typeof track.a === 'string' && LEGACY_DEMO_ARTISTS.has(track.a);
}

/** True for a saved follow entry that came from the old mock data. */
export function isLegacyDemoFollow(name: string | null | undefined): boolean {
  return typeof name === 'string' && LEGACY_DEMO_FOLLOWED_ARTISTS.has(name);
}

/** True for saved activity text that mentions a mock artist. */
export function mentionsLegacyDemoArtist(text: string | null | undefined): boolean {
  if (!text) return false;
  for (const name of LEGACY_DEMO_ARTISTS) {
    if (text.includes(name)) return true;
  }
  return false;
}
