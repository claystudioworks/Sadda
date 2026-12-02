/**
 * Search-result trust scoring — canonical relevance computation for search
 * results weighted by verified artist-identity confidence. Extracted from
 * `utils/artistResolver` / `MainView` search UI; UI code should call this,
 * not re-implement ranking inline.
 */
import { normalizeArabicText } from '../utils/artistResolver';

export type TrustConfidence = number | 'high' | 'medium' | 'unresolved';

/**
 * Compute relevance score for search results weighted by verified artist identity confidence.
 * Scales exact, prefix, and substring matches so verified catalog items rank above bot uploaders.
 */
export function computeTrustScore(
  query: string,
  targetText: string,
  secondaryText?: string,
  confidence: TrustConfidence = 0.85
): number {
  const q = normalizeArabicText(query);
  const t = normalizeArabicText(targetText);
  const s = normalizeArabicText(secondaryText || '');

  if (!q) return 0;

  let baseScore = 10;
  if (t === q) {
    baseScore = 100;
  } else if (t.startsWith(q)) {
    baseScore = 80;
  } else if (t.includes(q)) {
    baseScore = 60;
  } else if (s === q) {
    baseScore = 50;
  } else if (s.startsWith(q)) {
    baseScore = 40;
  } else if (s.includes(q)) {
    baseScore = 30;
  }

  const confNum =
    typeof confidence === 'number'
      ? confidence
      : confidence === 'high'
      ? 1.0
      : confidence === 'medium'
      ? 0.85
      : 0.35;

  // Weight factor: 0.5 + 0.5 * confNum -> scales from 0.675 (unresolved) to 1.0 (verified)
  const trustWeight = 0.5 + 0.5 * Math.min(Math.max(confNum, 0.2), 1.0);
  return Math.round(baseScore * trustWeight);
}