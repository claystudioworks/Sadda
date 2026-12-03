import { StorageKeys } from '../storage/storageKeys';

/** Display & playback-comfort prefs (Sonora appearance/motion parity).
 * All keys localStorage-backed (instant, no backend round-trip); applied as
 * root classes + CSS vars so every view inherits them. Applied at boot
 * (App.tsx) and on every toggle (SettingsPage).
 */
export const DISPLAY_PREF_KEYS = {
  stayAwake: 'sadda_stay_awake',
  hideExplicit: 'sadda_hide_explicit',
  lyricsBlur: 'sadda_lyrics_blur',
  lyricsScale: 'sadda_lyrics_scale',
  fontScale: 'sadda_font_scale',
  romanizeLyrics: 'sadda_romanize_lyrics',
  crossfadeSecs: 'sadda_crossfade_secs',
  reduceMotion: 'sadda_reduce_motion',
  reduceTransparency: 'sadda_reduce_transparency',
  // ── Fullscreen (Sonora shells/fullscreen.rs parity) ──────────────────────
  ambient: 'sadda_ambient',
  ambientMotion: 'sadda_ambient_motion',
  visualizerStyle: 'sadda_visualizer_style',
  visualizerAbsolute: 'sadda_visualizer_absolute',
  fullscreenAutohide: 'sadda_fullscreen_autohide',
  fullscreenLyricsScale: 'sadda_fullscreen_lyrics_scale',
  karaokeLyrics: 'sadda_karaoke_lyrics',
} as const;

export type VisualizerStyleId = 'none' | 'bars' | 'wave' | 'both';
export type FullscreenAutohideId = 'automatic' | 'always-shown' | 'always-hidden';
export type FullscreenLyricsLayout = 'classic' | 'focused';

export function readFullscreenLyricsLayout(): FullscreenLyricsLayout {
  return readPref(StorageKeys.FULLSCREEN_LYRICS_LAYOUT, 'classic') === 'focused' ? 'focused' : 'classic';
}

export function readVisualizerStyle(): VisualizerStyleId {
  const v = readPref(DISPLAY_PREF_KEYS.visualizerStyle, 'both');
  return v === 'none' || v === 'bars' || v === 'wave' || v === 'both' ? v : 'both';
}

export function readFullscreenAutohide(): FullscreenAutohideId {
  const v = readPref(DISPLAY_PREF_KEYS.fullscreenAutohide, 'automatic');
  return v === 'always-shown' || v === 'always-hidden' ? v : 'automatic';
}

export function readPref(key: string, fallback: string): string {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}

export function applyDisplayPrefs(): void {
  try {
    const root = document.documentElement;
    const on = (k: string) => readPref(k, 'false') === 'true';
    root.classList.toggle('sadda-rm', on(DISPLAY_PREF_KEYS.reduceMotion));
    root.classList.toggle('sadda-rt', on(DISPLAY_PREF_KEYS.reduceTransparency));
    root.classList.toggle('lyrics-blur', on(DISPLAY_PREF_KEYS.lyricsBlur));
    const fontScale = parseFloat(readPref(DISPLAY_PREF_KEYS.fontScale, '1')) || 1;
    root.style.setProperty('--sadda-font-scale', String(Math.min(1.2, Math.max(0.85, fontScale))));
    const lyricScale = parseFloat(readPref(DISPLAY_PREF_KEYS.lyricsScale, '1')) || 1;
    root.style.setProperty('--sadda-lyric-scale', String(Math.min(1.35, Math.max(0.8, lyricScale))));
    const fsLyricScale = parseFloat(readPref(DISPLAY_PREF_KEYS.fullscreenLyricsScale, '1')) || 1;
    root.style.setProperty('--sadda-fs-lyric-scale', String(Math.min(1.35, Math.max(0.8, fsLyricScale))));
    root.classList.toggle('sadda-ambient-off', readPref(DISPLAY_PREF_KEYS.ambient, 'true') !== 'true');
  } catch {
    /* non-DOM (tests) — ignore */
  }
}
