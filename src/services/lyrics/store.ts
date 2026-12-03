/**
 * Lyrics state machine — 1:1 port of Sonora `crates/state/src/lyrics.rs`.
 *
 * Follow / recall / stored / load / prefetch / fetch / gather / paint /
 * apply / prospect / remember / pin, with the exact Sonora constants
 * (RECENT 16, SAVE_DELAY 800ms, WORDED 3 / TIMED 2) and semantics:
 *
 * - A word-by-word sheet settles the question the moment it arrives; short
 *   of that the first timed answer is shown and nothing replaces it until
 *   the search is over; untimed sheets never preempt.
 * - Answers persist in a Sheets cache (localStorage here; Sonora uses the
 *   cache database) keyed by track + enabled services; a file's own lyrics
 *   are never stored and are re-read on every play.
 * - The next queued track is prefetched while the current lookup is idle.
 */
import type { LyricsHit, LyricsLine, LyricsQuery, TrackKey } from './types';
import { lyricsWorded, LOCAL } from './types';
import { rank, reshape, instrumental as instrumentalOf } from './rank';
import { catalogHit } from './catalog';
import { LOCAL_TRUST } from './providers/local';
import type { LyricsProvider } from './providers/types';

export type LyricsState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready' }
  | { kind: 'instrumental' }
  | { kind: 'missing' }
  | { kind: 'failed'; reason: string };

export const RECENT = 16;
export const SAVE_DELAY_MS = 800;

const WORDED = 3;
const TIMED = 2;

export interface StoreTrack {
  id?: string;
  t: string;
  a: string;
  album?: string;
  durationSec?: number;
  lyrics?: string;
  syncedLyrics?: Array<{
    time: number;
    text: string;
    end?: number;
    secondary?: string;
    words?: Array<{ start: number; end: number; text: string }>;
  }>;
}

interface Found { hits: LyricsHit[]; instrumental: boolean; }

export interface LyricsStoreOptions {
  providers: LyricsProvider[];
  readProvider?: (provider: LyricsProvider, query: LyricsQuery, transient: boolean) => Promise<LyricsHit[]>;
  enabledProviders?: string[];
  preferLocal?: boolean;
  lyricsForLocalFiles?: boolean;
  onChange?: () => void;
}

const SHEETS_KEY = 'sadda_lyrics_sheets_v1';

function readSheets(): Record<string, Found> {
  try {
    return JSON.parse(localStorage.getItem(SHEETS_KEY) ?? '{}') as Record<string, Found>;
  } catch {
    return {};
  }
}

export function cachedLyricMatches(fragment: string): Set<string> {
  const normalize = (text: string) => text.toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
  const needle = normalize(fragment);
  const matches = new Set<string>();
  if (!needle) return matches;
  for (const sheet of Object.values(readSheets() ?? {})) {
    for (const hit of sheet?.hits ?? []) {
      if (hit.instrumental || !hit.lyrics || !hit.title || !hit.artist) continue;
      const text = hit.lyrics.kind === 'plain' ? hit.lyrics.text : hit.lyrics.lines.map(line => line.text).join(' ');
      if (normalize(text).includes(needle)) matches.add(lyricTrackKey(hit.title, hit.artist));
    }
  }
  return matches;
}

export function lyricTrackKey(title: string, artist: string): string {
  return JSON.stringify([title.trim().toLocaleLowerCase(), artist.trim().toLocaleLowerCase()]);
}

function writeSheets(all: Record<string, Found>): void {
  try {
    localStorage.setItem(SHEETS_KEY, JSON.stringify(all));
  } catch {
    /* storage full / unavailable */
  }
}

export function defaultEnabledProviders(): string[] {
  return [
    LOCAL,
    'Spotify',
    'YouTube Music',
    'Apple Music',
    'Musixmatch',
    'LrcLib',
    'NetEase',
    'Kugou',
    'Genius',
  ];
}

export class LyricsStore {
  private providers: LyricsProvider[];
  private readProvider: NonNullable<LyricsStoreOptions['readProvider']>;
  private enabledProviders: string[];
  private preferLocal: boolean;
  private lyricsForLocalFiles: boolean;
  private onChange?: () => void;

  private _state: LyricsState = { kind: 'idle' };
  private _hits: LyricsHit[] = [];
  private chosen = 0;
  private picked = false;
  private settled = false;
  private _revision = 0;
  private followingId?: string;
  private recent: Array<[string, Found]> = [];
  private unsaved: Array<{ key: string; found: Found }> = [];
  private saveTimer?: number;
  private generation = 0;
  private aheadGeneration = 0;
  private aheadOf?: string;
  private taskActive = false;

  constructor(options: LyricsStoreOptions) {
    this.providers = options.providers;
    this.readProvider = options.readProvider ?? ((provider, query) => provider.search(query));
    this.enabledProviders = options.enabledProviders ?? defaultEnabledProviders();
    this.preferLocal = options.preferLocal ?? false;
    this.lyricsForLocalFiles = options.lyricsForLocalFiles ?? true;
    this.onChange = options.onChange;
  }

  get state(): LyricsState { return this._state; }
  get hits(): LyricsHit[] { return this._hits; }
  get revision(): number { return this._revision; }
  get following(): string | undefined { return this.followingId; }

  current(): LyricsHit | undefined {
    return this._hits[this.chosen];
  }

  setProviders(providers: LyricsProvider[]): void {
    this.providers = providers;
  }

  setOnChange(onChange?: () => void): void {
    this.onChange = onChange;
  }

  setEnabledProviders(names: string[]): void {
    this.enabledProviders = [...names];
  }

  setPreferLocal(prefer: boolean): void {
    this.preferLocal = prefer;
  }

  /** Sonora `choose`: pin the user's pick; it survives re-ranking. */
  choose(index: number): void {
    if (index >= this._hits.length || index === this.chosen) return;
    this.chosen = index;
    this.picked = true;
    this._revision++;
    this.notify();
  }

  activeLineAt(lines: LyricsLine[], at: number): number | undefined {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].start <= at) return i;
    }
    return undefined;
  }

  follow(track: StoreTrack | null): void {
    if (!track) {
      this.forget();
      return;
    }
    const id = trackIdOf(track);
    if (this.followingId === id) return;
    this.followingId = id;
    this.chosen = 0;
    this.picked = false;
    this.settled = false;
    this._revision++;
    const embedded = embeddedFound(track);
    if (embedded) {
      this.hold(id, embedded);
      this.show(embedded);
      return;
    }
    const recalled = this.recall(id);
    if (recalled && !this.readsFile(track)) {
      this.show(recalled);
      return;
    }
    this.load(id, track);
  }

  prefetch(next: StoreTrack | null): void {
    if (this.taskActive) return;
    if (!next) return;
    const id = trackIdOf(next);
    if (this.aheadOf === id || this.recalls(id)) return;
    this.aheadOf = id;
    const generation = ++this.aheadGeneration;
    void this.fetch(id, next, generation, true);
  }

  private notify(): void {
    this.onChange?.();
  }

  private show(found: Found): void {
    this.taskActive = false;
    this.settled = true;
    this._hits = found.hits;
    this._state = stateFor(found.hits, found.instrumental);
    this.notify();
  }

  private recall(id: string): Found | undefined {
    const index = this.recent.findIndex(([held]) => held === id);
    if (index === -1) return undefined;
    const [entry] = this.recent.splice(index, 1);
    this.recent.unshift(entry);
    return entry[1];
  }

  private recalls(id: string): boolean {
    return this.recent.some(([held]) => held === id);
  }

  private hold(id: string, found: Found): void {
    this.recent = this.recent.filter(([held]) => held !== id);
    this.recent.unshift([id, found]);
    this.recent = this.recent.slice(0, RECENT);
  }

  private stored(id: string): Found | undefined {
    const all = readSheets();
    return all[this.key(id)];
  }

  private key(id: string): string {
    const services = this.known().filter((name) => name !== LOCAL);
    return `${id}:lyrics:${services.join(',')}`;
  }

  private known(): string[] {
    return this.providers
      .filter((p) => this.enabledProviders.includes(p.name))
      .map((p) => p.name);
  }

  private online(track: StoreTrack): boolean {
    return !isLocalTrack(track) || this.lyricsForLocalFiles;
  }

  private readsFile(track: StoreTrack): boolean {
    return isLocalTrack(track) && this.enabledProviders.includes(LOCAL);
  }

  private finished(id: string, generation: number, ahead: boolean): boolean {
    if (ahead) {
      if (this.aheadOf === id) this.aheadOf = undefined;
      return false;
    }
    const current = this.followingId === id && generation === this.generation;
    if (current) this.taskActive = false;
    return current;
  }

  private forget(): void {
    if (this.followingId === undefined) return;
    this.generation++;
    this.taskActive = false;
    this.followingId = undefined;
    this._hits = [];
    this.chosen = 0;
    this.picked = false;
    this.settled = false;
    this._revision++;
    this._state = { kind: 'idle' };
    this.notify();
  }

  private load(id: string, track: StoreTrack): void {
    this._hits = [];
    this._state = { kind: 'loading' };
    this.notify();
    if (this.aheadOf === id) {
      this.aheadOf = undefined;
      this.taskActive = true;
      const generation = ++this.generation;
      void this.fetch(id, track, generation, false);
      return;
    }
    this.taskActive = true;
    const generation = ++this.generation;
    void this.fetch(id, track, generation, false);
  }

  private async fetch(
    id: string,
    track: StoreTrack,
    generation: number,
    ahead: boolean,
  ): Promise<void> {
    const online = this.online(track);
    const readsFile = this.readsFile(track);
    let providers = this.providers.filter(
      (p) => this.enabledProviders.includes(p.name) && (online || p.name === LOCAL),
    );
    const remembered = ahead ? undefined : this.recall(id);
    const stored = !ahead && !remembered ? this.stored(id) : undefined;
    const cached = stored ?? remembered;
    if (cached) this.hold(id, cached);
    if (!readsFile && cached && !ahead) {
      if (this.followingId === id && generation === this.generation) this.show(cached);
      return;
    }
    if (!online && providers.length === 0 && !ahead) {
      if (this.followingId === id && generation === this.generation) {
        this.taskActive = false;
        this._state = { kind: 'missing' };
        this.notify();
      }
      return;
    }
    if (cached) providers = providers.filter((p) => p.name === LOCAL);

    const query = queryFor(track);
    if (this.preferLocal && !ahead) {
      const localIndex = providers.findIndex((p) => p.name === LOCAL);
      if (localIndex !== -1) {
        const [local] = providers.splice(localIndex, 1);
        let hits: LyricsHit[] = [];
        try {
          hits = ordered(query, await this.readProvider(local, query, true));
        } catch {
          hits = [];
        }
        if (hits.length > 0) {
          if (this.followingId === id && generation === this.generation) {
            this.show({ hits, instrumental: false });
          }
          return;
        }
      }
    }

    let hits: LyricsHit[] = cached ? [...cached.hits] : [];
    const cachedInstrumental = cached?.instrumental ?? false;
    let displayed: LyricsHit | undefined;
    let shown: number | undefined;
    const paint = (batch: LyricsHit[]): void => {
      if (ahead) return;
      if (this.followingId !== id || generation !== this.generation) return;
      hits = hits.concat(batch);
      const ranked = ordered(query, [...hits]);
      const best = ranked[0];
      if (best) {
        const step = depth(best.lyrics);
        if (shown === undefined || step >= shown) {
          shown = step;
          displayed = best;
        }
      }
      this.paint(ranked, displayed);
    };

    const results = await Promise.allSettled(
      providers.map(async (provider) => {
        try {
          return await this.readProvider(provider, query, isLocalTrack(track));
        } catch {
          return [] as LyricsHit[];
        }
      }),
    );
    // Progressive paint in completion order is approximated by painting each
    // settled batch; re-rank from the accumulated pool each time.
    if (!ahead) {
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        if (this.followingId !== id || generation !== this.generation) return;
        if (result.value.length === 0) continue;
        paint(result.value);
      }
    } else {
      for (const result of results) {
        if (result.status === 'fulfilled') hits = hits.concat(result.value);
      }
    }

    const ok = results.some((r) => r.status === 'fulfilled');
    if (ahead) {
      if (hits.length > 0 || cachedInstrumental) {
        this.hold(id, {
          hits: ordered(query, hits),
          instrumental: cachedInstrumental || instrumentalOf(query, hits),
        });
      }
      if (this.aheadOf === id) this.aheadOf = undefined;
      return;
    }
    const current = this.finished(id, generation, false);
    if (!ok) {
      if (current) {
        this._state = { kind: 'failed', reason: 'network' };
        this.notify();
      }
      return;
    }
    const finalInstrumental = cachedInstrumental || instrumentalOf(query, hits);
    const ranked = ordered(query, hits);
    this.remember(id, track, ranked, displayed, finalInstrumental, current);
  }

  private paint(ranked: LyricsHit[], displayed: LyricsHit | undefined): void {
    if (this.settled) return;
    const kind = this.prospect(ranked, displayed);
    const depthOf = kind ? depth(kind.lyrics) : undefined;
    const best = depthOf === WORDED;
    if (!best && this._hits.length > 0) return;
    if (!best && depthOf !== TIMED) return;
    if (best) this.settled = true;
    this.apply(ranked, displayed);
  }

  private apply(ranked: LyricsHit[], displayed: LyricsHit | undefined): void {
    this.pin(ranked, displayed);
    if (this._hits.length > 0) this._state = { kind: 'ready' };
    this.notify();
  }

  private prospect(ranked: LyricsHit[], displayed: LyricsHit | undefined): LyricsHit | undefined {
    const anchor = this.picked ? this._hits[this.chosen] : displayed;
    return (anchor && ranked.find((hit) => same(hit, anchor))) ?? ranked[0];
  }

  private remember(
    id: string,
    track: StoreTrack,
    ranked: LyricsHit[],
    displayed: LyricsHit | undefined,
    currentInstrumental: boolean,
    current: boolean,
  ): void {
    const hits = [...ranked];
    keepDisplayedFirst(hits, displayed);
    if (this.online(track) && !this.recalls(id)) {
      const kept = hits.filter((hit) => hit.source !== LOCAL);
      if (kept.length > 0 || currentInstrumental) {
        const found = { hits: kept, instrumental: currentInstrumental };
        this.unsaved.push({ key: this.key(id), found });
        this.scheduleSave();
        this.hold(id, found);
      }
    }
    if (current) {
      if (!this.settled) {
        this.settled = true;
        this.pin(hits, displayed);
        this._state = stateFor(this._hits, currentInstrumental);
      }
      this.notify();
    }
  }

  private pin(ranked: LyricsHit[], displayed: LyricsHit | undefined): void {
    const anchor = this.picked ? this._hits[this.chosen] : displayed;
    const before = this.current()?.lyrics;
    const hits = [...ranked];
    const held = keepDisplayedFirst(hits, anchor);
    this._hits = hits;
    this.chosen = 0;
    this.picked = this.picked && held;
    if (JSON.stringify(before) !== JSON.stringify(this.current()?.lyrics)) this._revision++;
  }

  private scheduleSave(): void {
    if (this.saveTimer !== undefined) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      const batch = this.unsaved;
      this.unsaved = [];
      this.saveTimer = undefined;
      if (batch.length === 0) return;
      const all = readSheets();
      for (const { key, found } of batch) all[key] = found;
      writeSheets(all);
    }, SAVE_DELAY_MS);
  }
}

function depth(lyrics: LyricsHit['lyrics']): number {
  if (lyrics.kind === 'synced' && lyrics.lines.some((l) =>
    (l.words && l.words.length > 0) || l.secondary.some((s) => s.words && s.words.length > 0))) {
    return WORDED;
  }
  if (lyrics.kind === 'synced') return TIMED;
  return 1;
}

function keepDisplayedFirst(hits: LyricsHit[], displayed: LyricsHit | undefined): boolean {
  if (!displayed) return false;
  const index = hits.findIndex((hit) => same(hit, displayed));
  if (index === -1) return false;
  const [held] = hits.splice(index, 1);
  hits.unshift(held);
  return true;
}

function same(left: LyricsHit, right: LyricsHit): boolean {
  return left.source === right.source &&
    left.title === right.title &&
    left.artist === right.artist &&
    left.album === right.album &&
    left.duration === right.duration &&
    lyricsWorded(left.lyrics) === lyricsWorded(right.lyrics);
}

function ordered(query: LyricsQuery, hits: LyricsHit[]): LyricsHit[] {
  const ranked = rank(query, hits);
  reshape(ranked);
  return ranked;
}

function stateFor(hits: LyricsHit[], currentInstrumental: boolean): LyricsState {
  if (hits.length > 0) return { kind: 'ready' };
  if (currentInstrumental) return { kind: 'instrumental' };
  return { kind: 'missing' };
}

export function queryFor(track: StoreTrack): LyricsQuery {
  return {
    title: track.t,
    artist: track.a,
    album: track.album,
    duration: track.durationSec ?? 0,
    track: trackKeyFor(track.id),
  };
}

function trackKeyFor(id: string | undefined): TrackKey | undefined {
  if (!id) return undefined;
  if (id.startsWith('sp_')) return { provider: 'spotify', id: id.slice(3) };
  if (id.startsWith('yt_')) return { provider: 'youtube', id: id.slice(3) };
  return undefined;
}

export function trackIdOf(track: StoreTrack): string {
  if (track.id) return track.id;
  return `${track.a.trim().toLowerCase()}:::${track.t.trim().toLowerCase()}`;
}

function isLocalTrack(track: StoreTrack): boolean {
  if (track.id && (track.id.startsWith('local_') || track.id.startsWith('file:'))) return true;
  return false;
}

/** The tags equivalent: lyrics already riding on the track (trust 100). */
function embeddedFound(track: StoreTrack): Found | undefined {
  const query = queryFor(track);
  if (track.syncedLyrics && track.syncedLyrics.length > 0) {
    const lines: LyricsLine[] = track.syncedLyrics.map((l) => ({
      start: l.time,
      end: l.end,
      text: l.text,
      words: l.words,
      secondary: l.secondary ? [{ start: l.time, end: l.end, text: l.secondary }] : [],
      voice: 'lead' as const,
    }));
    const hit = catalogHit(LOCAL, query, { kind: 'synced', lines });
    return { hits: [{ ...hit, trust: LOCAL_TRUST }], instrumental: false };
  }
  if (track.lyrics?.trim()) {
    const hit = catalogHit(LOCAL, query, { kind: 'plain', text: track.lyrics.trim() });
    return { hits: [{ ...hit, trust: LOCAL_TRUST }], instrumental: false };
  }
  return undefined;
}
