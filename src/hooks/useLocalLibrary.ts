import { queryOptions, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Track } from '../types';
import { createLogger } from '../utils/logger';
import { isTauriEnvironment, TauriBackendService } from '../utils/tauriBackend';

// The folder list is device-wide, not a cloud library. Keep the scan in
// memory for the app session; never persist files or paths through Query.
const log = createLogger('LocalLibrary');
const FOLDERS_KEY = 'local_music_folders';
const libraryKey = ['device', 'local-library'] as const;
const writeKey = [...libraryKey, 'write'] as const;
const NO_FOLDERS: string[] = [];
const NO_TRACKS: Track[] = [];

function uniqueTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  return tracks.filter(track => {
    const key = track.id || `${track.a}:::${track.t}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function scanAll(folders: string[]): Promise<Track[]> {
  const tracks: Track[] = [];
  for (const folder of folders) {
    try {
      for (const track of await TauriBackendService.scanLocalMusicFolder(folder)) tracks.push(track);
    } catch (error) {
      log.warn('Scanning a local folder failed', { folder, error });
    }
  }
  return uniqueTracks(tracks);
}

const libraryQuery = queryOptions({
  queryKey: libraryKey,
  staleTime: Infinity,
  gcTime: Infinity,
  queryFn: async () => {
    const raw = await TauriBackendService.getAppSetting(FOLDERS_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const folders = Array.isArray(parsed) ? parsed.filter((folder): folder is string => typeof folder === 'string') : [];
    return { folders, tracks: await scanAll(folders) };
  },
});

export function useLocalLibrary() {
  const client = useQueryClient();
  const library = useQuery({ ...libraryQuery, enabled: isTauriEnvironment() });
  const write = useMutation({
    mutationKey: writeKey,
    scope: { id: FOLDERS_KEY },
    mutationFn: async (change: { kind: 'add' } | { kind: 'remove'; folder: string }) => {
      const folder = change.kind === 'add' ? await TauriBackendService.pickMusicFolder() : change.folder;
      if (!folder) return null;
      const previous = await client.fetchQuery(libraryQuery);
      if (change.kind === 'remove') {
        const folders = previous.folders.filter(value => value !== folder);
        const tracks = await scanAll(folders);
        await TauriBackendService.saveAppSetting(FOLDERS_KEY, JSON.stringify(folders));
        client.setQueryData(libraryKey, { folders, tracks });
        return null;
      }
      const found = await TauriBackendService.scanLocalMusicFolder(folder);
      const folders = previous.folders.includes(folder) ? previous.folders : [...previous.folders, folder];
      await TauriBackendService.saveAppSetting(FOLDERS_KEY, JSON.stringify(folders));
      client.setQueryData(libraryKey, { folders, tracks: uniqueTracks([...previous.tracks, ...found]) });
      return found.length;
    },
    onError: error => log.warn('Updating local folders failed', error),
  });
  const writing = useIsMutating({ mutationKey: writeKey }) > 0;
  return {
    folders: library.data?.folders ?? NO_FOLDERS,
    tracks: library.data?.tracks ?? NO_TRACKS,
    scanning: library.isFetching || writing,
    error: write.isError ? 'Could not update your music folders.'
      : library.isError ? 'Could not read your music folders.' : null,
    addFolder: () => write.mutateAsync({ kind: 'add' }).catch(() => null),
    removeFolder: (folder: string) => write.mutateAsync({ kind: 'remove', folder }).catch(() => null),
    rescan: () => library.refetch(),
  };
}
