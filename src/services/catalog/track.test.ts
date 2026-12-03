import { describe, expect, it } from 'bun:test';
import type { Track } from '../../types';
import { trackPageQuery } from './track';

const track: Track = { id: 'yt_video', t: 'Song', a: 'Artist' };

describe('track page queries', () => {
  it('shares public catalog data across app accounts', () => {
    const options = trackPageQuery(track, 'one');
    expect(options.queryKey).toEqual(trackPageQuery(track, 'two').queryKey);
    expect(options.meta?.snapshotKey).toBeDefined();
  });

  it('keeps edited, self-hosted and local tracks out of public snapshots', () => {
    const privateTracks = [
      { ...track, isUserEdited: true },
      { ...track, id: 'sub_track' },
      { ...track, audioUrl: '/home/user/music/file.flac' },
      { ...track, coverUrl: 'http://asset.localhost/artwork' },
    ];
    for (const privateTrack of privateTracks) {
      const options = trackPageQuery(privateTrack, 'one');
      expect(options.queryKey.slice(0, 3)).toEqual(['account', 'one', 'catalog']);
      expect(options.queryKey).not.toEqual(trackPageQuery(privateTrack, 'two').queryKey);
      expect(options.meta?.snapshotKey).toBeUndefined();
    }
  });
});
