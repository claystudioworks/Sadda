/** Sadda catalog track — split out of services/catalogService.ts. */
import {
  Track, ArtistPageData, ArtistAlbumItem, ArtistPlaylistInfo, AlbumPageData, ArtistTarget, AlbumTarget, SoundCloudComment,
} from '../../types';
import { createLogger } from '../../utils/logger';
import { localStorageLru } from '../../lib/lruCache';
import { TauriBackendService, isTauriEnvironment } from '../../utils/tauriBackend';
import { SoundCloudService, SCRawListItem } from '../soundcloudService';
import { isLegitArtist, isArtistStrictMatch, isLegitArtistAlbum } from '../../utils/artistFilter';
import { normalizeArabicText } from '../../utils/artistResolver';
import { getArtistKey, getAlbumKey } from '../../utils/identity';
import { searchCircuitBreaker } from '../../utils/circuitBreaker';
import { CACHE_TTL } from '../../utils/dataCache';
import type { TrackPageData } from '../../types';
import { playbackTrackKey } from '../../utils/identity';
import { looksLikeLocalFile } from '../../utils/localFile';
import { accountQueryKey, persistedQueryOptions, queryClient } from '../queryClient';
import { queryOptions } from '@tanstack/react-query';
import { lfmFetchRaw } from '../lastfmClient';
import { pickSameRecording, RecordingFields } from '../../utils/recordingMatch';
import { isPlaceholderAlbum } from '../../utils/albumName';

type ITunesSongHit = { artistName?: string; trackName?: string; trackTimeMillis?: number; artworkUrl100?: string; collectionName?: string };
const itunesFields = (h: ITunesSongHit): RecordingFields => ({
  artist: h.artistName, title: h.trackName, durationSec: h.trackTimeMillis ? Math.round(h.trackTimeMillis / 1000) : undefined,
});
const deezerFields = (h: DeezerApiTrack): RecordingFields => ({
  artist: h.artist?.name, title: h.title, durationSec: Number(h.duration) || undefined,
});

const log = createLogger('Catalog');

import { fetchDeezerApiSafe, cleanText, DeezerApiTrack } from './core';
import { fetchWithTimeout, resolveHighResArtistImage, fetchFullArtistPageData } from '../catalogService';

// Keep the bounded public URL snapshot, and share provider reads through Query.
const coverLru = localStorageLru('sadda_cover_v2_', { max: 500 });

/**
 * High-resolution track cover resolver (Deezer, iTunes, Last.fm)
 */
export async function resolveTrackCover(artist: string, title: string, album?: string): Promise<string> {
  const cleanArtist = (artist || '').trim();
  const cleanTitle = (title || '').trim();
  if (!cleanArtist && !cleanTitle) return '';

  const cacheKey = `${cleanArtist.toLowerCase()}__${cleanTitle.toLowerCase()}__${(album || '').trim().toLowerCase()}`;
  try {
    const cached = coverLru.get(cacheKey);
    if (
      cached &&
      !cached.includes('unsplash') &&
      !cached.includes('placeholder') &&
      !cached.includes('2a96cbd8b46e442fc41c2b86b821562f')
    ) {
      return cached;
    }
  } catch (e) { }

  return queryClient.fetchQuery({
    queryKey: ['catalog', 'artwork', 'track', cleanArtist.toLowerCase(), cleanTitle.toLowerCase(), (album ?? '').trim().toLowerCase()],
    queryFn: () => resolveTrackCoverInner(cleanArtist, cleanTitle, cacheKey),
    staleTime: ({ state }) => state.data ? CACHE_TTL.CATALOG_METADATA : 0,
  });
}

async function resolveTrackCoverInner(cleanArtist: string, cleanTitle: string, cacheKey: string): Promise<string> {

  const query = `${cleanArtist} ${cleanTitle}`.trim();

  // 1. iTunes Track Search API (Fast, CORS-free, 600x600 high-res artwork)
  try {
    const itunesRes = await fetchWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=5`
    , undefined, 12000);
    if (itunesRes.ok) {
      const data = await itunesRes.json();
      // Only a hit that is this recording — the first hit is often a cover.
      const first = pickSameRecording({ artist: cleanArtist, title: cleanTitle }, data?.results as ITunesSongHit[], itunesFields);
      const img = first?.artworkUrl100?.replace('100x100bb', '600x600bb');
      if (img) {
        try {
          coverLru.set(cacheKey, img);
        } catch (e) { }
        return img;
      }
    }
  } catch (e) { }

  // 2. Deezer Track Search API via native Rust proxy
  try {
    const dzData = await fetchDeezerApiSafe(`/search?q=${encodeURIComponent(query)}&limit=5`);
    const first = pickSameRecording({ artist: cleanArtist, title: cleanTitle }, dzData?.data as DeezerApiTrack[], deezerFields);
    const cover = first?.album?.cover_xl || first?.album?.cover_big || first?.album?.cover_medium;
    if (cover && !cover.includes('default-cover')) {
      try {
        coverLru.set(cacheKey, cover);
      } catch (e) { }
      return cover;
    }
  } catch (e) { }

  // 3. Last.fm track.getInfo API
  try {
    const lfmData = await lfmFetchRaw('track.getInfo', { artist: cleanArtist, track: cleanTitle }, { timeoutMs: 12000 });
    const albumImages = lfmData?.track?.album?.image;
    if (Array.isArray(albumImages) && albumImages.length > 0) {
      const lastImg = albumImages[albumImages.length - 1]?.['#text'];
      if (
        lastImg &&
        !lastImg.includes('2a96cbd8b46e442fc41c2b86b821562f') &&
        !lastImg.includes('default_avatar')
      ) {
        try {
          coverLru.set(cacheKey, lastImg);
        } catch (e) { }
        return lastImg;
      }
    }
  } catch (e) { }

  // 4. Fallback: resolve artist portrait if track cover not found
  if (cleanArtist) {
    const artistImg = await resolveHighResArtistImage(cleanArtist);
    if (artistImg) {
      try {
        coverLru.set(cacheKey, artistImg);
      } catch (e) { }
      return artistImg;
    }
  }

  return '';
}

/**
 * Resolves full metadata (cover artwork and authentic album name) for a track via iTunes / Deezer / Last.fm
 */
export async function resolveTrackMetadata(
  artistName: string,
  titleName: string,
  _existingAlbum?: string,
  durationSec?: number,
): Promise<{ coverUrl?: string; album?: string }> {
  const cleanArtist = (artistName || '').trim();
  const cleanTitle = (titleName || '').trim();
  if (!cleanArtist || !cleanTitle) return {};
  const want: RecordingFields = { artist: cleanArtist, title: cleanTitle, durationSec };

  const query = `${cleanArtist} ${cleanTitle}`.trim();

  // 1. iTunes Track Search API (Fast, CORS-free, 600x600 high-res artwork + exact album name)
  try {
    const itunesRes = await fetchWithTimeout(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=5`
    , undefined, 12000);
    if (itunesRes.ok) {
      const data = await itunesRes.json();
      const first = pickSameRecording(want, data?.results as ITunesSongHit[], itunesFields);
      const img = first?.artworkUrl100?.replace('100x100bb', '600x600bb');
      const album = first?.collectionName;
      if (img || album) {
        return { coverUrl: img, album };
      }
    }
  } catch (e) { }

  // 2. Deezer Track Search API via native Rust proxy
  try {
    const dzData = await fetchDeezerApiSafe(`/search?q=${encodeURIComponent(query)}&limit=5`);
    const first = pickSameRecording(want, dzData?.data as DeezerApiTrack[], deezerFields);
    const cover = first?.album?.cover_xl || first?.album?.cover_big || first?.album?.cover_medium;
    const album = first?.album?.title;
    if (cover || album) {
      return {
        coverUrl: cover && !cover.includes('default-cover') ? cover : undefined,
        album: album || undefined,
      };
    }
  } catch (e) { }

  // 3. Last.fm track.getInfo API
  try {
    const lfmData = await lfmFetchRaw('track.getInfo', { artist: cleanArtist, track: cleanTitle }, { timeoutMs: 12000 });
    const albumTitle = lfmData?.track?.album?.title;
    const albumImages = lfmData?.track?.album?.image;
    let cover: string | undefined = undefined;
    if (Array.isArray(albumImages) && albumImages.length > 0) {
      const lastImg = albumImages[albumImages.length - 1]?.['#text'];
      if (
        lastImg &&
        !lastImg.includes('2a96cbd8b46e442fc41c2b86b821562f') &&
        !lastImg.includes('default_avatar')
      ) {
        cover = lastImg;
      }
    }
    if (cover || albumTitle) {
      return { coverUrl: cover, album: albumTitle };
    }
  } catch (e) { }

  return {};
}

/**
 * Automatically enriches a list of tracks with official individual high-resolution album artwork and authentic album names.
 * Actively resolves unique album artwork and album metadata for each track in parallel via iTunes / Deezer / Last.fm.
 */
export async function enrichTracksWithArtwork(tracks: Track[], fallbackCover?: string): Promise<Track[]> {
  if (!tracks || tracks.length === 0) return [];

  const results = await Promise.allSettled(
    tracks.map(async (tr) => {
      // If the track already has a unique individual cover that is not the generic fallback cover or a placeholder:
      const hasRealCover =
        tr.coverUrl &&
        tr.coverUrl !== fallbackCover &&
        !tr.coverUrl.includes('placeholder') &&
        !tr.coverUrl.includes('2a96cbd8b46e442fc41c2b86b821562f') &&
        !tr.coverUrl.includes('unsplash');

      const hasRealAlbum = !isPlaceholderAlbum(tr.album);

      if (hasRealCover && hasRealAlbum) {
        return tr;
      }

      const meta = await resolveTrackMetadata(tr.a, tr.t, tr.album, tr.durationSec);
      return {
        ...tr,
        coverUrl: (hasRealCover ? tr.coverUrl : undefined) || meta.coverUrl || fallbackCover || tr.coverUrl || '',
        // Never keep a placeholder as the album: unknown stays undefined.
        album: (hasRealAlbum ? tr.album : undefined) || meta.album || undefined,
      };
    })
  );

  return results.map((res, i) =>
    res.status === 'fulfilled'
      ? res.value
      : {
        ...tracks[i],
        coverUrl: fallbackCover || tracks[i].coverUrl || '',
      }
  );
}

/**
 * Resolves full-fidelity Track Page Data supporting 2 variations:
 * 1. SoundCloud Track Variation (Waveforms, listener metrics, comments, reposts, SoundCloud related tracks)
 * 2. Universal Music Track Variation (Spotify/YouTube/Deezer/iTunes/Local - Last.fm stats, wiki story, synced lyrics, Deezer HD audio metadata, label, copyright, "More by Artist")
 */
function parseTags(tagString?: string): string[] {
  if (!tagString || typeof tagString !== 'string') return [];
  const matches = tagString.match(/"[^"]+"|[^\s]+/g) || [];
  return matches
    .map((t) => t.replace(/^"|"$/g, '').trim())
    .filter((t) => t && t.length > 1 && !t.startsWith('soundcloud:'));
}

export function trackPageQuery(track: Track, account = 'local') {
  const key = [playbackTrackKey(track), track.a, track.t, track.album] as const;
  const isPrivate = track.isUserEdited || ['subsonic', 'local'].includes(track.sourcePlatform ?? '') ||
    [track.id, track.audioUrl, track.coverUrl].some(ref => ref &&
      (/^(sub_|local_|file:|blob:|asset:|https?:\/\/asset\.localhost)/.test(ref) || looksLikeLocalFile(ref)));
  if (isPrivate) {
    return queryOptions<TrackPageData>({
      queryKey: accountQueryKey(account, 'catalog', 'track', ...key),
      queryFn: () => resolveFullTrackPageData(track),
    });
  }
  return persistedQueryOptions(['catalog', 'track', ...key], `sadda_full_track_page_v2_${JSON.stringify(key)}`,
    () => resolveFullTrackPageData(track), {
      staleTime: CACHE_TTL.CATALOG_METADATA,
      isComplete: (page) => !!page?.title && !!page.artist,
    });
}

export function fetchFullTrackPageData(track: Track): Promise<TrackPageData> {
  return queryClient.fetchQuery(trackPageQuery(track));
}

async function resolveFullTrackPageData(track: Track): Promise<TrackPageData> {
  const cleanTitle = (track.t || '').trim();
  const cleanArtist = (track.a || '').trim();

  const isSoundCloud = Boolean(
    track.id?.startsWith('sc_') ||
    track.id?.startsWith('soundcloud_') ||
    track.audioUrl?.includes('soundcloud.com') ||
    track.audioUrl?.includes('sndcdn.com')
  );

  // Variation 1: SoundCloud Track
  if (isSoundCloud) {
    let scDetails: {
      track?: {
        playback_count?: number;
        likes_count?: number;
        favoritings_count?: number;
        reposts_count?: number;
        comment_count?: number;
        description?: string;
        tag_list?: string;
        waveform_url?: string;
      };
      comments?: { collection?: SoundCloudComment[] } | SoundCloudComment[];
      waveform?: { samples?: number[] } | number[];
      related?: { collection?: SCRawListItem[] } | SCRawListItem[];
      relatedTracks?: SCRawListItem[];
    } | null = null;
    const trackId = track.id || track.t;

    if (isTauriEnvironment()) {
      try {
        scDetails = await TauriBackendService.getSoundCloudTrackDetails(trackId);
      } catch { }
    }
    if (!scDetails) {
      try {
        scDetails = await SoundCloudService.getTrackDetailsWeb(trackId);
      } catch { }
    }

    const raw = scDetails?.track || {};
    const commentsSrc = scDetails?.comments;
    const commentsRaw: SoundCloudComment[] = Array.isArray(commentsSrc) ? commentsSrc : (commentsSrc?.collection ?? []);
    const comments = commentsRaw.map((c: SoundCloudComment) => ({
      id: c.id,
      body: c.body,
      timestamp: c.timestamp,
      user: {
        id: c.user?.id,
        username: c.user?.username || 'Listener',
        avatar_url: (c.user?.avatar_url || '').replace('-large', '-t500x500'),
      },
    }));

    const relatedSrc = scDetails?.related;
    const rawRelated = Array.isArray(relatedSrc)
      ? relatedSrc
      : (relatedSrc?.collection ?? (Array.isArray(scDetails?.relatedTracks) ? scDetails.relatedTracks : []));
    let relatedTracks = SoundCloudService.parseRawTracks(Array.isArray(rawRelated) ? rawRelated : []);

    // Fallback: If no related tracks returned by endpoint, search SoundCloud for tracks by same uploader or title
    if (relatedTracks.length === 0 && isTauriEnvironment()) {
      try {
        const queryTerm = track.uploaderName || track.a;
        if (queryTerm) {
          const fallbackSearched = await TauriBackendService.searchSoundCloudTracks(queryTerm);
          if (fallbackSearched && fallbackSearched.length > 0) {
            relatedTracks = fallbackSearched.filter((t) => t.id !== track.id).slice(0, 10);
          }
        }
      } catch { }
    }

    const waveformSrc = scDetails?.waveform;
    const waveform = Array.isArray(waveformSrc) ? waveformSrc : waveformSrc?.samples;

    const soundcloudData = {
      playbackCount: raw.playback_count,
      likesCount: raw.likes_count || raw.favoritings_count,
      repostsCount: raw.reposts_count,
      commentCount: raw.comment_count !== undefined ? raw.comment_count : comments.length,
      description: raw.description,
      tagList: raw.tag_list,
      comments,
      waveform,
      relatedTracks,
    };

    const fullData: TrackPageData = {
      id: track.id,
      title: track.t,
      artist: track.a,
      album: track.album || 'SoundCloud Single',
      coverUrl: track.coverUrl,
      duration: track.d || undefined,
      durationSec: track.durationSec,
      source: 'soundcloud',
      tags: parseTags(raw.tag_list),
      summary: raw.description,
      playcount: raw.playback_count,
      listeners: raw.likes_count || raw.favoritings_count,
      soundcloud: soundcloudData,
      scSpecific: soundcloudData,
    };

    return fullData;
  }

  // Variation 2: Universal Track (Spotify, YouTube Music, Deezer, iTunes, Local)
  // Query multi-source engines in parallel exactly like fetchFullAlbumPageData
  const [
    lfmTrackRes,
    deezerTrackRes,
    itunesSongRes,
    artistImageRes,
    lyricsRes,
    artistDataRes,
  ] = await Promise.allSettled([
    lfmFetchRaw('track.getInfo', { artist: cleanArtist, track: cleanTitle }),
    fetchDeezerApiSafe(`/search/track?q=artist:"${encodeURIComponent(cleanArtist)}" track:"${encodeURIComponent(cleanTitle)}"&limit=5`),
    fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanArtist + ' ' + cleanTitle)}&entity=song&limit=5`),
    resolveHighResArtistImage(cleanArtist),
    TauriBackendService.fetchLyrics(track),
    fetchFullArtistPageData(cleanArtist),
  ]);

  let playcount: number | undefined = undefined;
  let listeners: number | undefined = undefined;
  let summary: string | undefined = undefined;
  let tags: string[] = [];
  let coverUrl = track.coverUrl || '';
  let releaseDate: string | undefined = track.dateAdded || undefined;
  let releaseYear: string | undefined = undefined;
  let bpm: number | undefined = undefined;
  let rank: number | undefined = undefined;
  let label: string | undefined = undefined;
  let copyright: string | undefined = undefined;
  let genre = track.album || 'Music';
  let album = track.album;

  // Process Last.fm Track Data
  if (lfmTrackRes.status === 'fulfilled' && lfmTrackRes.value) {
    try {
      const data = lfmTrackRes.value;
      if (data?.track) {
        if (data.track.playcount) playcount = Number(data.track.playcount);
        if (data.track.listeners) listeners = Number(data.track.listeners);
        if (data.track.wiki?.summary || data.track.wiki?.content) {
          summary = cleanText(data.track.wiki.summary || data.track.wiki.content);
        }
        if (data.track.toptags?.tag && Array.isArray(data.track.toptags.tag)) {
          tags = data.track.toptags.tag.map((t: { name?: string }) => t.name).filter(Boolean);
        }
        if (data.track.album?.title && !album) {
          album = data.track.album.title;
        }
      }
    } catch { }
  }

  // Process Deezer Track Data
  if (deezerTrackRes.status === 'fulfilled' && deezerTrackRes.value) {
    try {
      const data = deezerTrackRes.value;
      if (data?.data && Array.isArray(data.data) && data.data.length > 0) {
        const first = data.data.find((t: DeezerApiTrack) =>
          t.title?.toLowerCase() === cleanTitle.toLowerCase()
        ) || data.data[0];

        if (first) {
          const hdCover = first.album?.cover_xl || first.album?.cover_big;
          if (hdCover && (!coverUrl || coverUrl.includes('unsplash') || coverUrl.includes('placeholder'))) {
            coverUrl = hdCover;
          }
          if (first.album?.title && (!album || album === 'Single')) {
            album = first.album.title;
          }
          if (first.bpm && first.bpm > 0) bpm = first.bpm;
          if (first.rank) rank = first.rank;
          if (first.album?.release_date) {
            releaseDate = first.album.release_date;
            releaseYear = first.album.release_date.substring(0, 4);
          }
        }
      }
    } catch { }
  }

  // Process iTunes Song Data
  if (itunesSongRes.status === 'fulfilled' && itunesSongRes.value?.ok) {
    try {
      const data = await itunesSongRes.value.json();
      if (data?.results && Array.isArray(data.results) && data.results.length > 0) {
        const first = data.results.find((s: { trackName?: string; artworkUrl100?: string; collectionName?: string; primaryGenreName?: string; releaseDate?: string; collectionCensoredName?: string }) =>
          s.trackName?.toLowerCase() === cleanTitle.toLowerCase()
        ) || data.results[0];

        if (first) {
          const hdCover = first.artworkUrl100?.replace('100x100bb', '1000x1000bb');
          if (hdCover && (!coverUrl || coverUrl.includes('unsplash'))) {
            coverUrl = hdCover;
          }
          if (first.collectionName && (!album || album === 'Single')) {
            album = first.collectionName;
          }
          if (first.primaryGenreName) genre = first.primaryGenreName;
          if (first.releaseDate) {
            releaseDate = first.releaseDate.substring(0, 10);
            releaseYear = first.releaseDate.substring(0, 4);
          }
          if (first.collectionCensoredName) {
            label = first.collectionCensoredName;
          }
        }
      }
    } catch { }
  }

  const yearMatch = releaseDate?.match(/\b(19\d\d|20\d\d)\b/);
  if (yearMatch) {
    releaseYear = yearMatch[1];
  }
  copyright = releaseYear ? `© ${releaseYear} ${cleanArtist}` : undefined;

  const artistAvatar = artistImageRes.status === 'fulfilled' ? artistImageRes.value : '';
  const lyricsData = lyricsRes.status === 'fulfilled' ? lyricsRes.value : null;
  const artistData = artistDataRes.status === 'fulfilled' ? artistDataRes.value : null;

  const moreByArtist = (artistData?.popularTracks || [])
    .filter((t) => t.t.toLowerCase() !== cleanTitle.toLowerCase())
    .slice(0, 10);

  const fullData: TrackPageData = {
    id: track.id,
    title: cleanTitle,
    artist: cleanArtist,
    album: album || undefined,
    coverUrl,
    artistAvatar: artistAvatar || artistData?.avatarImage,
    duration: track.d || undefined,
    durationSec: track.durationSec,
    releaseDate,
    releaseYear,
    playcount,
    listeners,
    bpm,
    rank,
    label,
    copyright,
    genre,
    summary,
    tags: tags.length > 0 ? tags : (genre ? [genre] : []),
    lyrics: lyricsData ? {
      plainLyrics: lyricsData.plainLyrics || undefined,
      syncedLyrics: lyricsData.syncedLyrics?.map((l: { time?: number; time_sec?: number; text?: string; line?: string }) => ({ time: l.time ?? l.time_sec ?? 0, text: l.text ?? l.line ?? '' })) || undefined,
    } : undefined,
    moreByArtist,
    source: 'generic',
  };

  return fullData;
}
