import { formatDurationSec } from '../../../lib/format';
import type { Track } from '../../../types';
import { cleanAlbumName } from '../../../utils/albumName';
import { platformTrackId } from '../../../utils/trackIds';
import { extractLastFmImage, normalizeSearchKey, type DeezerApiTrack } from '../core';
import type { LastFmTrack } from './metadata';

const trackKey = (title: string) => title.trim().toLowerCase();
const duration = (value: unknown) => {
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
};

export function buildPopularArtistTracks(artist: string, image: string, lastFm: LastFmTrack[], deezer: DeezerApiTrack[]): Track[] {
  const tracks: Track[] = [];
  const seen = new Set<string>();
  const artistKey = normalizeSearchKey(artist);
  const deezerMedia = new Map<string, DeezerApiTrack>();
  for (const track of deezer) if (track?.title) deezerMedia.set(trackKey(track.title), track);
  const cover = (track?: DeezerApiTrack) => track?.album?.cover_xl || track?.album?.cover_big || track?.album?.cover_medium || image;
  const add = (track: Track) => {
    const key = trackKey(track.t);
    if (!key || seen.has(key)) return;
    seen.add(key);
    tracks.push(track);
  };

  // Last.fm provides the ranking and play counts; Deezer fills in the media metadata.
  lastFm.slice(0, 20).forEach((track, index) => {
    const title = track?.name?.trim();
    if (!title) return;
    const media = deezerMedia.get(trackKey(title));
    const durationSec = duration(track.duration || (typeof media?.duration === 'number' ? media.duration : undefined));
    const count = Number(track.playcount);
    add({
      id: `lfm_top_${artistKey}_${index}`, t: title, a: track.artist?.name || artist,
      album: cleanAlbumName(media ? media.album?.title || 'Single' : undefined),
      d: formatDurationSec(durationSec), durationSec, coverUrl: cover(media) || extractLastFmImage(track.image),
      playedAt: count > 0 ? `${count.toLocaleString()} plays` : undefined,
    });
  });
  if (tracks.length < 5) {
    deezer.forEach((track, index) => {
      const title = track?.title?.trim();
      if (!title) return;
      const durationSec = duration(track.duration);
      add({
        id: platformTrackId('dz', track.id) ?? `lfm_top_${artistKey}_${index}`, t: title, a: track.artist?.name || artist,
        album: cleanAlbumName(track.album?.title), d: formatDurationSec(durationSec), durationSec, coverUrl: cover(track),
      });
    });
  }
  return tracks;
}
