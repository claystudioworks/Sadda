/**
 * Canonical numeric helpers — single source of truth.
 *
 * `textEmbedding` / `cosineSim` used to exist in three places (contentBasedService
 * with 128 dims, aggregationService with a private 32-dim copy, plus a Rust twin).
 * `blendAlpha` was duplicated in signalWeight and collaborativeService. Everything
 * now lives here; feature modules re-export for backward compatibility.
 *
 * IMPORTANT: the hash-based embedding must stay bit-identical to the Rust
 * `text_embedding` in src-tauri/src/recommendation.rs (dim 128) so scores agree
 * across layers.
 */

/** Canonical embedding dimension — matches Rust `text_embedding(_, 128)`. */
export const EMB_DIM = 128;

/**
 * Deterministic hash-based embedding. Mirrors Rust `text_embedding` so scores
 * agree across layers (frontend / backend / pgvector fallback).
 */
export function textEmbedding(seed: string, dim = EMB_DIM): number[] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  const v: number[] = [];
  for (let i = 0; i < dim; i++) {
    let x = h ^ (i * 0x9e3779b9);
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    v.push(((x & 0xffff) / 32767.5) - 1);
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map(x => x / norm);
}

/** Cosine similarity between two equal-length vectors. 0 for empty/mismatched. */
export function cosineSim(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

/** Cosine distance (1 − cosineSim). */
export function cosineDistance(a: number[], b: number[]): number {
  return 1 - cosineSim(a, b);
}

/**
 * Blending weight α between CF and CBF: 0.2 → 0.8 as the user's play count
 * grows (≥50 plays ⇒ fully CF-leaning). Was duplicated in signalWeight and
 * collaborativeService; this is the canonical copy.
 */
export function blendAlpha(playCount: number): number {
  if (playCount >= 50) return 0.8;
  return 0.2 + 0.6 * (playCount / 50);
}

/** Linear blend of two scores: α·cf + (1−α)·cbf. */
export function blendScore(cf: number, cbf: number, alpha: number): number {
  return alpha * cf + (1 - alpha) * cbf;
}