import React, { useState, useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { accountQueryKey, fetchTransientQuery } from '../../services/queryClient';
import { useUser } from '../../context/UserContext';
import { usePlayerStatic } from '../../context/PlayerContext';
import { createLogger } from '../../utils/logger';
import { AuthLayout } from './AuthLayout';
import { isTauriEnvironment, openExternalUrl, TauriBackendService } from '../../utils/tauriBackend';
import { asBackendError, backendErrorMessage } from '../../utils/backend/errors';
import { Button } from '@pikoloo/darwin-ui';
import { SFSymbol } from '../icons/SFSymbol';
import type { Track } from '../../types';

const log = createLogger('SpotifyAuth');

function spotifyAuthMessage(err: unknown): string {
  const error = asBackendError(err);
  return error.detail
    ? error.detail
    : backendErrorMessage(err);
}

export const SpotifyAuth: React.FC = () => {
  const { connectSpotify, setAuthStep, user } = useUser();
  const { bulkAddLikedTracks, bulkCreatePlaylists, getOrCreateFolder } = usePlayerStatic();
  const [tokenOrCookie, setTokenOrCookie] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [clientIdDraft, setAppClientId] = useState<string>();
  const [appClientSecret, setAppClientSecret] = useState('');
  const authScope = accountQueryKey(user.id, 'spotify-auth');
  const { data: savedClientId } = useQuery({
    queryKey: [...authScope, 'client-id'], queryFn: () => TauriBackendService.getAppSetting('spotify_client_id'),
    staleTime: 0,
    gcTime: 0,
  });
  const appClientId = clientIdDraft ?? savedClientId ?? '';
  const { data: tokenStatus, refetch: refreshTokenStatus } = useQuery({
    queryKey: [...authScope, 'token-status'],
    queryFn: async () => {
      const status = await TauriBackendService.getSpotifyAccessToken();
      return status ? { ok: status.ok, kind: status.kind } : null;
    },
    staleTime: 0,
    gcTime: 0,
  });
  const [credsSaved, setCredsSaved] = useState(false);
  const [successInfo, setSuccessInfo] = useState<{ profileName: string; likesCount: number; playlistsCount: number; albumsCount: number; mode?: 'premium' | 'library'; playbackError?: string | null } | null>(null);
  const { data: sonoraStatus, refetch: refreshSessionStatus } = useQuery({
    queryKey: [...authScope, 'session-status'], queryFn: () => TauriBackendService.spotifySonoraStatus(),
    staleTime: 0,
    gcTime: 0,
  });
  const [authUrl, setAuthUrl] = useState<string | null>(null);

  useEffect(() => {
    TauriBackendService.getAppSetting('spotify_oauth_token')
      .then((tok) => {
        if (tok) setTokenOrCookie(tok);
      })
      .catch((err) => log.debug('Reading saved Spotify token failed', err));
  }, []);
  useEffect(() => {
    let live = true;
    void TauriBackendService.spotifySonoraRestore().then(ok => {
      if (ok && live) void refreshSessionStatus();
    }).catch(err => log.debug('Restoring Spotify session failed', err));
    return () => { live = false; };
  }, [refreshSessionStatus]);

  const handleAuthenticate = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    let cleanInput = tokenOrCookie.trim();
    if (!cleanInput) return;

    setIsLoading(true);
    setErrorMessage('');

    try {
      // Ensure Spotify folder exists
      const spotifyFolderId = getOrCreateFolder('Spotify', 'سبوتيفاي');

      // 1. Check if input contains direct Spotify URLs (playlist, album, track)
      const urlMatches = cleanInput.match(/https?:\/\/open\.spotify\.com\/(playlist|album|track|user)\/[a-zA-Z0-9_-]+/gi) ||
                         cleanInput.match(/spotify:(playlist|album|track|user):[a-zA-Z0-9_-]+/gi);

      if (urlMatches && urlMatches.length > 0) {
        log.info('Direct Spotify URL(s) detected, importing in TS/React...', { count: urlMatches.length });
        let importedPlaylistsCount = 0;
        let importedTracksCount = 0;
        const allToCreate: Array<{ title: string; desc?: string; coverUrl?: string; initialCustomTracks?: Track[]; folderId?: string | null }> = [];

        for (const rawUrl of urlMatches) {
          try {
            if (rawUrl.includes('track/') || rawUrl.includes('spotify:track:')) {
              const trackId = rawUrl.split(/\/track\//i)[1]?.split('?')[0]?.split('/')[0] || rawUrl.replace('spotify:track:', '');
              const singleTrack = await fetchTransientQuery(authScope, () => TauriBackendService.resolveSpotifyWebTrack(trackId));
              if (singleTrack) {
                bulkAddLikedTracks([singleTrack]);
                importedTracksCount++;
              }
            } else {
              const details = await fetchTransientQuery(authScope, () => TauriBackendService.fetchSpotifyPlaylistDetails(rawUrl));
              if (details && details.tracks.length > 0) {
                allToCreate.push({
                  title: details.title || (rawUrl.includes('album') ? 'Spotify Album' : 'Spotify Playlist'),
                  desc: details.description || 'Imported from Spotify',
                  coverUrl: details.coverUrl,
                  initialCustomTracks: details.tracks,
                  folderId: spotifyFolderId,
                });
                importedPlaylistsCount++;
                importedTracksCount += details.tracks.length;
              }
            }
          } catch (itemErr) {
            log.warn('Failed to parse URL item', rawUrl, itemErr);
          }
        }

        if (allToCreate.length > 0) {
          bulkCreatePlaylists(allToCreate, spotifyFolderId);
        }

        if (importedPlaylistsCount > 0 || importedTracksCount > 0) {
          connectSpotify({
            username: 'Spotify User',
            displayName: 'Spotify User',
          });
          setSuccessInfo({
            profileName: 'Spotify',
            likesCount: importedTracksCount,
            playlistsCount: importedPlaylistsCount,
            albumsCount: 0,
          });
          setIsLoading(false);
          return;
        }
      }

      // 2. Fallback: Parse code, token, cookie or user library via backend
      if (cleanInput.includes('code=')) {
        const urlParams = new URLSearchParams(cleanInput.split('?')[1] || cleanInput);
        const code = urlParams.get('code');
        if (code) cleanInput = code;
      } else if (cleanInput.includes('access_token=')) {
        const hashParams = new URLSearchParams(cleanInput.split('#')[1] || cleanInput.split('?')[1] || cleanInput);
        const token = hashParams.get('access_token');
        if (token) cleanInput = token;
      }

      log.info('Fetching Spotify library with credentials...');
      const libraryData = await fetchTransientQuery(authScope, () => TauriBackendService.fetchSpotifyUserLibrary(cleanInput));

      if (!libraryData) {
        throw new Error('Could not connect to Spotify. Please check your internet connection.');
      }

      await TauriBackendService.saveAppSetting('spotify_oauth_token', cleanInput);
      if (libraryData.profile) {
        await TauriBackendService.saveAppSetting('spotify_user_profile', JSON.stringify(libraryData.profile));
      }

      const profileName = libraryData.profile?.displayName || libraryData.profile?.id || 'Spotify User';
      const likesCount = libraryData.likes?.length || 0;
      const playlistsCount = libraryData.playlists?.length || 0;
      const albumsCount = libraryData.savedAlbums?.length || 0;

      const allToCreate: Array<{
        title: string;
        titleAr?: string;
        desc?: string;
        descAr?: string;
        coverUrl?: string;
        initialCustomTracks?: Track[];
        folderId?: string | null;
      }> = [];

      if (libraryData.likes && libraryData.likes.length > 0) {
        allToCreate.push({
          title: 'Spotify Liked Songs',
          titleAr: 'أغاني سبوتيفاي المفضلة',
          desc: 'Your Spotify liked tracks',
          descAr: 'الأغاني المفضلة من حسابك على سبوتيفاي',
          coverUrl: libraryData.likes[0]?.coverUrl || undefined,
          initialCustomTracks: libraryData.likes,
          folderId: spotifyFolderId,
        });
        bulkAddLikedTracks(libraryData.likes);
      }

      if (libraryData.playlists && Array.isArray(libraryData.playlists)) {
        for (const pl of libraryData.playlists) {
          if (pl.title) {
            allToCreate.push({
              title: pl.title,
              desc: pl.description || 'Imported from Spotify',
              coverUrl: pl.coverUrl || undefined,
              initialCustomTracks: pl.tracks || [],
              folderId: spotifyFolderId,
            });
          }
        }
      }

      if (libraryData.savedAlbums && Array.isArray(libraryData.savedAlbums)) {
        for (const alb of libraryData.savedAlbums) {
          if (alb.title) {
            allToCreate.push({
              title: `[Album] ${alb.title}`,
              desc: alb.description || 'Saved Album imported from Spotify',
              coverUrl: alb.coverUrl || undefined,
              initialCustomTracks: alb.tracks || [],
              folderId: spotifyFolderId,
            });
          }
        }
      }

      if (allToCreate.length > 0) {
        bulkCreatePlaylists(allToCreate, spotifyFolderId);
      }

      connectSpotify({
        username: profileName,
        displayName: profileName,
        avatar: libraryData.profile?.avatarUrl,
      });

      if (likesCount === 0 && playlistsCount === 0 && albumsCount === 0) {
        setErrorMessage('Spotify connected! To import your playlists, paste your Spotify Playlist or Profile URL below.');
      } else {
        setSuccessInfo({ profileName, likesCount, playlistsCount, albumsCount });
      }
      setIsLoading(false);
    } catch (err) {
      log.warn('Spotify authentication error:', err);
      setErrorMessage(spotifyAuthMessage(err));
      setIsLoading(false);
    }
  };

  const handle1ClickOAuth = async () => {
    setIsLoading(true);
    setErrorMessage('');
    setAuthUrl(null);
    let unlisten: (() => void) | undefined;

    try {
      if (isTauriEnvironment()) {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen<string>('spotify-auth-url', (event) => setAuthUrl(event.payload));
      }
      if (appClientId.trim()) {
        await TauriBackendService.saveAppSetting('spotify_client_id', appClientId.trim());
      }
      log.info('Starting 1-Click Spotify PKCE OAuth Flow...');
      const libraryData = await TauriBackendService.startSpotifyPkceAuth();

      if (!libraryData) {
        return await handleAuthenticate();
      }
      await refreshSessionStatus();

      const profileName = libraryData.profile?.displayName || libraryData.profile?.id || 'Spotify User';
      const likesCount = libraryData.likes?.length || 0;
      const playlistsCount = libraryData.playlists?.length || 0;
      const albumsCount = libraryData.savedAlbums?.length || 0;

      if (libraryData.likes && libraryData.likes.length > 0) {
        bulkAddLikedTracks(libraryData.likes);
      }

      const spotifyFolderId = getOrCreateFolder('Spotify', 'سبوتيفاي');
      const allToCreate: Array<{ title: string; desc?: string; coverUrl?: string; initialCustomTracks?: Track[]; folderId?: string | null }> = [];

      if (libraryData.playlists && Array.isArray(libraryData.playlists)) {
        for (const pl of libraryData.playlists) {
          if (pl.title) {
            allToCreate.push({
              title: pl.title,
              desc: pl.description || 'Imported from Spotify',
              coverUrl: pl.coverUrl || undefined,
              initialCustomTracks: pl.tracks || [],
              folderId: spotifyFolderId,
            });
          }
        }
      }

      if (libraryData.savedAlbums && Array.isArray(libraryData.savedAlbums)) {
        for (const alb of libraryData.savedAlbums) {
          if (alb.title) {
            allToCreate.push({
              title: `[Album] ${alb.title}`,
              desc: alb.description || 'Saved Album imported from Spotify',
              coverUrl: alb.coverUrl || undefined,
              initialCustomTracks: alb.tracks || [],
              folderId: spotifyFolderId,
            });
          }
        }
      }

      bulkCreatePlaylists(allToCreate, spotifyFolderId);

      if (libraryData.profile) {
        await TauriBackendService.saveAppSetting('spotify_user_profile', JSON.stringify(libraryData.profile));
      }

      connectSpotify({
        username: profileName,
        displayName: profileName,
        avatar: libraryData.profile?.avatarUrl,
      });

      setSuccessInfo({ profileName, likesCount, playlistsCount, albumsCount, mode: libraryData.mode, playbackError: libraryData.playbackError });
      setIsLoading(false);
    } catch (err) {
      log.warn('Spotify 1-click OAuth error:', err);
      setErrorMessage(spotifyAuthMessage(err));
      setIsLoading(false);
    } finally {
      unlisten?.();
      setAuthUrl(null);
    }
  };

  const authLink = authUrl && (
    <a href={authUrl} target="_blank" rel="noopener noreferrer"
      onClick={(event) => {
        if (!isTauriEnvironment()) return;
        event.preventDefault();
        void openExternalUrl(authUrl);
      }}
      className="block text-center text-xs text-emerald-400 underline break-all">
      Open Spotify authorization in your browser
    </a>
  );

  return (
    <AuthLayout>
      <div className="text-center space-y-2">
        <h1 className="text-3xl font-special">Connect your Spotify</h1>
        <p className="text-sm text-ink-muted">Sign in with Spotify to automatically sync your playlists, albums, and liked tracks.</p>
      </div>

      <div className="card-surface ak-frame ak-frame-2xl/6 space-y-5">
        {!successInfo ? (
          <div className="flex flex-col gap-4">
            {/* Shared PKCE login for Premium catalog sessions and free library import. */}
            <div className="text-center space-y-3 ak-frame ak-frame-2xl/5 bg-emerald-500/10 ak-frame-border border-emerald-500/20">
              <h3 className="font-semibold text-base text-emerald-400">Connect Spotify</h3>
              <p className="text-xs text-neutral-400">Import your liked songs, playlists and albums. Premium accounts also connect the Sonora catalog session.</p>
              <p className="text-xs text-neutral-400">The browser opens Spotify authorization and returns to Sadda through 127.0.0.1:8989/login.</p>

              <Button
                type="button"
                variant="secondary"
                size="lg"
                disabled={isLoading}
                loading={isLoading}
                loadingText="Connecting... Please approve in your browser"
                onClick={handle1ClickOAuth}
                className="w-full !bg-emerald-600 hover:!bg-emerald-500 !text-white !border-0 font-medium cursor-pointer"
              >
                Connect Spotify ↗
              </Button>
              {isLoading && <p className="text-xs text-neutral-400">If your browser did not open, use the authorization link below.</p>}
              {isLoading && authLink}
            </div>


            {/* Optional custom app credentials for users with their own Spotify app. */}
            <details className="rounded-2xl border border-neutral-700/40 px-4 py-3 text-start">
              <summary className="text-xs font-semibold text-neutral-300 cursor-pointer select-none">
                Use a custom Spotify Client ID (optional) {tokenStatus ? <span className={tokenStatus.ok ? 'text-emerald-400' : 'text-amber-400'}>· token: {tokenStatus.ok ? tokenStatus.kind : 'unavailable'}</span> : null}
              </summary>
              <p className="text-2xs text-neutral-500 mt-2">
                If you use your own app, register http://127.0.0.1:8989/login as its redirect URI. The Client Secret is only used for optional metadata calls.
              </p>
              <div className="mt-2 space-y-2">
                <input
                  value={appClientId}
                  onChange={(e) => { setAppClientId(e.target.value); setCredsSaved(false); }}
                  placeholder="Client ID"
                  spellCheck={false}
                  className="w-full rounded-xl bg-black/30 border border-neutral-700/60 px-3 py-2 text-xs outline-none focus:border-emerald-500/60"
                />
                <input
                  value={appClientSecret}
                  onChange={(e) => { setAppClientSecret(e.target.value); setCredsSaved(false); }}
                  placeholder="Client Secret (optional for metadata)"
                  type="password"
                  spellCheck={false}
                  className="w-full rounded-xl bg-black/30 border border-neutral-700/60 px-3 py-2 text-xs outline-none focus:border-emerald-500/60"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={isLoading || !appClientId.trim()}
                  onClick={async () => {
                    setErrorMessage('');
                    await TauriBackendService.saveAppSetting('spotify_client_id', appClientId.trim());
                    if (appClientSecret.trim()) {
                      await TauriBackendService.saveAppSetting('spotify_client_secret', appClientSecret.trim());
                    }
                    const status = appClientSecret.trim() ? await refreshTokenStatus() : null;
                    setCredsSaved(true);
                    if (status?.isError || status?.data?.ok === false) setErrorMessage('Token request failed.');
                  }}
                  className="w-full font-medium cursor-pointer"
                >
                  {credsSaved ? (<span className="inline-flex items-center gap-1.5">Saved <SFSymbol name="checkmark" className="w-3.5 h-3.5" /></span>) : 'Save Client ID'}
                </Button>
              </div>
            </details>


            {errorMessage && (
              <div className="ak-frame ak-frame-xl/3 bg-red-500/10 ak-frame-border border-red-500/30 text-red-400 text-xs text-center flex items-center justify-center gap-2">
                <SFSymbol name="exclamationmark.triangle" className="w-4 h-4 shrink-0" />
                {errorMessage}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-4 text-center py-2">
            <div className="w-16 h-16 rounded-full mx-auto flex items-center justify-center bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              <SFSymbol name="checkmark" className="w-8 h-8" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-emerald-400">Connected as {successInfo.profileName}!</h2>
              <p className="text-xs mt-1 text-ink-muted">
                {successInfo.mode === 'premium' && sonoraStatus?.connected
                  ? 'Spotify Premium session connected. Spotify tracks can use native audio.'
                  : 'Spotify library imported. Tracks can play through your other enabled sources.'}
              </p>
              <p className="text-xs mt-1 text-ink-muted">
                Successfully synced {successInfo.likesCount} liked tracks, {successInfo.playlistsCount} playlists &amp; {successInfo.albumsCount} saved albums.
              </p>
              {successInfo.playbackError && <p className="text-xs mt-2 text-amber-400">Premium session could not start: {successInfo.playbackError}</p>}
            </div>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              onClick={() => setAuthStep(user.isAuthenticated ? 'signin' : 'register')}
              className="w-full !bg-emerald-600 hover:!bg-emerald-500 !text-white !border-0 font-normal"
            >
              Continue
            </Button>
          </div>
        )}
      </div>

      <p className="text-center text-sm">
        <button
          onClick={() => setAuthStep('signin')}
          className="text-link hover:underline cursor-pointer font-medium"
        >
          ← Return
        </button>
      </p>
    </AuthLayout>
  );
};

