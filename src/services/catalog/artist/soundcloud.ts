import type { ArtistTarget } from '../../../types';
import { createLogger } from '../../../utils/logger';
import { isTauriEnvironment, TauriBackendService } from '../../../utils/tauriBackend';
import { SoundCloudService } from '../../soundcloudService';
import { emptyArtistPage } from './pageData';

const log = createLogger('Catalog');

export function isSoundCloudArtistTarget(target: ArtistTarget, name: string, id?: string): boolean {
  return target.source === 'soundcloud' || name.startsWith('sc:') || name.startsWith('sc_user_') ||
    !!id?.startsWith('sc:') || SoundCloudService.isSoundCloudUrl(name);
}

export async function fetchSoundCloudArtistPage(input: string, avatar: string) {
  const name = input.replace(/^sc:/, '').replace(/^sc_user_/, '').trim();
  try {
    const page = await SoundCloudService.getFullUserPage(input);
    if (page) return page;
  } catch (error) { log.warn('Direct SoundCloud creator resolution error', error); }

  const tracks = await searchSoundCloudArtistTracks(name);
  const image = tracks[0]?.coverUrl || avatar;
  return {
    ...emptyArtistPage(name),
    isSoundCloudUser: true,
    bio: tracks.length ? 'SoundCloud Creator' : '',
    monthlyListeners: 'SoundCloud Creator',
    playcount: tracks.length ? `${tracks.length} tracks` : '',
    headerImage: image,
    avatarImage: image,
    tags: ['SoundCloud'],
    popularTracks: tracks,
    ...(tracks.length ? { userTracks: tracks, likedTracks: [], repostTracks: [] } : {}),
  };
}

export async function trySoundCloudCreator(name: string) {
  try {
    const page = await SoundCloudService.getFullUserPage(name);
    if (page && (page.tracksCount > 0 || page.popularTracks?.length || page.userTracks?.length || page.likedTracks?.length)) {
      log.info('Resolved artist as SoundCloud creator', { username: name });
      return page;
    }
  } catch (error) { log.debug('SoundCloud creator lookup failed', error); }
  return null;
}

export async function searchSoundCloudArtistTracks(name: string) {
  if (!isTauriEnvironment()) return [];
  return TauriBackendService.searchSoundCloudTracks(name).catch((error) => {
    log.debug('SoundCloud artist track search failed', error);
    return [];
  });
}
