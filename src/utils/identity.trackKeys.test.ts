import { describe, expect, it } from 'bun:test';
import {
  isTrackLiked,
  likedNameKey,
  playbackTrackKey,
  recommendationTrackId,
  trackNameKey,
} from './identity';
import { isLegacyDemoFollow, isLegacyDemoTrack, mentionsLegacyDemoArtist } from './legacyDemoData';

describe('track keys', () => {
  it('trackNameKey trims and lowercases artist:::title', () => {
    expect(trackNameKey({ t: ' Song ', a: 'ARTIST ' })).toBe('artist:::song');
  });

  it('playbackTrackKey prefers the id', () => {
    expect(playbackTrackKey({ id: 'yt_abc', t: 'Song', a: 'Artist' })).toBe('yt_abc');
    expect(playbackTrackKey({ t: 'Song', a: 'Artist' })).toBe('artist:::song');
  });

  it('recommendationTrackId keeps the stored format (lowercased, not trimmed)', () => {
    expect(recommendationTrackId({ id: 'sp_1', t: 'Song', a: 'Artist' })).toBe('sp_1');
    expect(recommendationTrackId({ t: ' Song', a: 'Artist' })).toBe('artist::: song');
  });
});

describe('isTrackLiked', () => {
  const liked = new Set<string>(['sp_1', likedNameKey({ t: 'Song', a: 'Artist' })]);

  it('matches by id', () => {
    expect(isTrackLiked(liked, { id: 'sp_1', t: 'Other', a: 'Other' })).toBe(true);
  });

  it('matches an id-less track by title and artist, like toggleLike', () => {
    expect(isTrackLiked(liked, { t: 'song', a: 'ARTIST' })).toBe(true);
  });

  it('is false for other tracks and for null', () => {
    expect(isTrackLiked(liked, { t: 'Song', a: 'Someone else' })).toBe(false);
    expect(isTrackLiked(liked, null)).toBe(false);
  });
});

describe('legacy demo data', () => {
  it('recognises the old mock artists only', () => {
    expect(isLegacyDemoTrack({ a: 'Fleet Junction' })).toBe(true);
    expect(isLegacyDemoTrack({ a: 'Fairuz' })).toBe(false);
    expect(isLegacyDemoTrack(null)).toBe(false);
    expect(isLegacyDemoFollow('Tempo Palace')).toBe(true);
    expect(isLegacyDemoFollow('Fairuz')).toBe(false);
    expect(mentionsLegacyDemoArtist('Marnie Cole · Weekend Rewind Mix')).toBe(true);
    expect(mentionsLegacyDemoArtist(undefined)).toBe(false);
  });
});
