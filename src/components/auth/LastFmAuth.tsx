import { Art } from '../common/Art';
import React, { useRef, useState } from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { accountQueryKey, fetchTransientQuery } from '../../services/queryClient';
import { AuthLayout } from './AuthLayout';
import { isTauriEnvironment } from '../../utils/tauriBackend';
import { asBackendError } from '../../utils/backend/errors';
import { Button } from '@pikoloo/darwin-ui';
import { SFSymbol } from '../icons/SFSymbol';
import {
  getLfmAuthToken,
  buildLastfmAuthUrl,
  getLfmSession,
  fetchLfmUserInfo,
  LastfmSession,
} from '../../services/lastfmService';

const log = createLogger('LastFmAuth');

type Phase = 'idle' | 'token' | 'authenticate' | 'waiting' | 'success' | 'error';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export const LastFmAuth: React.FC = () => {
  const { connectLastFm, setAuthStep, user } = useUser();
  const [phase, setPhase] = useState<Phase>('idle');
  const [statusMessage, setStatusMessage] = useState('Connect your Last.fm account to import your profile and scrobble your plays.');
  const [error, setError] = useState<string | null>(null);
  const [profileName, setProfileName] = useState('');
  const [profileAvatar, setProfileAvatar] = useState('');
  const [activeToken, setActiveToken] = useState<string | null>(() => {
    return sessionStorage.getItem('sadda_lfm_pending_token');
  });
  const [authUrl, setAuthUrl] = useState<string | null>(() => sessionStorage.getItem('sadda_lfm_pending_auth_url'));
  const cancelledRef = useRef(false);

  // Restore waiting phase if a pending token exists in sessionStorage
  React.useEffect(() => {
    const pending = sessionStorage.getItem('sadda_lfm_pending_token');
    if (pending && phase === 'idle') {
      setActiveToken(pending);
      setPhase('waiting');
      setStatusMessage('Waiting for browser approval. If this attempt was interrupted, cancel and reconnect.');
    }
  }, []);

  // Open the Last.fm authorization page in the OS default external browser (Chrome/Edge/Firefox).
  const openAuthTab = async (url: string): Promise<void> => {
    if (isTauriEnvironment()) {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_external_url', { url });
      return;
    }

    // Browser fallback
    try {
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      throw new Error('Could not open the authorization tab. Use the link below.');
    }
  };

  const completeAuthWithSession = async (session: LastfmSession) => {
    cancelledRef.current = true;
    sessionStorage.removeItem('sadda_lfm_pending_token');
    sessionStorage.removeItem('sadda_lfm_pending_auth_url');
    setStatusMessage(`Signed in as ${session.username} — importing profile…`);
    let profile = { username: session.username, realName: session.username, avatar: '', playcount: 0 };
    try {
      profile = await fetchTransientQuery(accountQueryKey(user.id, 'lastfm-auth', 'profile'),
        () => fetchLfmUserInfo(session.username));
    } catch (e) {
      log.warn('Could not fetch detailed profile, using session info:', e);
    }

    setProfileName(profile.realName || profile.username);
    setProfileAvatar(profile.avatar);

    log.info('Last.fm auth success', { username: profile.username, hasAvatar: Boolean(profile.avatar) });
    setPhase('success');
    setStatusMessage(`Connected to ${profile.username}!`);

    // 5. Persist identity + session into the app
    connectLastFm({
      username: profile.username,
      realName: profile.realName || profile.username,
      avatar: profile.avatar,
      sessionKey: session.sessionKey,
    });
  };

  // Poll auth.getsession until the user has approved access (or timeout).
  const waitForSession = async (token: string): Promise<LastfmSession | null> => {
    const deadline = Date.now() + 180000; // 3 minutes
    while (!cancelledRef.current && Date.now() < deadline) {
      const { session, rawData } = await getLfmSession(token);
      if (session) return session;
      if (rawData?.message) {
        setStatusMessage(`Waiting for approval… (${rawData.message})`);
      }
      await sleep(2000);
    }
    return null;
  };

  const finishPendingAuth = async () => {
    if (!activeToken) return;
    try {
      const { session } = await getLfmSession(activeToken);
      if (session) await completeAuthWithSession(session);
      else setError('Last.fm approval has not arrived yet. Approve it in your browser, then try again.');
    } catch (err) {
      log.warn('Could not finish Last.fm authorization', err);
      setError(asBackendError(err).detail || 'Could not finish Last.fm authorization.');
    }
  };

  const beginAuth = async () => {
    // If we're already authenticated, proceed to app
    if (phase === 'success') {
      log.info('Last.fm auth completed, proceeding to app');
      setAuthStep(user.isAuthenticated ? 'signin' : 'set-username');
      return;
    }

    cancelledRef.current = false;
    setError(null);

    // 1. Fetch Request Token
    setPhase('token');
    setStatusMessage('Contacting Last.fm…');
    let token: string;
    try {
      token = await getLfmAuthToken();
    } catch (err) {
      log.warn('Last.fm auth token request failed', err);
      const detail = asBackendError(err).detail;
      setPhase('error');
      setError(detail || 'Could not connect to Last.fm. Check your API key and shared secret in Settings → Sources.');
      setStatusMessage('Connection failed.');
      return;
    }

    if (!token) {
      log.error('Failed to obtain Last.fm auth token');
      setPhase('error');
      setError('Could not connect to Last.fm. Check your network connection and try again.');
      setStatusMessage('Connection failed.');
      return;
    }

    // Save token so user can resume if they close the window
    sessionStorage.setItem('sadda_lfm_pending_token', token);
    setActiveToken(token);

    // 2. Open auth URL in the system browser
    setPhase('authenticate');
    const authUrl = buildLastfmAuthUrl(token);
    sessionStorage.setItem('sadda_lfm_pending_auth_url', authUrl);
    setAuthUrl(authUrl);
    setStatusMessage('Opening Last.fm in your browser…');
    try {
      await openAuthTab(authUrl);
    } catch (err) {
      log.warn('Could not open Last.fm authorization URL', err);
      setError('Could not open your browser automatically. Use the authorization link below.');
    }

    // 3. Start polling for session approval
    setPhase('waiting');
    setStatusMessage('Waiting for approval in your browser…');

    const session = await waitForSession(token);

    if (session && !cancelledRef.current) {
      await completeAuthWithSession(session);
    } else if (!cancelledRef.current) {
      log.warn('Last.fm auth session timeout or rejected');
      setPhase('error');
      setError('Authorization timed out or was rejected. Please try again.');
      setStatusMessage('Authorization failed.');
    }
  };

  const handleCancel = () => {
    cancelledRef.current = true;
    sessionStorage.removeItem('sadda_lfm_pending_token');
    sessionStorage.removeItem('sadda_lfm_pending_auth_url');
    setActiveToken(null);
    setAuthUrl(null);
    setPhase('idle');
    setStatusMessage('Connect your Last.fm account to import your profile and scrobble your plays.');
    setError(null);
  };

  return (
    <AuthLayout>
      <div className="text-center space-y-2">
        <h1 className="text-3xl font-special">Connect your Last.fm</h1>
        <p className="text-sm text-ink-muted">We'll create your profile from your Last.fm identity.</p>
      </div>

      <div className="card-surface auth-card">
        <p className="eyebrow">This lets us</p>
        <ul className="space-y-2 text-sm text-ink-muted">
          <li className="flex items-center gap-2">
            <SFSymbol name="checkmark" className="w-4 h-4 text-emerald-500 shrink-0" />
            Log you in with your Last.fm account
          </li>
          <li className="flex items-center gap-2">
            <SFSymbol name="checkmark" className="w-4 h-4 text-emerald-500 shrink-0" />
            Import your profile picture and name
          </li>
          <li className="flex items-center gap-2">
            <SFSymbol name="checkmark" className="w-4 h-4 text-emerald-500 shrink-0" />
            Scrobble what you listen to automatically
          </li>
        </ul>

        {phase === 'success' && profileAvatar ? (
          <div className="flex justify-center">
            <Art src={profileAvatar} alt={profileName} className="w-16 h-16 rounded-full object-cover border border-line" />
          </div>
        ) : phase === 'success' ? (
          <div className="flex justify-center">
            <div className="w-16 h-16 rounded-full flex items-center justify-center text-xl font-semibold bg-surface-hover text-ink">
              {profileName.slice(0, 2).toUpperCase()}
            </div>
          </div>
        ) : null}

        {error && (
          <div className="text-xs text-center font-medium rounded-xl px-3 py-2" style={{ background: 'rgba(239,68,68,0.1)', color: '#EF4444' }}>
            {error}
          </div>
        )}
        <p aria-live="polite" className="text-xs text-center text-ink-muted">{statusMessage}</p>

        {authUrl && phase !== 'success' && (
          <a href={authUrl} target="_blank" rel="noopener noreferrer" className="text-sm text-link underline break-all"
            onClick={(event) => {
              if (!isTauriEnvironment()) return;
              event.preventDefault();
              void openAuthTab(authUrl).catch((err) => {
                log.warn('Could not open Last.fm authorization URL from link', err);
                setError('Could not open your browser. Copy the authorization link into a browser.');
              });
            }}>
            Open Last.fm authorization
          </a>
        )}

        <div className="space-y-3">
          {phase === 'waiting' || phase === 'token' || phase === 'authenticate' || (phase === 'error' && activeToken) ? (
            <>
              {phase !== 'error' && (
                <Button
                  type="button"
                  variant="destructive"
                  size="lg"
                  disabled
                  loading
                  loadingText="Waiting for approval…"
                  className="w-full !bg-[#D51007] opacity-70"
                />
              )}
              {phase === 'waiting' && activeToken && (
                <Button type="button" variant="secondary" size="lg" onClick={() => void finishPendingAuth()} className="w-full">
                  I&apos;ve Approved on Last.fm
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                size="lg"
                onClick={handleCancel}
                className="w-full"
              >
                Cancel
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant={phase === 'success' ? 'primary' : 'destructive'}
              size="lg"
              onClick={beginAuth}
              className={`w-full ${phase !== 'success' ? '!bg-[#D51007] hover:!bg-[#b30d06]' : ''}`}
            >
              {phase === 'success' ? 'Connected — Continue' : 'Connect with Last.fm'}
            </Button>
          )}
        </div>
      </div>

      <p className="text-center text-sm">
        <button
          onClick={() => { log.debug('Navigate: register'); setAuthStep('register'); }}
          className="text-link hover:underline font-medium cursor-pointer"
        >
          ← Use email instead
        </button>
      </p>
    </AuthLayout>
  );
};
