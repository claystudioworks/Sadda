import { useSyncExternalStore } from 'react';

export type IconStyle = 'original' | 'accent' | 'colorful';
export type AppearancePrefs = { accent: string; iconStyle: IconStyle };

const STORAGE_KEY = 'sadda_appearance';
const DEFAULT_PREFS: AppearancePrefs = { accent: '#0066CC', iconStyle: 'original' };
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function readPrefs(): AppearancePrefs {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') as Partial<AppearancePrefs>;
    return {
      accent: typeof saved.accent === 'string' && HEX_COLOR.test(saved.accent) ? saved.accent : DEFAULT_PREFS.accent,
      iconStyle: saved.iconStyle === 'original' || saved.iconStyle === 'accent' || saved.iconStyle === 'colorful'
        ? saved.iconStyle : DEFAULT_PREFS.iconStyle,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

let prefs = readPrefs();
const listeners = new Set<() => void>();

function applyAccent(accent: string) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const rgb = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16));
  const darkText = (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 > 155;
  root.style.setProperty('--color-primary', accent);
  root.style.setProperty('--color-accent', accent);
  root.style.setProperty('--color-secondary', `color-mix(in srgb, ${accent} 75%, white)`);
  root.style.setProperty('--color-primary-hover', `color-mix(in srgb, ${accent} 84%, black)`);
  root.style.setProperty('--color-primary-content', darkText ? '#1D1D1F' : '#FFFFFF');
  root.style.setProperty('--sadda-icon-accent', accent);
}

applyAccent(prefs.accent);

export function setAppearancePrefs(next: AppearancePrefs) {
  if (!HEX_COLOR.test(next.accent)) return;
  prefs = next;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
  applyAccent(next.accent);
  listeners.forEach((listener) => listener());
}

export function useAppearancePrefs() {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => prefs,
    () => DEFAULT_PREFS,
  );
}
