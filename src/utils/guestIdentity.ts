/**
 * A unique local identity for guests: every install gets its own two-word
 * name ("Velvet Otter") and a generated avatar, instead of everyone being
 * "guest" with the same initial. Everything is local — the avatar is an
 * inline SVG, nothing is fetched.
 */
import { Avatar, Style } from '@dicebear/core';
import glassDefinition from '@dicebear/styles/glass.json';

const ADJECTIVES = [
  'Amber', 'Brave', 'Cosmic', 'Dusky', 'Electric', 'Fuzzy', 'Golden', 'Hazy',
  'Indigo', 'Jolly', 'Lunar', 'Mellow', 'Neon', 'Opal', 'Quiet', 'Rusty',
  'Silver', 'Sunny', 'Tidal', 'Velvet', 'Wild', 'Lucky', 'Misty', 'Crimson',
];

const ANIMALS = [
  'Otter', 'Falcon', 'Lynx', 'Panda', 'Heron', 'Fox', 'Koala', 'Raven',
  'Gecko', 'Bison', 'Owl', 'Tiger', 'Whale', 'Badger', 'Moth', 'Wolf',
  'Finch', 'Hare', 'Seal', 'Crane', 'Llama', 'Robin', 'Yak', 'Orca',
];

export interface GuestIdentity {
  displayName: string;
  username: string;
  avatar: string;
}

function pick<T>(list: readonly T[], rand: () => number): T {
  return list[Math.min(list.length - 1, Math.floor(rand() * list.length))];
}

const glassStyle = new Style(glassDefinition);

/**
 * DiceBear "Glass" avatar (CC0 1.0, https://www.dicebear.com/styles/glass/),
 * rendered locally: the HTTP API is never called, so it works offline and in
 * regions where the API is blocked.
 */
export function glassAvatar(seed: string): string {
  return new Avatar(glassStyle, { seed }).toDataUri();
}

export function makeGuestIdentity(rand: () => number = Math.random): GuestIdentity {
  const displayName = `${pick(ADJECTIVES, rand)} ${pick(ANIMALS, rand)}`;
  // Salt the seed so two "Opal Tiger"s still get different avatars.
  const salt = Math.floor(rand() * 0xffffffff).toString(36);
  return {
    displayName,
    username: displayName.toLowerCase().replace(' ', '-'),
    avatar: glassAvatar(`${displayName}#${salt}`),
  };
}

/** The old shared placeholder ("guest" / "Guest") that every install used to get. */
export function isPlaceholderGuest(p: { guest?: boolean; username?: string; displayName?: string }): boolean {
  return Boolean(p.guest) && p.username === 'guest' && (p.displayName === 'Guest' || !p.displayName);
}
