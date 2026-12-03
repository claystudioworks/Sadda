import type * as React from 'react';

/** One synced-lyric line (shared lyric shape across player + queue). */
export interface SyncedLyricLine {
  time: number;
  text: string;
  end?: number;
  secondary?: string;
  words?: Array<{ start: number; end: number; text: string }>;
}

/** SoundCloud comment (provider JSON; fields optional by endpoint). */
export interface SoundCloudComment {
  id: number | string;
  body?: string;
  timestamp?: number;
  created_at?: string;
  user?: {
    id?: number | string;
    username?: string;
    avatar_url?: string;
  };
}

export interface SpotifyContributor {
  id: string;
  name: string;
  avatarUrl?: string | null;
}

export interface Track {
  addedBy?: SpotifyContributor;
  id?: string;
  t: string; // Title
  a: string; // Artist
  /** Album id when the track carries its album reference (recommendations, album maps). */
  albumId?: string;
  /** Duration string e.g. "3:42". Undefined when unknown — UI must render "--:--". Never fabricate. */
  d?: string;
  album?: string;
  durationSec?: number;
  coverColor?: string;
  coverUrl?: string;
  audioUrl?: string;
  lyrics?: string;
  syncedLyrics?: Array<{
    time: number;
    text: string;
    end?: number;
    secondary?: string;
    words?: Array<{ start: number; end: number; text: string }>;
  }>;
  playedAt?: string;
  dateAdded?: string;
  bpm?: number;
  confidence?: 'high' | 'medium' | 'unresolved';
  originalUploader?: string;
  artistSource?: 'static_table' | 'verified_platform' | 'title_delimiter' | 'uploader_fallback';
  artistConfidence?: number | 'high' | 'medium' | 'unresolved';
  confidenceScore?: number;
  canonicalArtist?: string;
  canonicalTitle?: string;
  /** Stable platform artist id (sp_/dz_ id, sc handle, youtube channel id) — feeds ArtistTarget propagation. */
  artistId?: string;
  uploaderName?: string;
  uploaderUrl?: string;
  /** Human-facing permalink on the source platform (e.g. soundcloud.com/artist/track). */
  externalUrl?: string;
  sourcePlatform?: string;
  sourceStreams?: Array<{ platform: string; audioUrl?: string; id?: string }>;
  available_streams?: SearchStreamOption[];
  artists?: string[];
  /** Platform ids aligned with `artists` by index ('' where an artist has no link). */
  artistIds?: string[];
  explicit?: boolean;
  score?: number;
  /** Stable per-insert queue identity (position is display-order only — see V11). Survives reorder/duplicate. */
  queueSlotId?: string;
  /** Added via Add to queue / Play next: plays before the context resumes and survives starting a new context (Spotify user queue). */
  queuedByUser?: boolean;
  /** Playback and stream resolution provenance (ensures streaming lookup remains intact after metadata edits) */
  originalTitle?: string;
  originalArtist?: string;
  originalAlbum?: string;
  sourceTrackId?: string;
  isUserEdited?: boolean;
  /** ISRC of the recording when a source provides it (Tidal, Deezer album tracks, local tags). Same song on two platforms → same ISRC. */
  isrc?: string;
}

export interface RawTrackInput {
  id?: string;
  title: string;
  artist: string;
  album?: string;
  cover_url?: string;
  audio_url?: string;
  duration_sec?: number;
  source_platform?: string;
}

export interface CanonicalTrackEntity {
  id?: string;
  title: string;
  artist: string;
  canonical_title: string;
  canonical_artist: string;
  artist_confidence: number;
  confidence: 'high' | 'medium' | 'unresolved';
  artist_source: string;
  original_title: string;
  original_artist: string;
  album?: string;
  cover_url?: string;
  audio_url?: string;
  duration_sec?: number;
  source_platform?: string;
}

export interface SearchStreamOption {
  platform: string;
  audio_url?: string;
  audioUrl?: string;
  id?: string;
}

export interface FusedTrack extends Track {
  canonicalArtist: string;
  canonicalTitle: string;
  confidenceScore: number;
  sourceStreams: Array<SearchStreamOption>;
  available_streams?: Array<SearchStreamOption>;
  relevanceScore?: number;
  relevance_score?: number;
  popularity?: number;
}

export interface SearchArtist {
  id?: string;
  name: string;
  image?: string;
  listeners?: string;
  followers?: number;
  popularity?: number;
  score: number;
}

export interface SearchAlbum {
  id?: string;
  name: string;
  artist: string;
  cover_url?: string;
  release_year?: string;
  release_type?: string;
  track_count?: number;
  score: number;
}

export type TopResultEntity =
  | { type: 'Artist'; item: SearchArtist }
  | { type: 'Album'; item: SearchAlbum }
  | { type: 'Track'; item: FusedTrack }
  | { type: 'Playlist'; item: Playlist };

export interface FuzzyCorrection {
  original_query: string;
  corrected_query: string;
  similarity: number;
  confidence: 'high' | 'medium' | 'low' | string;
}

export interface UnifiedSearchSectionedResponse {
  query: string;
  normalized_query: string;
  top_result?: TopResultEntity | null;
  artists: SearchArtist[];
  tracks: FusedTrack[];
  albums: SearchAlbum[];
  did_you_mean?: FuzzyCorrection | null;
}

/**
 * Normalized result of a single yt-dlp extraction (YouTube / YouTube Music /
 * Bandcamp). `streamUrl` is an opaque direct media URL — feed it to the player
 * / HTTP client whole, never string-mangle it.
 */
export type StreamSourceType =
  | 'rustypipe'
  | 'youtube_music'
  | 'ytdlp_direct'
  | 'ytdlp_search'
  | 'hifi'
  | 'cache'
  | 'soundcloud'
  | 'spotify'
  | 'bandcamp'
  | 'local'
  | 'other';

export interface ResolvedTrack {
  streamUrl: string;
  title: string;
  artist: string;
  thumbnail?: string | null;
  durationSec?: number | null;
  source: string;
  sourceType?: StreamSourceType | null;
  headers: Record<string, string>;
}

export interface Playlist {
  id: string;
  title: string;
  titleAr?: string;
  desc: string;
  descAr?: string;
  coverUrl?: string;
  tracks: number[]; // legacy: indices into a removed track pool (always resolve to nothing)
  customTracks?: Track[]; // dynamically added custom tracks
  createdAt?: string;
  author?: string;
  isFolder?: boolean;
  folderId?: string | null;
  isPublic?: boolean;
}

/** Album payload for context menus / album navigation targets. */
export interface AlbumContextData {
  id?: string;
  artist: string;
  name: string;
  coverUrl?: string;
  year?: string;
  type?: 'Album' | 'Single' | 'EP' | 'Compilation';
}

/** Artist payload for context menus / artist navigation targets. */
export interface ArtistContextData {
  name: string;
  imageUrl?: string;
  bio?: string;
  /** Provider id when known (e.g. sc_* for SoundCloud creators). */
  id?: string;
  /** True when the artist entry is a SoundCloud creator page. */
  isSoundCloud?: boolean;
}

/** Typed context-menu opener: payload kind follows the menu type. */
export interface OpenContextMenu {
  (e: React.MouseEvent, type: 'track', data: Track, extraData?: { trackIndex?: number; playlistId?: string }): void;
  (e: React.MouseEvent, type: 'playlist', data: Playlist, extraData?: Playlist[]): void;
  (e: React.MouseEvent, type: 'album', data: AlbumContextData, extraData?: unknown): void;
  (e: React.MouseEvent, type: 'artist', data: ArtistContextData, extraData?: unknown): void;
  (e: React.MouseEvent, type: 'mix', data: DailyMixData): void;
}

export type NavView =
  | 'home'
  | 'search'
  | 'library'
  | 'playlist'
  | 'profile'
  | 'settings'
  | 'stations'
  | 'favorite-artists'
  | 'podcasts'
  | 'artist'
  | 'album'
  | 'new'
  | 'songs'
  | 'browse' | 'browse-spotify' | 'browse-upcoming' | 'browse-events'
  | `browse-genre:${string}` | `browse-spotify:${string}`
  | 'genres'
  | 'subsonic'
  | 'sada-picks'
  | 'track'
  | 'mix';

export interface DailyMixData {
  id: string;
  title: string;
  artistSeed: string;
  coverUrl?: string;
  bgGradient: string;
  description: string;
  tracks: Track[];
}

export interface ArtistPlaylistInfo {
  id: string;
  title: string;
  subtitle: string;
  coverUrl: string;
  tracks?: Track[];
}

export interface ArtistTarget {
  id?: string;
  name: string;
  avatar?: string;
  image?: string;
  headerImage?: string;
  listeners?: string;
  bio?: string;
  source?: 'spotify' | 'youtube' | 'deezer' | 'soundcloud';
}

export interface AlbumTarget {
  id?: string;
  artist: string;
  album: string;
  name?: string;
  coverUrl?: string;
  releaseYear?: string;
  type?: 'Album' | 'Single' | 'EP' | 'Compilation';
  trackCount?: number;
  source?: string;
}

export interface ArtistAlbumItem {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  releaseYear?: string;
  type?: 'Album' | 'Single' | 'EP' | 'Compilation';
  trackCount?: number;
  playcount?: string;
}

/** One item of a YT Music artist-page carousel. */
export interface ArtistShelfItem {
  kind: 'album' | 'playlist' | 'artist' | 'video' | 'other';
  title: string;
  /** YT's own subtitle, e.g. "Single • 2025", "Playlist • Deftones • 1.2M views". */
  subtitle: string;
  browseId?: string | null;
  videoId?: string | null;
  playlistId?: string | null;
  coverUrl: string;
  explicit?: boolean;
}

/** A YT Music artist-page carousel with its own title, in page order. */
export interface ArtistShelf {
  title: string;
  moreId?: string | null;
  moreParams?: string | null;
  items: ArtistShelfItem[];
}

export interface ArtistPageData {
  id?: string;
  /** YT Music carousels (Albums, Singles and EPs, Featured on, Playlists by X, Fans might also like…). */
  shelves?: ArtistShelf[];
  name: string;
  fullName?: string;
  location?: string;
  bio: string;
  monthlyListeners: string;
  playcount: string;
  globalRank?: string;
  verified: boolean;
  isSoundCloudUser?: boolean;
  followersCount?: number;
  followingCount?: number;
  tracksCount?: number;
  likesCount?: number;
  repostsCount?: number;
  headerImage: string;
  avatarImage: string;
  tags: string[];
  popularTracks: Track[];
  userTracks?: Track[];
  likedTracks?: Track[];
  repostTracks?: Track[];
  discography: {
    all: ArtistAlbumItem[];
    popular: ArtistAlbumItem[];
    albums: ArtistAlbumItem[];
    singles: ArtistAlbumItem[];
  };
  artistPlaylists: ArtistPlaylistInfo[];
  similarArtists: Array<{ id: string; name: string; image: string; listeners?: string }>;
  appearsOn: ArtistAlbumItem[];
  discoveredOn: ArtistPlaylistInfo[];
}

export interface TrackPageData {
  id?: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  artistAvatar?: string;
  duration?: string;
  durationSec?: number;
  releaseDate?: string;
  releaseYear?: string;
  playcount?: number;
  listeners?: number;
  bpm?: number;
  rank?: number;
  label?: string;
  copyright?: string;
  genre?: string;
  summary?: string;
  tags?: string[];
  lyrics?: {
    plainLyrics?: string;
    syncedLyrics?: Array<{
      time: number;
      text: string;
      end?: number;
      secondary?: string;
      words?: Array<{ start: number; end: number; text: string }>;
    }>;
    source?: string;
    instrumental?: boolean;
  };
  moreByArtist?: Track[];
  source?: 'soundcloud' | 'spotify' | 'youtube' | 'local' | 'generic';
  soundcloud?: {
    playbackCount?: number;
    likesCount?: number;
    repostsCount?: number;
    commentCount?: number;
    description?: string;
    tagList?: string;
    comments?: SoundCloudComment[];
    waveform?: { samples?: number[] } | number[];
    relatedTracks?: Track[];
  };
  /** Alternate key carrying the same SoundCloud payload (provider variance). */
  scSpecific?: TrackPageData['soundcloud'];
}

export interface AlbumPageData {
  name: string;
  artist: string;
  coverUrl: string;
  artistAvatar?: string;
  /** Empty when unknown — UI renders an empty state, never a guessed date/year. */
  releaseDate?: string;
  releaseYear?: string;
  totalTracks: number;
  /** Empty when no track durations are known. */
  totalDuration?: string;
  type?: 'Album' | 'Single' | 'EP' | 'Compilation';
  label?: string;
  copyright?: string;
  description?: string;
  tracks: Track[];
  moreByArtist: ArtistAlbumItem[];
}

export interface ChartItem {
  name: string;
  artist?: string;
  image: string;
  listeners?: string;
  playcount?: string;
}

export interface ExploreChartsData {
  topArtists: ChartItem[];
  topTracks: Track[];
  topAlbums: ArtistAlbumItem[];
}

export type Language = 'en' | 'ar';

export interface ArtistFollow {
  id: string;
  name: string;
  genre: string;
  initials: string;
  followed: boolean;
  avatarUrl?: string;
  subscribers?: string;
  channelId?: string;
  youtubeUrl?: string;
}

export interface UserStats {
  totalPlays: number;
  followingCount: number;
  followersCount: number;
  streak: number;
}

export interface UserActivity {
  time: string;
  title: string;
  meta: string;
}

export interface UserProfile {
  id: string;
  username: string;
  displayName: string;
  email: string;
  avatar: string;
  bio: string;
  genres: string[];
  followedArtists: ArtistFollow[];
  lastfmConnected: boolean;
  lastfmUsername: string | null;
  lastfmSessionKey: string | null;
  spotifyConnected?: boolean;
  spotifyUsername?: string | null;
  soundcloudConnected?: boolean;
  soundcloudUsername?: string | null;
  onboarded: boolean;
  isAuthenticated: boolean;
  /** Guest mode: local-only browsing without an account (Sonora guest parity).
      Guests skip onboarding; cloud sync stays off until they sign in. */
  guest?: boolean;
  stats: UserStats;
  recentActivity: UserActivity[];
}

export type AuthStep = 'signin' | 'register' | 'register-lastfm' | 'register-spotify' | 'register-soundcloud' | 'forgot-password' | 'set-username';
export type OnboardingStep = 'welcome' | 'avatar' | 'bio' | 'artists' | 'done';

/**
 * Notifications are Jam-only by product decision. 'social' stays because
 * triggerNotification (the banner API JamContext uses) defaults to it;
 * Jam items are identified by appName === 'Jam'.
 */
export type NotificationType = 'jam' | 'social';

export type NotificationAction =
  | { label: string; type: 'play_track' | 'queue_track'; payload?: Track }
  | { label: string; type: 'open_playlist'; payload?: string }
  | { label: string; type: 'open_artist'; payload?: string | ArtistTarget }
  | { label: string; type: 'join_jam' | 'open_view'; payload?: unknown };

export interface AppNotification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  timestamp: number;
  read: boolean;
  appName?: string;
  provider?: 'soundcloud' | 'spotify' | 'youtube' | 'lastfm' | 'jam' | 'sadda';
  track?: Track;
  artist?: string;
  coverUrl?: string;
  avatarUrl?: string;
  action?: NotificationAction | { label: string; onClick?: () => void };
}

export interface MacOSNotificationOptions {
  id?: string;
  title: string;
  message?: string;
  body?: string;
  appName?: string;
  timeLabel?: string;
  icon?: string | React.ReactNode;
  iconBg?: string;
  duration?: number; // duration in ms, default 5000
  type?: NotificationType;
  provider?: 'soundcloud' | 'spotify' | 'youtube' | 'lastfm' | 'jam' | 'sadda';
  coverUrl?: string;
  track?: Track;
  action?: NotificationAction | { label: string; onClick?: () => void };
  onClick?: () => void;
  onClose?: () => void;
  sound?: boolean;
}

export interface ActiveMacOSNotification extends MacOSNotificationOptions {
  id: string;
  timestamp: number;
}

export interface PodcastEpisode {
  id: string;
  title: string;
  author: string;
  description?: string;
  durationSec?: number;
  durationStr: string;
  coverUrl?: string;
  audioUrl?: string;
  publishedDate?: string;
  showTitle?: string;
  showId?: string;
}

export interface PodcastShow {
  id: string;
  title: string;
  author: string;
  description?: string;
  coverUrl: string;
  episodeCount?: number;
  episodes: PodcastEpisode[];
}

export interface PodcastCategory {
  id: string;
  title: string;
  shows: PodcastShow[];
}

export interface PodcastsHomeData {
  featuredShows: PodcastShow[];
  topEpisodes: PodcastEpisode[];
  categories: PodcastCategory[];
}



