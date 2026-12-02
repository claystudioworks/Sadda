/**
 * Backgrounds for mix and playlist tiles that have no artwork of their own.
 *
 * Each one is a short tone shift inside a single muted hue (clay, slate,
 * moss, amber), so a row of them reads as one family and the real album
 * art next to them stays the brightest thing on screen. Hue-to-hue washes
 * (orange to purple, purple to blue) are deliberately avoided.
 */
export const MIX_GRADIENTS = [
  'from-[#7a4b3e] to-[#3b2622]',
  'from-[#46586b] to-[#232c36]',
  'from-[#4b6455] to-[#25302a]',
  'from-[#7d6540] to-[#3a2f20]',
] as const;

/** Stable tile background for an id or title. */
export function mixGradientFor(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return MIX_GRADIENTS[Math.abs(hash) % MIX_GRADIENTS.length];
}
