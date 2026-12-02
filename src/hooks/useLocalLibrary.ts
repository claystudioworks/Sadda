import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { Track } from '../types';
import { createLogger } from '../utils/logger';
import { isTauriEnvironment, TauriBackendService } from '../utils/tauriBackend';

/**
 * Local music library: the folders the user added, remembered across
 * restarts (backend setting `local_music_folders`), and the tracks found in
 * them. Shared by every screen through a tiny module store, so Home and
 * Library see the same list. Folders are rescanned once per app session.
 */
const log = createLogger('LocalLibrary');
const FOLDERS_KEY = 'local_music_folders';

interface LocalLibraryState {
  folders: string[];
  tracks: Track[];
  scanning: boolean;
  error: string | null;
}

let state: LocalLibraryState = { folders: [], tracks: [], scanning: false, error: null };
let loadStarted = false;
const listeners = new Set<() => void>();

function setState(patch: Partial<LocalLibraryState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function trackKey(t: Track): string {
  return String(t.id || `${t.a}:::${t.t}`);
}

async function scanAll(folders: string[]): Promise<Track[]> {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const folder of folders) {
    try {
      for (const t of await TauriBackendService.scanLocalMusicFolder(folder)) {
        const k = trackKey(t);
        if (!seen.has(k)) {
          seen.add(k);
          out.push(t);
        }
      }
    } catch (e) {
      log.warn('Scanning a local folder failed', { folder, e });
    }
  }
  return out;
}

async function persistFolders(folders: string[]) {
  await TauriBackendService.saveAppSetting(FOLDERS_KEY, JSON.stringify(folders));
}

async function load() {
  if (loadStarted || !isTauriEnvironment()) return;
  loadStarted = true;
  try {
    const raw = await TauriBackendService.getAppSetting(FOLDERS_KEY);
    const folders: string[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(folders) || folders.length === 0) return;
    setState({ folders, scanning: true, error: null });
    setState({ tracks: await scanAll(folders), scanning: false });
  } catch (e) {
    log.warn('Loading the local library failed', e);
    setState({ scanning: false, error: 'Could not read your music folders.' });
  }
}

/** Ask for a folder, scan it and remember it. Returns the number of tracks found. */
async function addFolder(): Promise<number | null> {
  const folder = await TauriBackendService.pickMusicFolder();
  if (!folder) return null;
  setState({ scanning: true, error: null });
  try {
    const found = await TauriBackendService.scanLocalMusicFolder(folder);
    const folders = state.folders.includes(folder) ? state.folders : [...state.folders, folder];
    const known = new Set(state.tracks.map(trackKey));
    const merged = [...state.tracks, ...found.filter((t) => !known.has(trackKey(t)))];
    setState({ folders, tracks: merged, scanning: false });
    await persistFolders(folders);
    log.info('Added local music folder', { folder, count: found.length });
    return found.length;
  } catch (e) {
    log.warn('Adding a local folder failed', { folder, e });
    setState({ scanning: false, error: 'Could not scan that folder.' });
    return null;
  }
}

async function removeFolder(folder: string) {
  const folders = state.folders.filter((f) => f !== folder);
  setState({ folders, scanning: true });
  setState({ tracks: await scanAll(folders), scanning: false });
  await persistFolders(folders);
}

export function useLocalLibrary() {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => { void load(); }, []);
  const rescan = useCallback(async () => {
    setState({ scanning: true, error: null });
    setState({ tracks: await scanAll(state.folders), scanning: false });
  }, []);
  return { ...snapshot, addFolder, removeFolder, rescan };
}
