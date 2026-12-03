/**
 * Utility for extracting vibrant dominant colors from images / album covers.
 * Includes client-side caching, cross-origin handling, and graceful fallbacks.
 */

export interface ExtractedColor {
  r: number;
  g: number;
  b: number;
  hex: string;
  rgb: string;
  rgba: (alpha: number) => string;
}

// In-memory cache for dominant colors
const colorCache = new Map<string, ExtractedColor>();

// Predefined palette colors as fallbacks (Apple Music Vibrant Palette)
// Shown when a cover is missing or still loading. Muted, mid-dark tones
// from one family (clay, rose, amber, moss, teal, slate, plum) so a row of
// placeholders reads as quiet tiles instead of a rainbow next to real art.
const FALLBACK_PALETTE: ExtractedColor[] = [
  createColor(150, 74, 78),   // rose clay
  createColor(146, 96, 74),   // terracotta
  createColor(142, 116, 72),  // amber
  createColor(104, 118, 82),  // olive
  createColor(74, 114, 94),   // moss
  createColor(66, 108, 116),  // teal
  createColor(78, 96, 132),   // slate
  createColor(112, 86, 118),  // plum
];

export function createColor(r: number, g: number, b: number): ExtractedColor {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const cr = clamp(r);
  const cg = clamp(g);
  const cb = clamp(b);
  const toHex = (n: number) => n.toString(16).padStart(2, '0');
  const hex = `#${toHex(cr)}${toHex(cg)}${toHex(cb)}`;
  const rgb = `rgb(${cr}, ${cg}, ${cb})`;

  return {
    r: cr,
    g: cg,
    b: cb,
    hex,
    rgb,
    rgba: (alpha: number) => `rgba(${cr}, ${cg}, ${cb}, ${alpha})`,
  };
}

/**
 * Deterministic fallback color generator based on a string seed (e.g. playlist ID or title)
 */
export function getFallbackColor(seed: string): ExtractedColor {
  if (!seed) return FALLBACK_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash << 5) - hash + seed.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % FALLBACK_PALETTE.length;
  return FALLBACK_PALETTE[index];
}

/**
 * Get synchronously from cache if already extracted
 */
export function getCachedDominantColor(urlOrKey: string): ExtractedColor | null {
  return colorCache.get(urlOrKey) || null;
}

/**
 * Extract dominant color from image URL using an offscreen canvas
 */
export async function extractDominantColor(
  imageUrl: string,
  fallbackSeed: string = '',
  cacheKey?: string          // store result under this key (e.g. the original URL when imageUrl is a data URI)
): Promise<ExtractedColor> {
  const storeKey = cacheKey || imageUrl;
  if (!imageUrl) {
    return getFallbackColor(fallbackSeed);
  }

  if (colorCache.has(storeKey)) {
    return colorCache.get(storeKey)!;
  }

  return new Promise((resolve) => {
    const img = new Image();
    if (!imageUrl.startsWith('data:')) img.crossOrigin = 'anonymous';

    const handleSuccess = () => {
      try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          const fb = getFallbackColor(fallbackSeed || storeKey);
          colorCache.set(storeKey, fb);
          resolve(fb);
          return;
        }

        // Downscale image to 32x32 for high performance
        const sampleSize = 32;
        canvas.width = sampleSize;
        canvas.height = sampleSize;
        ctx.drawImage(img, 0, 0, sampleSize, sampleSize);

        const imgData = ctx.getImageData(0, 0, sampleSize, sampleSize);
        const data = imgData.data;

        let totalR = 0;
        let totalG = 0;
        let totalB = 0;
        let totalWeight = 0;

        let maxVibrancy = -1;
        let bestR = 100;
        let bestG = 100;
        let bestB = 100;

        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          const a = data[i + 3];

          // Ignore transparent pixels
          if (a < 128) continue;

          // Calculate HSV saturation and brightness
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const delta = max - min;
          const saturation = max === 0 ? 0 : delta / max;
          const brightness = max / 255;

          // Skip pure black and pure white extremes
          if (brightness < 0.1 || (brightness > 0.92 && saturation < 0.08)) {
            continue;
          }

          // Weight favors saturated, vibrant colors
          const weight = Math.pow(saturation, 1.6) * Math.pow(brightness, 0.7) + 0.05;

          totalR += r * weight;
          totalG += g * weight;
          totalB += b * weight;
          totalWeight += weight;

          // Track most vibrant candidate
          const vibrancy = saturation * 2.2 + (brightness > 0.25 && brightness < 0.85 ? 1 : 0.4);
          if (vibrancy > maxVibrancy) {
            maxVibrancy = vibrancy;
            bestR = r;
            bestG = g;
            bestB = b;
          }
        }

        let resultColor: ExtractedColor;

        if (totalWeight > 0) {
          // Blend weighted average with top vibrant color for rich ambient glow
          const avgR = totalR / totalWeight;
          const avgG = totalG / totalWeight;
          const avgB = totalB / totalWeight;

          const blendedR = avgR * 0.6 + bestR * 0.4;
          const blendedG = avgG * 0.6 + bestG * 0.4;
          const blendedB = avgB * 0.6 + bestB * 0.4;

          resultColor = createColor(blendedR, blendedG, blendedB);
        } else {
          // If purely monochrome / dark, return a refined slate tone
          resultColor = createColor(70, 75, 85);
        }

        colorCache.set(storeKey, resultColor);
        resolve(resultColor);
      } catch (err) {
        // Fallback on canvas security/taint error
        const fb = getFallbackColor(fallbackSeed || storeKey);
        colorCache.set(storeKey, fb);
        resolve(fb);
      }
    };

    const handleError = () => {
      const fb = getFallbackColor(fallbackSeed || storeKey);
      colorCache.set(storeKey, fb);
      resolve(fb);
    };

    img.onload = handleSuccess;
    img.onerror = handleError;

    // Timeout safety
    setTimeout(() => {
      if (!colorCache.has(storeKey)) {
        const fb = getFallbackColor(fallbackSeed || storeKey);
        colorCache.set(storeKey, fb);
        resolve(fb);
      }
    }, 1500);

    img.src = imageUrl;
  });
}

/**
 * Preload dominant colors for an array of items with coverUrl
 */
export function preloadDominantColors(
  items: Array<{ coverUrl?: string; id?: string; title?: string }>
) {
  for (const item of items) {
    if (item.coverUrl && !colorCache.has(item.coverUrl)) {
      extractDominantColor(item.coverUrl, item.id || item.title || '');
    }
  }
}
