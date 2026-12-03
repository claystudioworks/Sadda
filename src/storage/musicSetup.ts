import { scoped, StorageKeys } from './storageKeys';

export const MUSIC_SOURCES = ['spotify', 'youtube', 'soundcloud', 'local'] as const;
export type MusicSource = (typeof MUSIC_SOURCES)[number];

export interface MusicSetup {
  sources: MusicSource[];
  dismissed: boolean;
}

const reopenListeners = new Set<(accountId: string) => void>();

export function subscribeToMusicSetupReopen(listener: (accountId: string) => void) {
  reopenListeners.add(listener);
  return () => { reopenListeners.delete(listener); };
}

export function reopenMusicSetup(accountId: string, guest: boolean) {
  saveMusicSetup(accountId, { ...readMusicSetup(accountId, guest), dismissed: false });
  for (const listener of reopenListeners) listener(accountId);
}

export function readMusicSetup(accountId: string, guest: boolean): MusicSetup {
  try {
    const raw = localStorage.getItem(scoped(StorageKeys.MUSIC_SETUP, accountId));
    if (raw) {
      const saved = JSON.parse(raw);
      return {
        sources: Array.isArray(saved?.sources) ? MUSIC_SOURCES.filter(source => saved.sources.includes(source)) : [],
        dismissed: saved?.dismissed === true,
      };
    }
    return { sources: [], dismissed: guest && localStorage.getItem(StorageKeys.GETTING_STARTED_DISMISSED) === '1' };
  } catch {
    return { sources: [], dismissed: false };
  }
}

export function saveMusicSetup(accountId: string, setup: MusicSetup) {
  try {
    localStorage.setItem(scoped(StorageKeys.MUSIC_SETUP, accountId), JSON.stringify(setup));
  } catch {
    // The current session can continue when storage is unavailable.
  }
}
