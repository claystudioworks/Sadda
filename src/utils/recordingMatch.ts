/**
 * "Is this search hit the recording we asked about?"
 *
 * Metadata enrichment used to take the first iTunes / Deezer result for
 * "<artist> <title>" and copy its album and cover onto the track. The first
 * hit is often a cover band, a live cut or another song, so wrong albums were
 * written into the library. Every enrichment lookup must pass this check.
 */
import { normalizeIdentityName } from './identity';

export interface RecordingFields {
  artist?: string | null;
  title?: string | null;
  durationSec?: number | null;
}

const DURATION_TOLERANCE_SEC = 5;

/** Words that make a different recording of the same song. */
const VERSION_TAGS: Array<[string, RegExp]> = [
  ['live', /\blive\b/i],
  ['remix', /\bremix\b|\brmx\b/i],
  ['acoustic', /\bacoustic\b|\bunplugged\b/i],
  ['instrumental', /\binstrumental\b/i],
  ['karaoke', /\bkaraoke\b/i],
  ['cover', /\bcover\b/i],
  ['sped', /\bsped\s*up\b|\bnightcore\b/i],
  ['slowed', /\bslowed\b|\breverb\b/i],
  ['demo', /\bdemo\b/i],
  ['extended', /\bextended\b/i],
];

const FEAT_RE = /[([]?\s*\b(feat\.?|ft\.?|featuring)\s[^)\]]*[)\]]?/gi;
const REMASTER_RE = /[([-]?\s*(\d{4}\s*)?(digital(ly)?\s*)?remaster(ed)?(\s*\d{4})?(\s*version)?\s*[)\]]?/gi;

function versionTags(title: string): string {
  return VERSION_TAGS.filter(([, re]) => re.test(title)).map(([k]) => k).sort().join(',');
}

function titleKey(title: string): string {
  return normalizeIdentityName(title.replace(FEAT_RE, ' ').replace(REMASTER_RE, ' '));
}

function artistParts(artist: string): string[] {
  return artist
    .split(/\s*(?:,|،|&|\+|\bx\b|\band\b|\bwith\b|\bfeat\.?|\bft\.?|\bfeaturing\b)\s*/i)
    .map((p) => normalizeIdentityName(p))
    .filter(Boolean);
}

export function isSameRecording(want: RecordingFields, candidate: RecordingFields): boolean {
  const wantTitle = (want.title || '').trim();
  const candTitle = (candidate.title || '').trim();
  if (!wantTitle || !candTitle) return false;

  if (versionTags(wantTitle) !== versionTags(candTitle)) return false;
  if (titleKey(wantTitle) !== titleKey(candTitle)) return false;

  const wantArtists = artistParts(want.artist || '');
  const candArtists = new Set(artistParts(candidate.artist || ''));
  if (wantArtists.length === 0 || !wantArtists.some((a) => candArtists.has(a))) return false;

  const wd = want.durationSec;
  const cd = candidate.durationSec;
  if (wd && cd && Math.abs(wd - cd) > DURATION_TOLERANCE_SEC) return false;

  return true;
}

/** First candidate that is really the wanted recording, else `undefined`. */
export function pickSameRecording<T>(
  want: RecordingFields,
  candidates: ReadonlyArray<T> | null | undefined,
  fields: (c: T) => RecordingFields,
): T | undefined {
  return (candidates || []).find((c) => isSameRecording(want, fields(c)));
}
