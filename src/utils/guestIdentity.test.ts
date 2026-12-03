import { describe, expect, it } from 'bun:test';
import { makeGuestIdentity, isPlaceholderGuest, glassAvatar } from './guestIdentity';

describe('makeGuestIdentity', () => {
  it('builds a two-word display name and a matching lowercase handle', () => {
    const id = makeGuestIdentity(() => 0);
    expect(id.displayName).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    expect(id.username).toBe(id.displayName.toLowerCase().replace(' ', '-'));
  });

  it('gives different guests different names and avatars', () => {
    const a = makeGuestIdentity(() => 0.01);
    const b = makeGuestIdentity(() => 0.99);
    expect(a.displayName).not.toBe(b.displayName);
    expect(a.avatar).not.toBe(b.avatar);
  });

  it('draws the avatar as an inline svg data URI (no network)', () => {
    const { avatar } = makeGuestIdentity(() => 0.5);
    expect(avatar.startsWith('data:image/svg+xml')).toBe(true);
    expect(avatar).not.toMatch(/^https?:/);
  });
});

describe('glassAvatar', () => {
  it('is stable for a seed and differs between seeds', () => {
    expect(glassAvatar('Opal Tiger#a')).toBe(glassAvatar('Opal Tiger#a'));
    expect(glassAvatar('Opal Tiger#a')).not.toBe(glassAvatar('Opal Tiger#b'));
  });
});

describe('isPlaceholderGuest', () => {
  it('flags the old shared "guest" profile so it can be upgraded', () => {
    expect(isPlaceholderGuest({ guest: true, username: 'guest', displayName: 'Guest' })).toBe(true);
  });

  it('leaves a guest who picked their own name alone', () => {
    expect(isPlaceholderGuest({ guest: true, username: 'mira', displayName: 'Mira' })).toBe(false);
  });

  it('never touches signed-in accounts', () => {
    expect(isPlaceholderGuest({ guest: false, username: 'guest', displayName: 'Guest' })).toBe(false);
  });
});
