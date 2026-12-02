/**
 * Canonical color palette for playlist/library placeholders and generated
 * covers. Extracted from `data.ts` so UI code imports the palette without
 * dragging the whole data module in; `data.ts` re-exports for compat.
 */
export const palette = [
  // Muted, mid-dark tones from one family (the same set as the cover
  // fallback in utils/colorExtractor.ts), so placeholder tiles read as
  // quiet surfaces and the real artwork beside them carries the color.
  "#964A4E", "#92604A", "#8E7448", "#687652", "#4A725E",
  "#426C74", "#4E6084", "#705676", "#7A5A44", "#56646E"
];