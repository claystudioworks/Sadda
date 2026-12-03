import type { ArtistPageData, ArtistTarget } from '../../types';
import { isLegitArtist } from '../../utils/artistFilter';
import { CACHE_TTL } from '../../utils/dataCache';
import { persistedQueryOptions, queryClient } from '../queryClient';
import { extractYtChannelId, getArtistKey } from '../../utils/identity';
import { createLogger } from '../../utils/logger';
import { isTauriEnvironment } from '../../utils/tauriBackend';
import { fetchFallbackArtistPage } from './artist/fallbackPage';
import { fetchAppleArtistPage, fetchSpotifyArtistPage, fetchYouTubeArtistPage } from './artist/nativePages';
import { emptyArtistPage } from './artist/pageData';
import { fetchSoundCloudArtistPage, isSoundCloudArtistTarget } from './artist/soundcloud';

export { fetchRealArtistBio, resolveHighResArtistImage, getCatalogArtistBio } from './artist/metadata';
export { getCatalogArtistAlbums } from './artist/catalogAlbums';
export { artistIdentityMatches } from './artist/pageData';

const log = createLogger('Catalog');

export function artistPageQuery(input: string | ArtistTarget) {
  const target = typeof input === 'string' ? { name: input } : input;
  const name = (target.name || '').trim();
  const id = target.id?.trim();
  const key = getArtistKey(target);
  return persistedQueryOptions(['catalog', 'artist', key], `sadda_full_artist_page_v2_${key}`,
    async () => name || id ? resolveArtistPage(target, name, id)
      : { ...emptyArtistPage('Unknown Artist'), monthlyListeners: '0 monthly listeners', playcount: '0' },
    { staleTime: CACHE_TTL.CATALOG_METADATA, isComplete: (page) => !!page?.name && !!page.popularTracks?.length });
}

export function fetchFullArtistPageData(input: string | ArtistTarget): Promise<ArtistPageData> {
  return queryClient.fetchQuery(artistPageQuery(input));
}

async function resolveArtistPage(target: ArtistTarget, name: string, id?: string): Promise<ArtistPageData> {
  const avatar = target.avatar || target.image || '';
  const desktop = isTauriEnvironment();
  if (desktop && id?.startsWith('apple_artist_')) {
    const page = await fetchAppleArtistPage(id, name, avatar).catch((error) => {
      log.warn('Apple Music artist lookup failed', error);
      return null;
    });
    if (page) return page;
  }

  // An explicit creator lookup must not fall through to an unrelated music artist.
  if (isSoundCloudArtistTarget(target, name, id)) return fetchSoundCloudArtistPage(id || name, avatar);

  if (desktop) {
    const channelId = extractYtChannelId(id);
    const validName = isLegitArtist(name);
    // An exact YouTube channel takes priority over a Spotify name search.
    if (!channelId && (id?.startsWith('sp_') || target.source === 'spotify' || validName)) {
      const page = await fetchSpotifyArtistPage(name, id, avatar).catch((error) => {
        log.debug('Spotify artist lookup failed', error);
        return null;
      });
      if (page) return page;
    }
    if (validName) {
      const page = await fetchYouTubeArtistPage(name, channelId, avatar).catch((error) => {
        log.warn('YouTube Music artist lookup failed', error);
        return null;
      });
      if (page) return page;
    }
  }
  return fetchFallbackArtistPage(name, avatar);
}
