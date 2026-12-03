/**
 * sonoraHome.ts — TypeScript port of `sonora/crates/state/src/home.rs`.
 *
 * The feed state machine, the library mix, the quick-picks merge, the retry
 * schedule and the visible-gating rules are ported one-for-one. Only the
 * sources changed: Sonora asks a music provider for lots (`client.home_paged()`),
 * Sadda has no home provider, so a "lot" is built from the services the old
 * home sections already used (Daily Mixes, Top Mixes, Recommended Stations,
 * Favorite Artists, Albums Featuring Likes), recently played tracks and the
 * existing playlists.
 *
 * Adaptation decisions, kept explicit so the port stays honest:
 *  - Rust's `GenreItem` enum becomes a `Track | Playlist` union (the two card
 *    shapes sadda already renders). Albums, artists, mixes and stations become
 *    playlist-shaped cards and are registered in a module-level action map;
 *    `resolveSonoraAction` turns one back into `openMix` / `openStation` /
 *    `inspectArtist` / `openAlbum`, so HomeSection keeps every existing click
 *    behaviour without inventing a new card language.
 *  - Sadda's `Track` has no `playable` flag: an id plus a non-blank title
 *    counts as playable in `mixedTracks` (streams resolve lazily at play time).
 *  - `fastrand::Rng::with_seed` is `mulberry32`, seeded once per page mount.
 *  - Blank playlist titles are named locally (`nameHomePlaylists`) instead of
 *    over the provider's `name_home_playlists` RPC, since no provider write
 *    API exists in Sadda services.
 */

import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';

import type { DailyMixData, Playlist, Track } from '../types';
import type { TopMix } from './recommendation/aggregationService';
import { generateTopMixes } from './recommendation/aggregationService';
import type { RecommendedStation } from './recommendationEngine';
import { generateRecommendedStations } from './recommendationEngine';
import type { FavoriteArtist } from './favoriteArtists';
import { getFavoriteArtists } from './favoriteArtists';
import type { AlbumsFeaturingResult } from './recommendation/contentBasedService';
import { getAlbumsFeaturingLikes } from './recommendation/contentBasedService';
import { TauriBackendService } from '../utils/tauriBackend';
import { fetchLfmRecentTracks, fetchLfmTopArtists } from './lastfmService';
import { extractRealArtistAndTitle, isLegitArtist, looksLikePlatformId } from '../utils/artistFilter';
import { accountQueryKey, queryClient } from './queryClient';
import { queryOptions } from '@tanstack/react-query';
import { CACHE_TTL } from '../utils/dataCache';
import { createLogger } from '../utils/logger';
import { MIX_GRADIENTS } from '../utils/mixTones';

const log = createLogger('SonoraHome');

export const GROUP_SIZE = 10;
export const LIMIT = GROUP_SIZE * 3;

/**
 * How long to wait before asking for the feed again after nothing of it arrived, per try;
 * a provider that answers 503 for a moment is usually back by the second one.
 */
export const RETRIES = [3_000, 10_000, 30_000] as const;

/**
 * How many rows Quick picks holds at most: the provider's own recent items first, then its
 * picks up to here.
 */
export const PICKS_LIMIT = 30;

/**
 * How many of the provider's recent items lead Quick picks at most, whatever the provider
 * lists.
 */
export const RECENT_LIMIT = 10;

/**
 * One card of a Sonora shelf, adapted from Rust's `GenreItem`: a track or a playlist-shaped
 * card. Albums, artists, mixes and stations are wrapped as playlist cards and resolved back
 * to their own action through the card registry below.
 */
export type SonoraHomeItem = Track | Playlist;

export interface SonoraSection {
  title: string;
  titleAr?: string;
  items: SonoraHomeItem[];
}

/**
 * What one lot of the feed carries. Every lot is the whole feed so far, so each one replaces
 * the last on the page (Rust's `HomeFeed`).
 */
export interface SonoraHomeFeed {
  /** What the user has been playing lately, in provider order. */
  listenAgain: Track[];
  /** The provider's own picks when one exists; absent means `mix()` fills from the library. */
  quickPicks?: Track[];
  sections: SonoraSection[];
}

/** What a shelf card does when activated; the TS counterpart of `GenreItem`'s openers. */
export type SonoraHomeAction =
  | { kind: 'track'; track: Track }
  | { kind: 'openPlaylist'; playlist: Playlist }
  | { kind: 'openMix'; mix: DailyMixData }
  | { kind: 'openStation'; station: RecommendedStation }
  | { kind: 'inspectArtist'; artist: string }
  | { kind: 'openAlbum'; album: AlbumsFeaturingResult };

const CARD_PREFIX = 'sonora:';
const cardActions = new Map<string, SonoraHomeAction>();

function registerCard(card: Playlist, action: SonoraHomeAction): Playlist {
  cardActions.set(card.id, action);
  return card;
}

/** Whether the card is a synthetic album/artist/mix/station card rather than a playlist. */
export function isSyntheticSonoraCard(id: string): boolean {
  return cardActions.has(id);
}

/** Resolves a shelf card to what activating it means (Sonora's `cards::item_card`). */
export function resolveSonoraAction(item: SonoraHomeItem): SonoraHomeAction {
  if (isTrackItem(item)) {
    return { kind: 'track', track: item };
  }
  const registered = cardActions.get(item.id);
  if (registered) {
    return registered;
  }
  return { kind: 'openPlaylist', playlist: item };
}

export function isTrackItem(item: SonoraHomeItem): item is Track {
  return (item as Track).t !== undefined && (item as Playlist).tracks === undefined;
}

// ── Library mix (mixed_tracks) ───────────────────────────────────────────────

/**
 * Stable seeded RNG — the TS stand-in for `fastrand::Rng::with_seed`. Same seed, same output.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function shuffle<T>(items: T[], random: () => number): void {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    const swap = items[i];
    items[i] = items[j];
    items[j] = swap;
  }
}

/**
 * Sadda's stand-in for `track.playable && track.id.is_some()`: a track with an id and a
 * non-blank title. Streams resolve lazily at play time, so no availability check is possible
 * up front.
 */
function isSelectable(track: Track): boolean {
  return Boolean(track && track.id && track.t && track.t.trim() !== '');
}

/** `artist_key` in home.rs: the first credited artist id, then name, then the byline. */
function artistKey(track: Track): string {
  return track.artistId || track.canonicalArtist || track.artists?.[0] || track.a || '';
}

/**
 * Port of `mixed_tracks`: GROUP_SIZE first playables, GROUP_SIZE shuffled ones, then an
 * artist-diverse fill, capped at LIMIT and shuffled once more with the seeded RNG.
 *
 * Unit-test behaviours preserved from home.rs's `#[cfg(test)]` module:
 *  1. `mixed_selection_is_stable_and_has_no_duplicates` — the same seed yields the same
 *     order, exactly LIMIT unique-id rows, and the first GROUP_SIZE playable library tracks
 *     are all present.
 *  2. `mixed_selection_excludes_unavailable_tracks` — tracks without an id or with a blank
 *     title are never selected; fewer than LIMIT playables yield only those playables.
 *  3. `mixed_selection_adds_artist_variety` — the diverse fill prefers unseen artists, so a
 *     library repeating a handful of artists still yields more than GROUP_SIZE distinct ones.
 */
export function mixedTracks(tracks: Track[], seed: number): Track[] {
  const random = mulberry32(seed);
  const selected: number[] = [];
  const recentIndices = new Set<number>();

  for (let i = 0; i < tracks.length && selected.length < GROUP_SIZE; i += 1) {
    if (isSelectable(tracks[i])) {
      selected.push(i);
      recentIndices.add(i);
    }
  }

  const remaining: number[] = [];
  for (let i = 0; i < tracks.length; i += 1) {
    if (isSelectable(tracks[i]) && !recentIndices.has(i)) {
      remaining.push(i);
    }
  }
  shuffle(remaining, random);

  const randomCount = Math.min(GROUP_SIZE, remaining.length);
  selected.push(...remaining.splice(0, randomCount));

  const artists = new Set(selected.map((index) => artistKey(tracks[index])));
  const fallback: number[] = [];
  let diverseCount = 0;
  for (const index of remaining) {
    const key = artistKey(tracks[index]);
    if (diverseCount < GROUP_SIZE && !artists.has(key)) {
      artists.add(key);
      selected.push(index);
      diverseCount += 1;
    } else {
      fallback.push(index);
    }
  }
  selected.push(...fallback.slice(0, Math.max(0, LIMIT - selected.length)));

  const mixed = selected.map((index) => tracks[index]);
  shuffle(mixed, random);
  return mixed;
}

/**
 * Port of `Home::merge`: the recent rows lead Quick picks, then the picks that are not among
 * them already, up to PICKS_LIMIT rows in all.
 */
export function mergeQuickPicks(recent: Track[], picks: Track[]): Track[] {
  const quick = recent.slice(0, RECENT_LIMIT);
  const played = new Set(quick.map((track) => track.id).filter((id): id is string => Boolean(id)));
  const room = Math.max(0, PICKS_LIMIT - quick.length);
  const fresh = picks.filter((track) => !track.id || !played.has(track.id)).slice(0, room);
  return [...quick, ...fresh].slice(0, PICKS_LIMIT);
}

// ── Pruning and naming (pruned / name_playlists) ─────────────────────────────

function isBlankCard(item: SonoraHomeItem): boolean {
  return !isTrackItem(item) && item.title.trim() === '';
}

/**
 * Port of `pruned`: drop blank-titled playlist cards and any section left with no items.
 */
export function prunedSections(sections: SonoraSection[]): SonoraSection[] {
  return sections
    .map((section) => ({
      ...section,
      items: section.items.filter((item) => !isBlankCard(item)),
    }))
    .filter((section) => section.items.length > 0);
}

/**
 * Port of `name_playlists`: Sonora asks the provider to name home playlists
 * (`name_home_playlists`); Sadda has no such RPC, so a blank title is filled from the card's
 * first track, then from a neutral fallback, and the page never shows an unnamed shelf row.
 */
export function nameHomePlaylists(sections: SonoraSection[]): SonoraSection[] {
  return sections.map((section) => ({
    ...section,
    items: section.items.map((item) => {
      if (isTrackItem(item) || item.title.trim() !== '') {
        return item;
      }
      const firstTrack = item.customTracks?.[0]?.t?.trim();
      return { ...item, title: firstTrack || 'Untitled playlist' };
    }),
  }));
}

// ── The feed state machine (Home) ────────────────────────────────────────────

export interface SonoraFeedState {
  /** The last lot's listen-again rows, whole, for the shelf. */
  listenAgain: Track[];
  /** The leading RECENT_LIMIT recent rows, which is all `merge` reads. */
  recent: Track[];
  /** The provider's picks, or the library mix standing in for them. */
  picks: Track[];
  /** `recent` and then `picks`, up to PICKS_LIMIT, rebuilt from every landing lot. */
  quickPicks: Track[];
  sections: SonoraSection[];
  feeding: boolean;
  /** Why the last fetch brought nothing, kept until a lot lands. */
  error: string | null;
  /** How many fetches have ended with no feed at all since the last retry. */
  failures: number;
  /** Whether at least one fetch has ended, so the retry timer may arm. */
  ended: boolean;
  /** Whether the home page is on screen. */
  visible: boolean;
  /** The last lot that would have changed something on screen, kept for when it is not. */
  pending: SonoraHomeFeed | null;
  seed: number;
}

function trackKey(track: Track): string {
  return track.id || `${track.a}::${track.t}`;
}

function itemKey(item: SonoraHomeItem): string {
  return isTrackItem(item) ? `t:${trackKey(item)}` : `p:${item.id}`;
}

function sameItems(a: SonoraHomeItem[], b: SonoraHomeItem[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (itemKey(a[i]) !== itemKey(b[i])) {
      return false;
    }
  }
  return true;
}

/** `starts_with` for track lots: is `prefix` a row-for-row head of `newer`? */
function startsWithTracks(newer: Track[], prefix: Track[]): boolean {
  if (prefix.length > newer.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i += 1) {
    if (trackKey(newer[i]) !== trackKey(prefix[i])) {
      return false;
    }
  }
  return true;
}

function initialFeedState(seed: number): SonoraFeedState {
  return {
    listenAgain: [],
    recent: [],
    picks: [],
    quickPicks: [],
    sections: [],
    feeding: false,
    error: null,
    failures: 0,
    ended: false,
    visible: false,
    pending: null,
    seed,
  };
}

/**
 * Port of `Home::take` + `Home::merge`: a lot lands as it is. `recent` truncates to
 * RECENT_LIMIT, the picks rebuild Quick picks, and the sections are named then pruned.
 */
function take(state: SonoraFeedState, feed: SonoraHomeFeed): SonoraFeedState {
  const recent = feed.listenAgain.slice(0, RECENT_LIMIT);
  const picks = feed.quickPicks !== undefined ? feed.quickPicks : state.picks;
  return {
    ...state,
    listenAgain: feed.listenAgain,
    recent,
    picks,
    quickPicks: mergeQuickPicks(recent, picks),
    sections: prunedSections(nameHomePlaylists(feed.sections)),
  };
}

/**
 * Port of `Home::land`: with the page in view only what is missing lands. A shelf already
 * drawn keeps its rows even when the lot has other ones for it, Quick picks may only grow at
 * their end, and the lot is kept whole to land once the page is out of sight. Out of sight,
 * the lot lands as it is.
 */
function land(state: SonoraFeedState, feed: SonoraHomeFeed): SonoraFeedState {
  const cleared = { ...state, error: null };
  if (!cleared.visible) {
    return take({ ...cleared, pending: null }, feed);
  }

  let held = false;
  const sections = prunedSections(feed.sections).map((section) => {
    const shown = cleared.sections.find((existing) => existing.title === section.title);
    if (shown && !sameItems(shown.items, section.items)) {
      held = true;
      return shown;
    }
    return section;
  });

  const grown = startsWithTracks(feed.listenAgain, cleared.recent);
  const listenAgain = grown ? feed.listenAgain : cleared.recent;
  const quickPicks =
    feed.quickPicks !== undefined && startsWithTracks(feed.quickPicks, cleared.picks)
      ? feed.quickPicks
      : undefined;
  if (!grown || (feed.quickPicks !== undefined && quickPicks === undefined)) {
    held = true;
  }

  const pending = held ? feed : null;
  return take({ ...cleared, pending }, { listenAgain, quickPicks, sections });
}

type FeedAction =
  | { type: 'feed/start' }
  | { type: 'feed/land'; feed: SonoraHomeFeed }
  | { type: 'feed/error'; error: string }
  | { type: 'feed/fed' }
  | { type: 'feed/mix'; picks: Track[] }
  | { type: 'feed/visible'; visible: boolean }
  | { type: 'feed/retry' }
  | { type: 'feed/retry-scheduled' };

function feedReducer(state: SonoraFeedState, action: FeedAction): SonoraFeedState {
  switch (action.type) {
    case 'feed/start':
      return { ...state, feeding: true, error: null };
    case 'feed/land':
      return land(state, action.feed);
    case 'feed/error':
      return { ...state, error: action.error };
    case 'feed/fed': {
      // A fetch that brought nothing is retried later; one that brought something resets the
      // pause counter (Rust's `fed`).
      const hasContent = state.sections.length > 0 || state.recent.length > 0;
      return {
        ...state,
        feeding: false,
        ended: true,
        failures: hasContent ? 0 : state.failures,
      };
    }
    case 'feed/mix': {
      if (state.feeding || state.picks.length > 0 || action.picks.length === 0) {
        return state;
      }
      return { ...state, picks: action.picks, quickPicks: mergeQuickPicks(state.recent, action.picks) };
    }
    case 'feed/visible': {
      if (state.visible === action.visible) {
        return state;
      }
      if (action.visible) {
        return { ...state, visible: true };
      }
      const hidden = { ...state, visible: false, pending: null };
      // Leaving the page lands whatever was held back while it was there, so it comes back
      // changed rather than changing in view.
      return state.pending ? take(hidden, state.pending) : hidden;
    }
    case 'feed/retry':
      return { ...state, failures: 0, ended: false, error: null };
    case 'feed/retry-scheduled':
      return { ...state, failures: state.failures + 1 };
  }
}

// ── Lot building (the Sadda stand-in for client.home_paged()) ────────────────

export interface SonoraFeedSources {
  recentlyPlayed: Track[];
  likedTracks: Track[];
  /** Real playlists, used for the "Your playlists" shelf and library readiness. */
  playlists: Playlist[];
  candidatePool?: Track[];
  libraryAlbumIds?: Set<string>;
  allAlbums?: Array<{ id: string; title: string; artist: string; coverUrl?: string }>;
  lastfmUsername?: string | null;
  lastfmConnected?: boolean;
  /** A provider's own picks, when one exists; absent means the library mix fills in. */
  providerPicks?: Track[];
}

interface MixSeed {
  title: string;
  artist: string;
  cover?: string;
  id?: string;
}

type DailyMixSources = Pick<SonoraFeedSources, 'recentlyPlayed' | 'likedTracks' | 'lastfmConnected' | 'lastfmUsername'>;

export function dailyMixesQuery(account: string, sources: DailyMixSources) {
  const username = sources.lastfmConnected ? sources.lastfmUsername?.trim().toLowerCase() || null : null;
  const seeds = localMixSeeds(sources);
  return queryOptions({
    queryKey: accountQueryKey(account, 'daily-mixes', username, seeds),
    queryFn: () => buildDailyMixes(username, seeds),
    staleTime: ({ state }) => state.data?.some(mix => mix.tracks.length) ? CACHE_TTL.CATALOG_METADATA : 0,
  });
}

function localMixSeeds(sources: DailyMixSources): MixSeed[] {
  const seeds: MixSeed[] = [];
  const seen = new Set<string>();
  for (const track of [...sources.recentlyPlayed, ...sources.likedTracks]) {
    const { artist } = extractRealArtistAndTitle(track.a, track.t);
    if (!isLegitArtist(artist) || seen.has(artist.toLowerCase())) continue;
    seen.add(artist.toLowerCase());
    seeds.push({ title: track.t, artist, cover: track.coverUrl, id: track.id });
    if (seeds.length === 4) break;
  }
  return seeds;
}

/** Seed from Last.fm and local history, then fill via SoundCloud. */
async function buildDailyMixes(username: string | null, localSeeds: MixSeed[]): Promise<DailyMixData[]> {
  const seeds: MixSeed[] = [];
  const seenArtists = new Set<string>();

  if (username) {
    try {
      const [lfmTop, lfmRecent] = await Promise.all([
        fetchLfmTopArtists(username, '1month', 6).catch(() => []),
        fetchLfmRecentTracks(username, 15).catch(() => []),
      ]);

      for (const topArt of lfmTop) {
        const clean = topArt.name.trim();
        if (isLegitArtist(clean) && !seenArtists.has(clean.toLowerCase())) {
          seenArtists.add(clean.toLowerCase());
          seeds.push({ title: `${clean} Mix`, artist: clean, cover: topArt.imageUrl });
          if (seeds.length >= 4) break;
        }
      }

      if (seeds.length < 4) {
        for (const rec of lfmRecent) {
          const { artist } = extractRealArtistAndTitle(rec.a, rec.t);
          if (isLegitArtist(artist) && !seenArtists.has(artist.toLowerCase())) {
            seenArtists.add(artist.toLowerCase());
            seeds.push({ title: rec.t, artist, cover: rec.coverUrl, id: rec.id });
            if (seeds.length >= 4) break;
          }
        }
      }
    } catch (error) {
      log.debug('Last.fm seeds unavailable for Daily Mixes', error);
    }
  }

  for (const seed of localSeeds) {
    if (seeds.length >= 4) break;
    if (!seenArtists.has(seed.artist.toLowerCase())) seeds.push(seed);
  }

  if (seeds.length === 0) {
    seeds.push({ title: 'Popular Beats', artist: 'Lofi Girl' });
    seeds.push({ title: 'Electronic Vibes', artist: 'Daft Punk' });
    seeds.push({ title: 'Hip-Hop Hits', artist: 'Drake' });
    seeds.push({ title: 'Indie Gems', artist: 'Tame Impala' });
  }

  const generated: DailyMixData[] = [];
  for (let idx = 0; idx < seeds.length; idx += 1) {
    const seed = seeds[idx];
    let mixTracks: Track[] = [];
    try {
      if (seed.id) {
        mixTracks = await TauriBackendService.getSoundCloudRelatedTracks(seed.id);
      }
      if (!mixTracks || mixTracks.length < 5) {
        mixTracks = await TauriBackendService.searchSoundCloudTracks(seed.artist);
      }
    } catch {
      mixTracks = [];
    }

    const resolvedTracks = mixTracks.filter((track) => !looksLikePlatformId(track.t) && track.a !== 'Unknown');
    const descArtists = resolvedTracks
      .slice(0, 3)
      .map((track) => track.a)
      .filter((artist) => artist && artist !== 'Unknown' && !looksLikePlatformId(artist));

    generated.push({
      id: `daily_mix_${idx + 1}`,
      title: `Daily Mix ${idx + 1}`,
      artistSeed: seed.artist,
      coverUrl: seed.cover || resolvedTracks[0]?.coverUrl || mixTracks[0]?.coverUrl,
      bgGradient: MIX_GRADIENTS[idx % MIX_GRADIENTS.length],
      description:
        descArtists.length > 0
          ? `${seed.artist}, ${descArtists.join(', ')} and more`
          : `${seed.artist} and more`,
      tracks: resolvedTracks.length > 0 ? resolvedTracks.slice(0, 25) : mixTracks.slice(0, 25),
    });
  }

  return generated;
}

function mixCard(mix: DailyMixData, idKind: string): Playlist {
  const card: Playlist = {
    id: `${CARD_PREFIX}${idKind}:${mix.id}`,
    title: mix.title,
    desc: mix.description,
    coverUrl: mix.coverUrl || '',
    tracks: [],
    customTracks: mix.tracks,
  };
  return registerCard(card, { kind: 'openMix', mix });
}

function topMixCard(mix: TopMix): Playlist {
  const artists = mix.tracks
    .slice(0, 3)
    .map((track) => track.a)
    .filter((artist) => artist && artist !== 'Unknown' && !looksLikePlatformId(artist));
  const daily: DailyMixData = {
    id: mix.id,
    title: mix.title,
    artistSeed: mix.genreTag || mix.title,
    coverUrl: mix.coverUrl,
    bgGradient: mix.bgGradient || MIX_GRADIENTS[0],
    description:
      artists.length > 0
        ? `${mix.genreTag || 'Mixed'} • ${artists.join(', ')} and more`
        : `${mix.genreTag || 'Mixed'} • Personalized for you`,
    tracks: mix.tracks,
  };
  const card: Playlist = {
    id: `${CARD_PREFIX}topmix:${mix.id}`,
    title: mix.title,
    desc: mix.genreTag || 'Personalized mix',
    coverUrl: mix.coverUrl || '',
    tracks: [],
    customTracks: mix.tracks,
  };
  return registerCard(card, { kind: 'openMix', mix: daily });
}

function stationCard(station: RecommendedStation): Playlist {
  const card: Playlist = {
    id: `${CARD_PREFIX}station:${station.id}`,
    title: station.title,
    desc: station.subtitle,
    coverUrl: station.images[0] || '',
    tracks: [],
    customTracks: station.tracks,
  };
  return registerCard(card, { kind: 'openStation', station });
}

function artistCard(artist: FavoriteArtist): Playlist {
  const plays = artist.playCount === 1 ? '1 play' : `${artist.playCount} plays`;
  const card: Playlist = {
    id: `${CARD_PREFIX}artist:${artist.id}`,
    title: artist.name,
    desc: plays,
    coverUrl: artist.imageUrl || '',
    tracks: [],
  };
  return registerCard(card, { kind: 'inspectArtist', artist: artist.name });
}

function albumCard(album: AlbumsFeaturingResult): Playlist {
  const card: Playlist = {
    id: `${CARD_PREFIX}album:${album.albumId}`,
    title: album.title,
    desc: album.artist,
    coverUrl: album.coverUrl || '',
    tracks: [],
  };
  return registerCard(card, { kind: 'openAlbum', album });
}

function playlistCard(playlist: Playlist): Playlist {
  // A real, user-owned playlist needs no action registration — resolveSonoraAction falls
  // through to openPlaylist for it.
  return playlist;
}

function rejectedReason(results: PromiseSettledResult<unknown>[]): string {
  for (const result of results) {
    if (result.status === 'rejected') {
      const reason: unknown = result.reason;
      if (reason instanceof Error && reason.message) return reason.message;
      if (typeof reason === 'string' && reason) return reason;
    }
  }
  return 'Home feed unavailable';
}

/**
 * The Sadda stand-in for `client.home_paged()`: one lot built from the existing builders.
 * Each builder is independent, so one failing source never sinks the whole shelf stack; when
 * every one of them rejects the lot fails and `fed` schedules the next try.
 */
async function buildSections(sources: SonoraFeedSources, account: string): Promise<SonoraSection[]> {
  const settled = await Promise.allSettled([
    queryClient.fetchQuery(dailyMixesQuery(account, sources)),
    generateTopMixes({
      k: 6,
      allTracksPool: sources.candidatePool,
      likedTracks: sources.likedTracks,
      recentlyPlayed: sources.recentlyPlayed,
    }),
    generateRecommendedStations(
      sources.recentlyPlayed,
      sources.likedTracks,
      6,
      sources.lastfmConnected ? sources.lastfmUsername : null
    ),
    getFavoriteArtists({
      recentlyPlayed: sources.recentlyPlayed,
      likedTracks: sources.likedTracks,
      lastfmUsername: sources.lastfmConnected ? sources.lastfmUsername : null,
      count: 6,
    }),
    getAlbumsFeaturingLikes(sources.likedTracks, sources.libraryAlbumIds, sources.allAlbums),
  ] as const);

  if (settled.every((result) => result.status === 'rejected')) {
    throw new Error(rejectedReason(settled));
  }

  const [daily, top, stations, artists, albums] = settled;
  const sections: SonoraSection[] = [];

  if (daily.status === 'fulfilled' && daily.value.length > 0) {
    sections.push({
      title: 'Daily mixes',
      titleAr: 'الميكس اليومي',
      items: daily.value.map((mix) => mixCard(mix, 'mix')),
    });
  }
  if (top.status === 'fulfilled' && top.value.length > 0) {
    sections.push({
      title: 'Your top mixes',
      titleAr: 'الميكسات المفضلة لديك',
      items: top.value.map(topMixCard),
    });
  }
  if (stations.status === 'fulfilled' && stations.value.length > 0) {
    sections.push({
      title: 'Recommended stations',
      titleAr: 'المحطات الموصى بها',
      items: stations.value.map(stationCard),
    });
  }
  if (artists.status === 'fulfilled' && artists.value.length > 0) {
    sections.push({
      title: 'Your favorite artists',
      titleAr: 'فنانوك المفضلون',
      items: artists.value.map(artistCard),
    });
  }
  if (albums.status === 'fulfilled' && albums.value.length > 0) {
    sections.push({
      title: 'Albums featuring songs you like',
      titleAr: 'ألبومات فيها أغاني أعجبتك',
      items: albums.value.map(albumCard),
    });
  }

  const userPlaylists = sources.playlists.filter(
    (playlist) => !playlist.isFolder && playlist.id !== 'liked_songs' && playlist.id !== 'downloaded_tracks'
  );
  if (userPlaylists.length > 0) {
    sections.push({
      title: 'Your playlists',
      titleAr: 'قوائمك',
      items: userPlaylists.slice(0, PICKS_LIMIT).map(playlistCard),
    });
  }

  return sections;
}

/** Builds one whole lot, mirroring `client.home_paged()`. */
export async function buildSonoraFeed(sources: SonoraFeedSources, account: string): Promise<SonoraHomeFeed> {
  const listenAgain = dedupeTracks(sources.recentlyPlayed);
  const sections = await buildSections(sources, account);
  const quickPicks = sources.providerPicks && sources.providerPicks.length > 0 ? sources.providerPicks : undefined;
  return { listenAgain, quickPicks, sections };
}

function dedupeTracks(tracks: Track[]): Track[] {
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const track of tracks) {
    const key = trackKey(track);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(track);
  }
  return out;
}

function collectLibraryTracks(sources: SonoraFeedSources): Track[] {
  return dedupeTracks([
    ...sources.recentlyPlayed,
    ...sources.likedTracks,
    ...(sources.candidatePool ?? []),
  ]);
}

// ── The hook (Home) ──────────────────────────────────────────────────────────

export interface SonoraHomeFeedView {
  feed: SonoraHomeFeed;
  feeding: boolean;
  /** The failure only shows where there is nothing else to draw (Rust's `error`). */
  error: string | null;
  retry: () => void;
  setVisible: (visible: boolean) => void;
}

/**
 * The page-facing `Home` entity: feed state plus the same lifecycle the Rust struct runs —
 * `feed` on mount, `mix` whenever the library changes, the RETRIES schedule when a fetch ends
 * with nothing, and `setVisible` gating for the keep-alive home page.
 */
export function useSonoraHomeFeed(sources: SonoraFeedSources, account: string): SonoraHomeFeedView {
  const seedRef = useRef<number>(0);
  if (seedRef.current === 0) {
    seedRef.current = Math.floor(Math.random() * 0xffffffff) >>> 0 || 1;
  }

  const [state, dispatch] = useReducer(feedReducer, seedRef.current, initialFeedState);
  const stateRef = useRef(state);
  const sourcesRef = useRef(sources);
  const inFlightRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);

  useEffect(() => {
    stateRef.current = state;
    sourcesRef.current = sources;
  });

  /**
   * Port of `Home::mix`: picks from the library, but only in place of a provider's that never
   * came — never while the feed is in flight, and never over picks already there. The library
   * stands in for the provider's track list, and "ready" means it holds at least one track.
   */
  const mixLibraryPicks = useCallback(() => {
    const library = collectLibraryTracks(sourcesRef.current);
    if (library.length === 0) {
      return;
    }
    const picks = mixedTracks(library, seedRef.current);
    if (picks.length === 0) {
      return;
    }
    dispatch({ type: 'feed/mix', picks });
  }, []);

  /** Port of `Home::feed` + `Home::fed`. */
  const runFeed = useCallback(async () => {
    const current = stateRef.current;
    if (inFlightRef.current || current.feeding || current.sections.length > 0) {
      return;
    }
    inFlightRef.current = true;
    dispatch({ type: 'feed/start' });

    try {
      const inputs = sourcesRef.current;
      const lot = await queryClient.fetchQuery({
        queryKey: accountQueryKey(account, 'home', 'fallback'),
        queryFn: () => buildSonoraFeed(inputs, account),
        // The Home reducer owns retry timing, including successful but empty feeds.
        staleTime: 0,
      });
      dispatch({ type: 'feed/land', feed: lot });
    } catch (error) {
      log.warn(`home: cannot load the feed: ${error instanceof Error ? error.message : String(error)}`);
      dispatch({
        type: 'feed/error',
        error: error instanceof Error && error.message ? error.message : 'Home feed unavailable',
      });
    } finally {
      inFlightRef.current = false;
      dispatch({ type: 'feed/fed' });
      mixLibraryPicks();
    }
  }, [account, mixLibraryPicks]);

  /** Port of `Home::retry`: asks for the feed again with the pauses between tries started over. */
  const retry = useCallback(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    dispatch({ type: 'feed/retry' });
    void runFeed();
  }, [runFeed]);

  /** Port of `Home::set_visible`. */
  const setVisible = useCallback((visible: boolean) => {
    dispatch({ type: 'feed/visible', visible });
  }, []);

  // One fetch on mount, exactly like `Home::new`.
  useEffect(() => {
    void runFeed();
  }, [runFeed]);

  // Library changes: `Home` observes the library and mixes picks as soon as it is ready.
  useEffect(() => {
    mixLibraryPicks();
  }, [
    sources.recentlyPlayed.length,
    sources.likedTracks.length,
    sources.candidatePool?.length,
    sources.playlists.length,
    mixLibraryPicks,
  ]);

  // `fed`: a fetch that brought nothing is tried again after a RETRIES pause, since a
  // provider's home is the kind of call that fails for a moment and then works.
  useEffect(() => {
    const empty = state.sections.length === 0 && state.recent.length === 0;
    if (!empty) {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      return;
    }
    if (!state.ended || state.feeding || state.failures >= RETRIES.length) {
      return;
    }
    if (retryTimerRef.current !== null) {
      return;
    }
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      dispatch({ type: 'feed/retry-scheduled' });
      void runFeed();
    }, RETRIES[state.failures]);
  }, [state.sections.length, state.recent.length, state.ended, state.feeding, state.failures, runFeed]);

  useEffect(
    () => () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
      }
    },
    []
  );

  const feed = useMemo<SonoraHomeFeed>(() => {
    const sections: SonoraSection[] = [];
    // Jump back in is rebuilt from the merged Quick picks, which is the only place the
    // Quick-picks merge shows on this page (there is no picks deck in Sadda).
    if (state.quickPicks.length > 0) {
      sections.push({
        title: 'Jump back in',
        titleAr: 'متابعة الاستماع',
        items: state.quickPicks,
      });
    }
    sections.push(...state.sections);
    return { listenAgain: state.listenAgain, quickPicks: state.quickPicks, sections };
  }, [state.listenAgain, state.quickPicks, state.sections]);

  const visibleError =
    state.feeding || state.sections.length > 0 || state.quickPicks.length > 0 ? null : state.error;

  return {
    feed,
    feeding: state.feeding,
    error: visibleError,
    retry,
    setVisible,
  };
}
