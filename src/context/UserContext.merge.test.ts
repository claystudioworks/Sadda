import { describe, expect, it } from 'bun:test';
import { mergeSessionUser } from './UserContext';
import type { UserProfile } from '../types';

// Guard: TOKEN_REFRESHED with an identical session must not create a new
// user object (every useUser consumer would re-render for nothing).
function base(): UserProfile {
  return {
    id: 'u1',
    username: 'sam',
    displayName: 'Sam',
    email: 'sam@x.com',
    avatar: 'https://img.test/a.png',
    bio: '',
    genres: [],
    followedArtists: [],
    lastfmConnected: false,
    lastfmUsername: null,
    lastfmSessionKey: null,
    spotifyConnected: false,
    spotifyUsername: null,
    soundcloudConnected: false,
    soundcloudUsername: null,
    onboarded: true,
    isAuthenticated: true,
    stats: { totalPlays: 0, followingCount: 0, followersCount: 0, streak: 0 },
    recentActivity: [],
  };
}

describe('mergeSessionUser (auth render storm guard)', () => {
  it('returns the same reference when identity is unchanged', () => {
    const prev = base();
    const next = mergeSessionUser(prev, {
      id: 'u1',
      email: 'sam@x.com',
      user_metadata: { username: 'sam', displayName: 'Sam', avatar: 'https://img.test/a.png' },
    });
    expect(next).toBe(prev);
  });

  it('adopts new identity fields, preserving local-only state from a fresh profile', () => {
    const prev = { ...base(), id: 'user_default', isAuthenticated: false, genres: ['jazz'] as string[] };
    const next = mergeSessionUser(prev, {
      id: 'u2',
      email: 'new@x.com',
      user_metadata: { username: 'newu' },
    });
    expect(next).not.toBe(prev);
    expect(next.id).toBe('u2');
    expect(next.username).toBe('newu');
    expect(next.isAuthenticated).toBe(true);
    expect(next.genres).toEqual(['jazz']);
    expect(next.avatar).toBe(prev.avatar);
  });

  it("does not carry one account's local state into a different account", () => {
    const prev = { ...base(), genres: ['jazz'] as string[] };
    const next = mergeSessionUser(prev, {
      id: 'u3',
      email: 'other@x.com',
      user_metadata: { username: 'other' },
    });
    expect(next.id).toBe('u3');
    expect(next.genres).toEqual([]);
    expect(next.avatar).toBe('');
  });
});
