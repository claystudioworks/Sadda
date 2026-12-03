import { Art } from '../common/Art';
import React, { useState, useEffect } from 'react';
import { useUser } from '../../context/UserContext';
import { usePlayerStatic } from '../../context/PlayerContext';
import { createLogger } from '../../utils/logger';
import { accountQueryKey, fetchTransientQuery } from '../../services/queryClient';
import { AuthLayout } from './AuthLayout';
import { openExternalUrl, TauriBackendService } from '../../utils/tauriBackend';
import { Button, Input } from '@pikoloo/darwin-ui';
import type { Track } from '../../types';
import { SFSymbol } from '../icons/SFSymbol';

const log = createLogger('SoundCloudAuth');

export const SoundCloudAuth: React.FC = () => {
  const { connectSoundCloud, setAuthStep, user } = useUser();
  const { bulkAddLikedTracks, bulkCreatePlaylists, getOrCreateFolder } = usePlayerStatic();
  const [userInput, setUserInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [successInfo, setSuccessInfo] = useState<{ profileName: string; likesCount: number; repostsCount?: number; playlistsCount: number; avatarUrl?: string } | null>(null);

  const isInputValid = userInput.trim().length >= 2;
  const isInputError = userInput.length > 0 && !isInputValid;

  useEffect(() => {
    TauriBackendService.getAppSetting('soundcloud_user_input')
      .then((val) => {
        if (val) setUserInput(val);
      })
      .catch((err) => log.debug('Reading saved SoundCloud user failed', err));
  }, []);

  const handleAuthenticate = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanInput = userInput.trim();
    if (!cleanInput) return;

    setIsLoading(true);
    setErrorMessage('');

    try {
      log.info('Fetching SoundCloud library');
      const libraryData = await fetchTransientQuery(accountQueryKey(user.id, 'soundcloud-auth', 'library'),
        () => TauriBackendService.fetchMySoundCloudLibrary(cleanInput));

      if (!libraryData) {
        throw new Error('Could not resolve SoundCloud user profile. Please check the username or link.');
      }

      await TauriBackendService.saveAppSetting('soundcloud_user_input', cleanInput);
      if (libraryData.profile) {
        await TauriBackendService.saveAppSetting('soundcloud_user_profile', JSON.stringify(libraryData.profile));
      }

      const profileName = libraryData.profile?.username || cleanInput;
      const avatarUrl = libraryData.profile?.avatarUrl;
      const likesList = libraryData.likes || [];
      const repostsList = libraryData.reposts || [];
      const playlistsList = libraryData.playlists || [];
      const likesCount = likesList.length;
      const repostsCount = repostsList.length;
      const playlistsCount = playlistsList.length;

      // Ensure SoundCloud Folder exists
      const scFolderId = getOrCreateFolder('SoundCloud', 'ساوند كلاود');

      // Create / Update Playlists inside SoundCloud folder
      const allToCreate: Array<{
        title: string;
        titleAr?: string;
        desc?: string;
        descAr?: string;
        coverUrl?: string;
        initialCustomTracks?: Track[];
        folderId?: string | null;
      }> = [];

      if (likesList.length > 0) {
        allToCreate.push({
          title: 'SoundCloud Likes',
          titleAr: 'إعجابات ساوند كلاود',
          desc: 'Your SoundCloud liked tracks',
          descAr: 'الأغاني المفضلة من حسابك على ساوند كلاود',
          coverUrl: likesList[0]?.coverUrl || undefined,
          initialCustomTracks: likesList,
          folderId: scFolderId,
        });
      }

      if (repostsList.length > 0) {
        allToCreate.push({
          title: 'SoundCloud Reposts',
          titleAr: 'إعادات نشر ساوند كلاود',
          desc: 'Your SoundCloud reposted tracks and stream',
          descAr: 'المقاطع المعاد نشرها من حسابك على ساوند كلاود',
          coverUrl: repostsList[0]?.coverUrl || undefined,
          initialCustomTracks: repostsList,
          folderId: scFolderId,
        });
      }

      if (Array.isArray(playlistsList)) {
        for (const pl of playlistsList) {
          if (pl.title) {
            allToCreate.push({
              title: pl.title,
              desc: pl.description || 'Imported from SoundCloud',
              coverUrl: pl.artwork_url || undefined,
              initialCustomTracks: pl.tracks || [],
              folderId: scFolderId,
            });
          }
        }
      }

      if (allToCreate.length > 0) {
        bulkCreatePlaylists(allToCreate, scFolderId);
      }

      const allTracks = [...likesList, ...repostsList];
      if (allTracks.length > 0) {
        bulkAddLikedTracks(allTracks);
      }

      connectSoundCloud({
        username: profileName,
        displayName: profileName,
        avatar: avatarUrl,
      });

      setSuccessInfo({ profileName, likesCount, repostsCount, playlistsCount, avatarUrl });
      setIsLoading(false);
    } catch (err) {
      log.warn('SoundCloud authentication error:', err);
      setErrorMessage(err instanceof Error ? err.message : String(err ?? '') || 'Connection failed.');
      setIsLoading(false);
    }
  };

  return (
    <AuthLayout>
      <div className="text-center space-y-2">
        <h1 className="text-3xl font-special">Connect your SoundCloud</h1>
        <p className="text-sm text-ink-muted">
          Sync your tracks, likes, reposts and playlists.
        </p>
      </div>

      <div className="card-surface ak-frame ak-frame-2xl/6 space-y-5">
        {!successInfo ? (
          <form onSubmit={handleAuthenticate} className="flex flex-col gap-4">
            <div className="space-y-1.5 text-start">
              <label className="block text-xs font-semibold text-ink-muted">
                SoundCloud Username / Profile Link
              </label>
              <Input
                size="lg"
                placeholder="e.g. soundcloud.com/username OR @username"
                value={userInput}
                onChange={(e) => setUserInput(e.target.value)}
                error={isInputError}
                success={isInputValid}
                required
                autoFocus
              />
            </div>

            {errorMessage && (
              <div className="ak-frame ak-frame-xl/3 bg-red-500/10 ak-frame-border border-red-500/30 text-red-400 text-xs flex items-center justify-center gap-2">
                <SFSymbol name="exclamationmark.triangle" className="w-4 h-4 shrink-0" />
                {errorMessage}
              </div>
            )}

            <Button
              type="submit"
              variant="secondary"
              size="lg"
              disabled={isLoading}
              loading={isLoading}
              loadingText="Resolving Profile & Syncing Library..."
              className="w-full !bg-orange-500 hover:!bg-orange-600 !text-white !border-0 font-semibold"
            >
              Connect &amp; Sync SoundCloud Library
            </Button>
          </form>
        ) : (
          <div className="space-y-4 text-center py-2">
            {successInfo.avatarUrl ? (
              <Art
                src={successInfo.avatarUrl}
                alt={successInfo.profileName}
                className="w-16 h-16 rounded-full mx-auto object-cover border-2 border-orange-500"
              />
            ) : (
              <div className="w-16 h-16 rounded-full mx-auto flex items-center justify-center bg-orange-500/20 text-orange-400 border border-orange-500/30">
                <SFSymbol name="checkmark" className="w-8 h-8" />
              </div>
            )}
            <div>
              <h2 className="text-xl font-semibold text-orange-400">Connected as {successInfo.profileName}!</h2>
              <p className="text-xs mt-1 text-ink-muted">
                Successfully synced {successInfo.likesCount} liked tracks{successInfo.repostsCount ? `, ${successInfo.repostsCount} reposts` : ''} &amp; {successInfo.playlistsCount} playlists.
              </p>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              onClick={() => setAuthStep(user.isAuthenticated ? 'signin' : 'register')}
              className="w-full !bg-orange-500 hover:!bg-orange-600 !text-white !border-0 font-normal"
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
