import type { Track, Playlist, AlbumContextData, ArtistContextData, DailyMixData } from '../../../types';

export type { AlbumContextData, ArtistContextData } from '../../../types';

export interface ContextMenuState {
  x: number;
  y: number;
  type: 'track' | 'playlist' | 'album' | 'artist' | 'mix';
  mix?: DailyMixData;
  track?: Track;
  /** Playlist row context for track menus (enables Remove from Playlist). */
  trackIndex?: number;
  trackPlaylistId?: string;
  playlist?: Playlist;
  selectedPlaylists?: Playlist[];
  album?: AlbumContextData;
  artist?: ArtistContextData;
}

