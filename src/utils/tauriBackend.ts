import { isSafeExternalUrl } from './urlSafety';
import { createLogger } from '../utils/logger';

const log = createLogger('TauriBackend');

// Check if running inside Tauri Desktop app
export const isTauriEnvironment = (): boolean => {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
};

// Local file -> playable URL helper (asset protocol), re-exported for convenience
import { localFileToPlayableUrl } from './localFile';
export { localFileToPlayableUrl };

export const openExternalUrl = async (url: string) => {
  // Never hand attacker-influenced strings (API-provided externalUrl,
  // server-sent update links) to the OS opener unchecked.
  if (!url || !isSafeExternalUrl(url)) {
    log.warn('Blocked unsafe external URL', { url });
    return;
  }
  if (isTauriEnvironment()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_external_url', { url });
      return;
    } catch (e) {
      log.warn('Failed to open external browser via tauri open_external_url:', e);
    }
  }
  try {
    window.open(url, '_blank', 'noopener,noreferrer');
  } catch {
    window.location.href = url;
  }
};

import {
  isBandcampUrl as backend_isBandcampUrl,
  resolveStreamUrl as backend_resolveStreamUrl,
  resolveDownloadStream as backend_resolveDownloadStream,
  resolveAudioStreamDetailed as backend_resolveAudioStreamDetailed,
  resolveAudioStreamOutcome as backend_resolveAudioStreamOutcome,
  prefetchAudioStream as backend_prefetchAudioStream,
  evictStreamCache as backend_evictStreamCache,
  fetchLyrics as backend_fetchLyrics,
  fetchImageBase64 as backend_fetchImageBase64,
  resolveSpotifyWebTrack as backend_resolveSpotifyWebTrack,
  resolveTracksIdentities as backend_resolveTracksIdentities,
  resolveTrackMetadata as backend_resolveTrackMetadata,
} from './backend/audio';
import {
  searchTracks as backend_searchTracks,
  searchUnified as backend_searchUnified,
  fuzzyCorrectQuery as backend_fuzzyCorrectQuery,
  rankAndSectionSearchResults as backend_rankAndSectionSearchResults,
  searchYouTubeMusicWeb as backend_searchYouTubeMusicWeb,
  searchSpotify as backend_searchSpotify,
} from './backend/search';
import {
  spotifySonoraSetTrackSaved as backend_spotifySonoraSetTrackSaved,
  spotifySonoraTrackRadio as backend_spotifySonoraTrackRadio,
  fetchSpotifyPlaylist as backend_fetchSpotifyPlaylist,
  fetchSpotifyPlaylistDetails as backend_fetchSpotifyPlaylistDetails,
  fetchSpotifyUserLibrary as backend_fetchSpotifyUserLibrary,
  exchangeSpotifyPkceCode as backend_exchangeSpotifyPkceCode,
  startSpotifyPkceAuth as backend_startSpotifyPkceAuth,
  spotifySonoraStatus as backend_spotifySonoraStatus,
  spotifySonoraRestore as backend_spotifySonoraRestore,
  spotifySonoraLogin as backend_spotifySonoraLogin,
  spotifySonoraLogout as backend_spotifySonoraLogout,
  spotifySonoraSearch as backend_spotifySonoraSearch,
  spotifySonoraSavedTracks as backend_spotifySonoraSavedTracks,
  refreshSpotifyToken as backend_refreshSpotifyToken,
  getSpotifyWebToken as backend_getSpotifyWebToken,
  getSpotifyAccessToken as backend_getSpotifyAccessToken,
  getSpotifyPlaybackStatus as backend_getSpotifyPlaybackStatus,
  fetchSpotifyArtist as backend_fetchSpotifyArtist,
} from './backend/spotify';
import {
  saveShelfSnapshot as backend_saveShelfSnapshot,
  getShelfSnapshot as backend_getShelfSnapshot,
  scrobbleTrack as backend_scrobbleTrack,
  saveAppSetting as backend_saveAppSetting,
  deleteAppSetting as backend_deleteAppSetting,
  getAppSetting as backend_getAppSetting,
  getAppSettings as backend_getAppSettings,
  getImageCacheSize as backend_getImageCacheSize,
  clearImageCache as backend_clearImageCache,
  kvGet as backend_kvGet,
  kvSet as backend_kvSet,
  kvDelete as backend_kvDelete,
  logPlayEvent as backend_logPlayEvent,
  getJumpBackIn as backend_getJumpBackIn,
  getFavouriteArtistsRecs as backend_getFavouriteArtistsRecs,
  getRecentsRecs as backend_getRecentsRecs,
  getShelfCache as backend_getShelfCache,
  setShelfCache as backend_setShelfCache,
  invalidateShelfCache as backend_invalidateShelfCache,
  computeSignalWeight as backend_computeSignalWeight,
} from './backend/library';
import {
  downloadTrack as backend_downloadTrack,
  setDiscordJamCode as backend_setDiscordJamCode,
  setDiscordPrefs as backend_setDiscordPrefs,
  setMprisShuffle as backend_setMprisShuffle,
  setMprisRepeat as backend_setMprisRepeat,
  updateDiscordPresence as backend_updateDiscordPresence,
  onDeepLink as backend_onDeepLink,
  clearDiscordPresence as backend_clearDiscordPresence,
  downloadAlbum as backend_downloadAlbum,
  onDownloadProgress as backend_onDownloadProgress,
} from './backend/social';
import {
  startSoundCloudPkceAuth as backend_startSoundCloudPkceAuth,
  searchSoundCloudTracks as backend_searchSoundCloudTracks,
  searchSoundCloudPlaylists as backend_searchSoundCloudPlaylists,
  searchSoundCloudUsers as backend_searchSoundCloudUsers,
  getSoundCloudStreamUrl as backend_getSoundCloudStreamUrl,
  getSoundCloudTrackDetails as backend_getSoundCloudTrackDetails,
  getSoundCloudPlaylist as backend_getSoundCloudPlaylist,
  getSoundCloudUserTracks as backend_getSoundCloudUserTracks,
  downloadSoundCloudTrack as backend_downloadSoundCloudTrack,
  getSoundCloudTrackComments as backend_getSoundCloudTrackComments,
  getSoundCloudRelatedTracks as backend_getSoundCloudRelatedTracks,
  getSoundCloudUserProfile as backend_getSoundCloudUserProfile,
  getSoundCloudUserLikes as backend_getSoundCloudUserLikes,
  getSoundCloudFullUserPage as backend_getSoundCloudFullUserPage,
  searchSoundCloudTracksFiltered as backend_searchSoundCloudTracksFiltered,
  fetchMySoundCloudLibrary as backend_fetchMySoundCloudLibrary,
} from './backend/soundcloud';
import {
  scanLocalMusicFolder as backend_scanLocalMusicFolder,
  pickMusicFolder as backend_pickMusicFolder,
  getStartupAudioFiles as backend_getStartupAudioFiles,
  subsonicTest as backend_subsonicTest,
  subsonicArtists as backend_subsonicArtists,
  subsonicArtistAlbums as backend_subsonicArtistAlbums,
  subsonicAlbumTracks as backend_subsonicAlbumTracks,
} from './backend/local';
import {
  resolveYouTubePlaylist as backend_resolveYouTubePlaylist,
  fetchArtistPage as backend_fetchArtistPage,
  fetchAlbumPage as backend_fetchAlbumPage,
  fetchExploreCharts as backend_fetchExploreCharts,
  fetchYTMusicHome as backend_fetchYTMusicHome,
  fetchYTMusicHomePaged as backend_fetchYTMusicHomePaged,
  fetchYTMusicGenres as backend_fetchYTMusicGenres,
  fetchYTMusicGenrePage as backend_fetchYTMusicGenrePage,
  getYTMusicRegion as backend_getYTMusicRegion,
  setYTMusicRegion as backend_setYTMusicRegion,
  clearYTMusicRegion as backend_clearYTMusicRegion,
  fetchTrackRadio as backend_fetchTrackRadio,
  fetchPodcastsHome as backend_fetchPodcastsHome,
  fetchPodcastShow as backend_fetchPodcastShow,
  resolveYTMusicArtist as backend_resolveYTMusicArtist,
} from './backend/youtube';
import {
  getLogDir as backend_getLogDir,
  getEqPresets as backend_getEqPresets,
  getLoudnessGain as backend_getLoudnessGain,
  getSpectrumConfig as backend_getSpectrumConfig,
  checkAppUpdate as backend_checkAppUpdate,
  downloadAndApplyUpdate as backend_downloadAndApplyUpdate,
  setLaunchOnLogin as backend_setLaunchOnLogin,
  getLaunchOnLogin as backend_getLaunchOnLogin,
  testHifiEndpoint as backend_testHifiEndpoint,
  getHifiStatus as backend_getHifiStatus,
  ensureHifiRunning as backend_ensureHifiRunning,
} from './backend/system';
import {
  fetchDeezerApi as backend_fetchDeezerApi,
  proxyHttpJson as backend_proxyHttpJson,
} from './backend/deezer';

export class TauriBackendService {
  static isBandcampUrl = backend_isBandcampUrl;
  static resolveStreamUrl = backend_resolveStreamUrl;
  static resolveDownloadStream = backend_resolveDownloadStream;
  static resolveAudioStreamDetailed = backend_resolveAudioStreamDetailed;
  static resolveAudioStreamOutcome = backend_resolveAudioStreamOutcome;
  static prefetchAudioStream = backend_prefetchAudioStream;
  static evictStreamCache = backend_evictStreamCache;
  static fetchLyrics = backend_fetchLyrics;
  static fetchImageBase64 = backend_fetchImageBase64;
  static resolveSpotifyWebTrack = backend_resolveSpotifyWebTrack;
  static resolveTracksIdentities = backend_resolveTracksIdentities;
  static resolveTrackMetadata = backend_resolveTrackMetadata;
  static searchTracks = backend_searchTracks;
  static searchUnified = backend_searchUnified;
  static fuzzyCorrectQuery = backend_fuzzyCorrectQuery;
  static rankAndSectionSearchResults = backend_rankAndSectionSearchResults;
  static searchYouTubeMusicWeb = backend_searchYouTubeMusicWeb;
  static searchSpotify = backend_searchSpotify;
  static spotifySonoraSetTrackSaved = backend_spotifySonoraSetTrackSaved;
  static spotifySonoraTrackRadio = backend_spotifySonoraTrackRadio;
  static fetchSpotifyPlaylist = backend_fetchSpotifyPlaylist;
  static fetchSpotifyPlaylistDetails = backend_fetchSpotifyPlaylistDetails;
  static fetchSpotifyUserLibrary = backend_fetchSpotifyUserLibrary;
  static exchangeSpotifyPkceCode = backend_exchangeSpotifyPkceCode;
  static startSpotifyPkceAuth = backend_startSpotifyPkceAuth;
  static spotifySonoraStatus = backend_spotifySonoraStatus;
  static spotifySonoraRestore = backend_spotifySonoraRestore;
  static spotifySonoraLogin = backend_spotifySonoraLogin;
  static spotifySonoraLogout = backend_spotifySonoraLogout;
  static spotifySonoraSearch = backend_spotifySonoraSearch;
  static spotifySonoraSavedTracks = backend_spotifySonoraSavedTracks;
  static refreshSpotifyToken = backend_refreshSpotifyToken;
  static getSpotifyWebToken = backend_getSpotifyWebToken;
  static getSpotifyAccessToken = backend_getSpotifyAccessToken;
  static getSpotifyPlaybackStatus = backend_getSpotifyPlaybackStatus;
  static fetchSpotifyArtist = backend_fetchSpotifyArtist;
  static saveShelfSnapshot = backend_saveShelfSnapshot;
  static getShelfSnapshot = backend_getShelfSnapshot;
  static scrobbleTrack = backend_scrobbleTrack;
  static saveAppSetting = backend_saveAppSetting;
  static deleteAppSetting = backend_deleteAppSetting;
  static getAppSetting = backend_getAppSetting;
  static getAppSettings = backend_getAppSettings;
  static getImageCacheSize = backend_getImageCacheSize;
  static clearImageCache = backend_clearImageCache;
  static kvGet = backend_kvGet;
  static kvSet = backend_kvSet;
  static kvDelete = backend_kvDelete;
  static logPlayEvent = backend_logPlayEvent;
  static getJumpBackIn = backend_getJumpBackIn;
  static getFavouriteArtistsRecs = backend_getFavouriteArtistsRecs;
  static getRecentsRecs = backend_getRecentsRecs;
  static getShelfCache = backend_getShelfCache;
  static setShelfCache = backend_setShelfCache;
  static invalidateShelfCache = backend_invalidateShelfCache;
  static computeSignalWeight = backend_computeSignalWeight;
  static downloadTrack = backend_downloadTrack;
  static setDiscordJamCode = backend_setDiscordJamCode;
  static setDiscordPrefs = backend_setDiscordPrefs;
  static setMprisShuffle = backend_setMprisShuffle;
  static setMprisRepeat = backend_setMprisRepeat;
  static updateDiscordPresence = backend_updateDiscordPresence;
  static onDeepLink = backend_onDeepLink;
  static clearDiscordPresence = backend_clearDiscordPresence;
  static downloadAlbum = backend_downloadAlbum;
  static onDownloadProgress = backend_onDownloadProgress;
  static startSoundCloudPkceAuth = backend_startSoundCloudPkceAuth;
  static searchSoundCloudTracks = backend_searchSoundCloudTracks;
  static searchSoundCloudPlaylists = backend_searchSoundCloudPlaylists;
  static searchSoundCloudUsers = backend_searchSoundCloudUsers;
  static getSoundCloudStreamUrl = backend_getSoundCloudStreamUrl;
  static getSoundCloudTrackDetails = backend_getSoundCloudTrackDetails;
  static getSoundCloudPlaylist = backend_getSoundCloudPlaylist;
  static getSoundCloudUserTracks = backend_getSoundCloudUserTracks;
  static downloadSoundCloudTrack = backend_downloadSoundCloudTrack;
  static getSoundCloudTrackComments = backend_getSoundCloudTrackComments;
  static getSoundCloudRelatedTracks = backend_getSoundCloudRelatedTracks;
  static getSoundCloudUserProfile = backend_getSoundCloudUserProfile;
  static getSoundCloudUserLikes = backend_getSoundCloudUserLikes;
  static getSoundCloudFullUserPage = backend_getSoundCloudFullUserPage;
  static searchSoundCloudTracksFiltered = backend_searchSoundCloudTracksFiltered;
  static fetchMySoundCloudLibrary = backend_fetchMySoundCloudLibrary;
  static scanLocalMusicFolder = backend_scanLocalMusicFolder;
  static pickMusicFolder = backend_pickMusicFolder;
  static getStartupAudioFiles = backend_getStartupAudioFiles;
  static subsonicTest = backend_subsonicTest;
  static subsonicArtists = backend_subsonicArtists;
  static subsonicArtistAlbums = backend_subsonicArtistAlbums;
  static subsonicAlbumTracks = backend_subsonicAlbumTracks;
  static resolveYouTubePlaylist = backend_resolveYouTubePlaylist;
  static fetchArtistPage = backend_fetchArtistPage;
  static fetchAlbumPage = backend_fetchAlbumPage;
  static fetchExploreCharts = backend_fetchExploreCharts;
  static fetchYTMusicHome = backend_fetchYTMusicHome;
  static fetchYTMusicHomePaged = backend_fetchYTMusicHomePaged;
  static fetchYTMusicGenres = backend_fetchYTMusicGenres;
  static fetchYTMusicGenrePage = backend_fetchYTMusicGenrePage;
  static getYTMusicRegion = backend_getYTMusicRegion;
  static setYTMusicRegion = backend_setYTMusicRegion;
  static clearYTMusicRegion = backend_clearYTMusicRegion;
  static fetchTrackRadio = backend_fetchTrackRadio;
  static fetchPodcastsHome = backend_fetchPodcastsHome;
  static fetchPodcastShow = backend_fetchPodcastShow;
  static resolveYTMusicArtist = backend_resolveYTMusicArtist;
  static getLogDir = backend_getLogDir;
  static getEqPresets = backend_getEqPresets;
  static getLoudnessGain = backend_getLoudnessGain;
  static getSpectrumConfig = backend_getSpectrumConfig;
  static checkAppUpdate = backend_checkAppUpdate;
  static downloadAndApplyUpdate = backend_downloadAndApplyUpdate;
  static setLaunchOnLogin = backend_setLaunchOnLogin;
  static getLaunchOnLogin = backend_getLaunchOnLogin;
  static testHifiEndpoint = backend_testHifiEndpoint;
  static getHifiStatus = backend_getHifiStatus;
  static ensureHifiRunning = backend_ensureHifiRunning;
  static fetchDeezerApi = backend_fetchDeezerApi;
  static proxyHttpJson = backend_proxyHttpJson;
}


export interface UpdateInfo {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_notes: string;
  pub_date: string;
  download_url: string;
}


