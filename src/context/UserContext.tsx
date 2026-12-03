import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { matchFollowEntry, isRealArtistId } from '../utils/identity';
import { UserProfile, AuthStep, OnboardingStep, ArtistFollow } from '../types';
import { makeGuestIdentity, isPlaceholderGuest } from '../utils/guestIdentity';
import { createLogger } from '../utils/logger';
import { setStoredLfmSession, clearStoredLfmSession } from '../services/lastfmService';
import { YTMusicService } from '../services/ytMusicService';
import { supabase, isCloudConfigured } from '../services/supabaseClient';
import { SADDA_WEB_URL } from '../services/saddaCloud';
import { accountQueryKey, queryClient } from '../services/queryClient';
import { friendlyAuthError } from '../utils/friendlyError';
import { TauriBackendService } from '../utils/tauriBackend';
import { clearAccountScopedPlainKeys } from '../utils/playlistStorage';
import { isLegacyDemoFollow, mentionsLegacyDemoArtist } from '../utils/legacyDemoData';

const ulog = createLogger('User');

const INITIAL_ARTISTS: ArtistFollow[] = [];

const DEFAULT_USER: UserProfile = {
  id: 'user_default',
  username: '',
  displayName: '',
  email: '',
  avatar: '',
  bio: '',
  genres: [],
  followedArtists: INITIAL_ARTISTS,
  lastfmConnected: false,
  lastfmUsername: null,
  lastfmSessionKey: null,
  spotifyConnected: false,
  spotifyUsername: null,
  soundcloudConnected: false,
  soundcloudUsername: null,
  onboarded: false,
  isAuthenticated: false,
  stats: {
    totalPlays: 0,
    followingCount: 0,
    followersCount: 0,
    streak: 0
  },
  recentActivity: []
};

interface UserContextType {
  user: UserProfile;
  authStep: AuthStep;
  setAuthStep: (step: AuthStep) => void;
  onboardingStep: OnboardingStep | null;
  setOnboardingStep: (step: OnboardingStep) => void;

  // Auth methods
  signIn: (emailOrUsername: string, pass: string) => Promise<boolean>;
  register: (username: string, email: string, pass: string) => Promise<boolean>;
  connectLastFm: (data: { username: string; realName?: string; avatar?: string; sessionKey?: string }) => void;
  connectSpotify: (data: { username: string; displayName?: string; avatar?: string }) => void;
  connectSoundCloud: (data: { username: string; displayName?: string; avatar?: string }) => void;
  confirmLastFmDetails: (username: string, email: string, pass?: string) => Promise<void>;
  forgotPassword: (email: string) => Promise<boolean>;
  signOut: () => void;
  /** Enter local guest mode (no account, no onboarding, remembered). */
  enterGuestMode: () => void;
  /** Leave guest mode for the sign-in screen, keeping the guest's local data. */
  startSignIn: () => void;
  /** False when this build has no cloud backend (accounts unavailable). */
  cloudAvailable: boolean;
  authError: string | null;
  authBusy: boolean;
  clearAuthError: () => void;

  // Profile / Onboarding methods
  updateProfile: (updates: Partial<UserProfile>) => void;
  toggleArtistFollow: (artistId: string, artistName?: string, genre?: string, avatar?: string, channelId?: string) => void;
  addGenre: (genre: string) => void;
  removeGenre: (genre: string) => void;
  completeOnboarding: () => void;
  skipOnboarding: () => void;
  resetOnboarding: () => void;
}

export interface SessionUserInput {
  id: string;
  email?: string;
  user_metadata?: { [key: string]: unknown };
  avatarUrl?: string;
}

/** Profile ids that don't belong to a real account (fresh install, guest). */
function isPlaceholderProfileId(id: string | undefined): boolean {
  return !id || id === DEFAULT_USER.id || id === 'guest';
}

/**
 * Merge a Supabase session user into the local profile. Returns the PREVIOUS
 * object reference when nothing identity-relevant changed, so TOKEN_REFRESHED
 * (which fires with an identical session) does not re-render every
 * useUser() consumer and retrigger downstream effects. Local-only fields
 * (follows, genres, stats) are preserved for the same account or when
 * signing in from a fresh/guest profile, but never carried from one real
 * account into a different one.
 */
export function mergeSessionUser(prev: UserProfile, sbUser: SessionUserInput): UserProfile {
  const email = sbUser.email || '';
  const meta = sbUser.user_metadata || {};
  const username = (typeof meta.username === 'string' ? meta.username : '') || email.split('@')[0] || '';
  const base = prev.id === sbUser.id || isPlaceholderProfileId(prev.id) ? prev : DEFAULT_USER;
  const next = {
    ...base,
    id: sbUser.id,
    email,
    username: username.toLowerCase(),
    displayName: (meta.displayName as string) || username || base.displayName,
    avatar: (meta.avatar as string) || base.avatar || '',
    isAuthenticated: true,
  };
  if (
    prev.id === next.id &&
    prev.email === next.email &&
    prev.username === next.username &&
    prev.displayName === next.displayName &&
    prev.avatar === next.avatar &&
    prev.isAuthenticated === true
  ) {
    return prev;
  }
  return next;
}

const UserContext = createContext<UserContextType | undefined>(undefined);

const STORAGE_KEY = 'sadda_user_profile_v1';
const GUEST_FLAG_KEY = 'sadda_guest';
/** The guest's profile, kept while they visit the sign-in screen. */
const GUEST_PROFILE_KEY = 'sadda_guest_profile_v1';
const CLOUD_OFF_MESSAGE = "Sadda accounts aren't available in this build. You can keep using the app as a guest.";

function makeGuestProfile(): UserProfile {
  // Each install gets its own name + generated avatar ("Velvet Otter"),
  // not a shared "guest" with the same initial.
  const identity = makeGuestIdentity();
  return {
    ...DEFAULT_USER,
    id: 'guest',
    username: identity.username,
    displayName: identity.displayName,
    avatar: identity.avatar,
    email: 'guest@local',
    isAuthenticated: true,
    onboarded: true,
    guest: true,
  };
}

export const UserProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        const sanitizedFollowed = (parsed.followedArtists || []).filter(
          (a: ArtistFollow) => !isLegacyDemoFollow(a.name)
        );
        const sanitizedActivity = (parsed.recentActivity || []).filter(
          (act: { meta?: string }) => !mentionsLegacyDemoArtist(act.meta)
        );
        const sanitizedStats = {
          ...(parsed.stats || DEFAULT_USER.stats),
          totalPlays: parsed.stats?.totalPlays === 50 ? 0 : (parsed.stats?.totalPlays || 0)
        };
        // Upgrade the old shared "guest" placeholder to a unique identity once.
        const identity = isPlaceholderGuest(parsed) ? makeGuestIdentity() : null;
        return {
          ...parsed,
          ...(identity
            ? {
                username: identity.username,
                displayName: identity.displayName,
                avatar: parsed.avatar || identity.avatar,
              }
            : {}),
          stats: sanitizedStats,
          followedArtists: sanitizedFollowed,
          recentActivity: sanitizedActivity
        };
      }
    } catch (e) {
      ulog.warn('Failed to read user profile from localStorage', e);
    }
    // First launch: start straight in the app as a guest. Signing in is an
    // option from Settings, never a gate (local-first).
    try { localStorage.setItem(GUEST_FLAG_KEY, '1'); } catch { /* noop */ }
    return makeGuestProfile();
  });

  const [authStep, setAuthStep] = useState<AuthStep>('signin');
  const [onboardingStep, setOnboardingStep] = useState<OnboardingStep | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const clearAuthError = useCallback(() => setAuthError(null), []);

  // Hydrate the local profile from a real Supabase session (email, username, id).
  const hydrateFromSession = useCallback((sbUser: { id: string; email?: string; user_metadata?: { [key: string]: unknown }; avatarUrl?: string }) => {
    setUser((prev) => mergeSessionUser(prev, sbUser));
  }, []);

  // Restore session on mount + react to auth changes (sign-in/out across the app).
  useEffect(() => {
    let active = true;
    // Guest mode survives restarts (Sonora guest remembered across restarts).
    try {
      if (localStorage.getItem(GUEST_FLAG_KEY) === '1') {
        setUser((prev) => (prev.isAuthenticated ? prev : makeGuestProfile()));
      }
    } catch {}
    if (!isCloudConfigured()) {
      return () => { active = false; };
    }
    supabase.auth.getSession()
      .then(({ data }) => {
        if (active && data.session?.user) hydrateFromSession(data.session.user);
      })
      .catch((e) => ulog.warn('Could not restore the account session', e));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!active) return;
      if (session?.user) {
        hydrateFromSession(session.user);
      } else if (session === null && _event === 'SIGNED_OUT') {
        setUser((prev) => ({ ...prev, isAuthenticated: false }));
      }
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [hydrateFromSession]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
    } catch (e) {
      ulog.warn('Failed to write user profile to localStorage', e);
    }
  }, [user]);

  // Account-scoped data must not survive sign-out or an account switch.
  const previousQueryAccount = useRef(user.id);
  useEffect(() => {
    const previous = previousQueryAccount.current;
    if (previous !== user.id) {
      queryClient.removeQueries({ queryKey: accountQueryKey(previous) });
      previousQueryAccount.current = user.id;
    }
  }, [user.id]);

  // Backfill older entries that predate ID propagation. Run once per launch;
  // failures stay name-keyed and are retried next time.
  const backfillRanRef = useRef(false);
  useEffect(() => {
    if (backfillRanRef.current) return;
    backfillRanRef.current = true;

    const legacy = user.followedArtists
      .filter((a) => a.followed && !isRealArtistId(a.id) && !isRealArtistId(a.channelId))
      .slice(0, 10);
    if (legacy.length === 0) return;

    (async () => {
      for (const entry of legacy) {
        try {
          const resolved = await YTMusicService.resolveArtist(entry.name);
          if (!resolved || !resolved.artistId) continue;
          setUser((prev) => {
            // Upgrade the legacy entry in place with the resolved real id.
            const list = prev.followedArtists.map((art) =>
              art.id === entry.id && art.name === entry.name
                ? {
                    ...art,
                    id: resolved.artistId || art.id,
                    channelId: art.channelId || resolved.artistId,
                    avatarUrl: art.avatarUrl || resolved.avatarUrl,
                    subscribers: art.subscribers || resolved.subscribers,
                  }
                : art,
            );
            // Consolidate: if a real-id entry for the same resolved artist already
            // exists, merge the legacy entry into it and drop the duplicate.
            const isDupOf = (art: ArtistFollow) =>
              art.id === resolved.artistId && art.id !== entry.id;
            if (list.some(isDupOf)) {
              const merged = list
                .filter((art) => art.id !== entry.id || art.id === resolved.artistId)
                .map((art) =>
                  isDupOf(art)
                    ? { ...art, followed: art.followed || entry.followed, genre: art.genre || entry.genre }
                    : art,
                );
              return {
                ...prev,
                followedArtists: merged,
                stats: { ...prev.stats, followingCount: merged.filter((a) => a.followed).length },
              };
            }
            return { ...prev, followedArtists: list };
          });
        } catch {
          // unresolved — stays name-keyed, retry next launch
        }
      }
    })();
     
  }, []);

  useEffect(() => {
    ulog.debug('Auth step changed', { authStep });
  }, [authStep]);

  useEffect(() => {
    ulog.debug('Onboarding step changed', { onboardingStep });
  }, [onboardingStep]);

  const signIn = async (emailOrUsername: string, pass: string): Promise<boolean> => {
    setAuthError(null);
    if (!isCloudConfigured()) {
      setAuthError(CLOUD_OFF_MESSAGE);
      return false;
    }
    const email = emailOrUsername.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setAuthError('Please enter a valid email address (Sadda ID is email-based).');
      return false;
    }
    setAuthBusy(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password: pass });
      if (error) {
        ulog.warn('Sign in failed', { email, error: error.message });
        setAuthError('Invalid email or password.');
        return false;
      }
      if (data.user) {
        ulog.info('Sign in ok', { id: data.user.id });
        hydrateFromSession(data.user);
        return true;
      }
      setAuthError('Sign in failed. Please try again.');
      return false;
    } catch (e) {
      ulog.warn('Sign in exception', e);
      setAuthError('Could not reach the Sadda account service. Check your connection.');
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const register = async (username: string, email: string, pass: string): Promise<boolean> => {
    setAuthError(null);
    if (!isCloudConfigured()) {
      setAuthError(CLOUD_OFF_MESSAGE);
      return false;
    }
    const cleanEmail = email.trim();
    const cleanUser = username.trim();
    setAuthBusy(true);
    try {
      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password: pass,
        options: {
          data: { username: cleanUser, displayName: cleanUser },
        },
      });
      if (error) {
        ulog.warn('Register failed', { error: error.message });
        // Never surface raw Supabase text — map to a friendly string.
        setAuthError(friendlyAuthError(error));
        return false;
      }
      if (data.session?.user) {
        // Email confirmation disabled: session returned immediately.
        ulog.info('Register ok (session)', { id: data.session.user.id });
        hydrateFromSession(data.session.user);
        setOnboardingStep(null);
        setAuthStep('signin');
        return true;
      }
      if (data.user) {
        // Email confirmation required: tell the user to verify.
        ulog.info('Register ok (pending email verification)', { id: data.user.id });
        setAuthError('check_email');
        return false;
      }
      return false;
    } catch (e) {
      ulog.warn('Register exception', e);
      setAuthError('Could not reach the Sadda account service. Check your connection.');
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const connectLastFm = (data: { username: string; realName?: string; avatar?: string; sessionKey?: string }) => {
    const lastfmUser = (data.username || 'user').trim();
    ulog.info('Connect Last.fm', { lastfmUser, hasSession: Boolean(data.sessionKey), hasAvatar: Boolean(data.avatar) });

    if (data.sessionKey) {
      setStoredLfmSession({ sessionKey: data.sessionKey, username: lastfmUser.toLowerCase() });
    }

    setUser(prev => {
      // If a real Sadda ID session exists, keep the real identity and only attach the connector.
      const isRealSession = prev.isAuthenticated && !prev.email.endsWith('.import') && /@/.test(prev.email);
      return {
        ...prev,
        lastfmConnected: true,
        lastfmUsername: lastfmUser.toLowerCase() || 'user',
        lastfmSessionKey: data.sessionKey || prev.lastfmSessionKey,
        avatar: data.avatar || prev.avatar || '',
        bio: prev.bio || '',
        ...(isRealSession
          ? {}
          : {
              username: lastfmUser.toLowerCase() || 'user',
              displayName: data.realName || lastfmUser || 'User',
              email: `${lastfmUser.toLowerCase() || 'user'}@lastfm.import`,
              isAuthenticated: true,
            }),
      };
    });
    setAuthStep('set-username');
  };

  const connectSpotify = (data: { username: string; displayName?: string; avatar?: string }) => {
    const spUser = (data.username || 'spotify_user').trim();
    ulog.info('Connect Spotify', { spUser });
    // Linking only — never silently create a Sadda account. Account creation
    // happens explicitly via Register / SetUsername with a real email.
    setUser(prev => ({
      ...prev,
      spotifyConnected: true,
      spotifyUsername: spUser.toLowerCase(),
      avatar: prev.avatar || data.avatar || '',
    }));
  };

  const connectSoundCloud = (data: { username: string; displayName?: string; avatar?: string }) => {
    const scUser = (data.username || 'soundcloud_user').trim();
    ulog.info('Connect SoundCloud', { scUser });
    // Linking only — never silently create a Sadda account.
    setUser(prev => ({
      ...prev,
      soundcloudConnected: true,
      soundcloudUsername: scUser.toLowerCase(),
      avatar: prev.avatar || data.avatar || '',
    }));
  };

  const confirmLastFmDetails = async (username: string, email: string, pass?: string) => {
    const cleanUsername = (username || '').trim();
    const cleanEmail = (email || '').trim();
    ulog.info('Confirm Last.fm details', { username: cleanUsername, email: cleanEmail, hasPassword: Boolean(pass) });
    // If the user set a Sadda password, create a real account so it actually works.
    // Otherwise keep the local Last.fm-linked profile (no fake password stored).
    if (pass && pass.length >= 6 && isCloudConfigured()) {
      setAuthBusy(true);
      try {
        const { data, error } = await supabase.auth.signUp({
          email: cleanEmail,
          password: pass,
          options: { data: { username: cleanUsername, displayName: cleanUsername } },
        });
        if (error) {
          ulog.warn('Last.fm password setup failed', { error: error.message });
          setAuthError(friendlyAuthError(error));
          return;
        }
        if (data.session?.user) {
          hydrateFromSession(data.session.user);
        } else if (data.user) {
          setAuthError('check_email');
        }
      } catch (e) {
        ulog.warn('Last.fm password setup exception', e);
        setAuthError('Could not reach the Sadda account service. Check your connection.');
        return;
      } finally {
        setAuthBusy(false);
      }
    }
    setUser(prev => ({
      ...prev,
      username: cleanUsername || prev.username,
      displayName: cleanUsername || prev.displayName,
      email: cleanEmail || prev.email,
      isAuthenticated: true,
      onboarded: false
    }));
    setOnboardingStep(null);
  };

  const forgotPassword = async (email: string): Promise<boolean> => {
    setAuthError(null);
    if (!isCloudConfigured()) {
      setAuthError(CLOUD_OFF_MESSAGE);
      return false;
    }
    const cleanEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setAuthError('Please enter a valid email address.');
      return false;
    }
    setAuthBusy(true);
    try {
      // The reset link opens the website's reset page (the desktop app has
      // no handler for a recovery deep link).
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: `${SADDA_WEB_URL}/reset-password`,
      });
      if (error) {
        ulog.warn('forgotPassword failed', { error: error.message });
        setAuthError(friendlyAuthError(error));
        return false;
      }
      setAuthError('reset_sent');
      return true;
    } catch (e) {
      ulog.warn('forgotPassword exception', e);
      setAuthError('Could not reach the Sadda account service. Check your connection.');
      return false;
    } finally {
      setAuthBusy(false);
    }
  };

  const signOut = async () => {
    ulog.info('Sign out', { username: user.username });
    if (isCloudConfigured()) {
      try {
        await supabase.auth.signOut();
      } catch (e) {
        ulog.warn('Supabase signOut failed', e);
      }
    }

    // Drop every account-scoped credential/cache. The OAuth tokens lived in
    // BOTH localStorage and the Tauri settings DB, so clear both stores.
    try {
      await TauriBackendService.spotifySonoraLogout();
      const credentialKeys = [
        'spotify_oauth_token',
        'spotify_refresh_token',
        'spotify_client_id',
        'spotify_client_secret',
        'spotify_token_expires_at',
        'spotify_user_profile',
        'soundcloud_oauth_token',
        'soundcloud_user_input',
        'soundcloud_user_profile',
      ];
      await Promise.all(
        credentialKeys.map((k) => TauriBackendService.deleteAppSetting(k).catch(() => undefined))
      );
    } catch (e) {
      ulog.warn('Failed to clear stored third-party credentials', e);
    }
    clearAccountScopedPlainKeys();
    clearStoredLfmSession();

    try {
      localStorage.removeItem(GUEST_PROFILE_KEY);
    } catch {}
    if (!isCloudConfigured()) {
      // No accounts in this build: "sign out" means a fresh local guest.
      try { localStorage.setItem(GUEST_FLAG_KEY, '1'); } catch {}
      setUser(makeGuestProfile());
    } else {
      setUser(DEFAULT_USER);
      try { localStorage.removeItem(GUEST_FLAG_KEY); } catch {}
    }
    setAuthStep('signin');
    setOnboardingStep(null);
    setAuthError(null);
  };

  const enterGuestMode = () => {
    ulog.info('Entering guest mode');
    try { localStorage.setItem(GUEST_FLAG_KEY, '1'); } catch {}
    // Coming back from the sign-in screen restores the guest's own profile.
    let restored: UserProfile | null = null;
    try {
      const raw = localStorage.getItem(GUEST_PROFILE_KEY);
      if (raw) restored = { ...makeGuestProfile(), ...JSON.parse(raw), isAuthenticated: true, guest: true };
      localStorage.removeItem(GUEST_PROFILE_KEY);
    } catch {}
    setUser(restored || makeGuestProfile());
    setAuthError(null);
  };

  const startSignIn = () => {
    if (!isCloudConfigured()) return;
    ulog.info('Leaving guest mode for sign-in');
    try {
      if (user.guest) localStorage.setItem(GUEST_PROFILE_KEY, JSON.stringify(user));
      localStorage.removeItem(GUEST_FLAG_KEY);
    } catch {}
    setUser({ ...DEFAULT_USER });
    setAuthError(null);
    setAuthStep('signin');
  };

  const updateProfile = (updates: Partial<UserProfile>) => {
    ulog.debug('Update profile', { updates: Object.keys(updates) });
    if (updates.lastfmConnected === false) {
      clearStoredLfmSession();
    }
    setUser(prev => ({
      ...prev,
      ...updates
    }));
  };

  const toggleArtistFollow = (
    artistId: string,
    artistName?: string,
    genre?: string,
    avatar?: string,
    channelId?: string
  ) => {
    ulog.debug('Toggle artist follow', { artistId, artistName, avatar });
    const targetName = (artistName || artistId).trim();

    // Precompute outside the updater (StrictMode double-invokes updaters, so
    // mutating outer flags inside would be an impure side effect).
    const preMatch = matchFollowEntry(user.followedArtists, artistId, targetName);
    const preExisting = preMatch.kind === 'none' ? undefined : user.followedArtists[preMatch.index];
    const wasFollowed: boolean = preExisting ? !preExisting.followed : true;
    const shouldEnrich: boolean = !preExisting ? (!avatar || !channelId) : false;

    setUser(prev => {
      const match = matchFollowEntry(prev.followedArtists, artistId, targetName);
      const existingIdx = match.kind === 'none' ? -1 : match.index;
      // When a legacy name-keyed entry gains a real id, bind it in place.
      const upgradeWithId = match.kind === 'upgrade' ? (artistId || '').trim() : undefined;

      let updatedArtists: ArtistFollow[];
      if (existingIdx >= 0) {
        const current = prev.followedArtists[existingIdx];
        const nextState = !current.followed;
        updatedArtists = prev.followedArtists.map((art, idx) =>
          idx === existingIdx
            ? {
                ...art,
                id: upgradeWithId || art.id,
                channelId: upgradeWithId || channelId || art.channelId,
                followed: nextState,
                avatarUrl: avatar || art.avatarUrl,
                genre: genre || art.genre,
              }
            : art
        );
      } else {
        const newArtist: ArtistFollow = {
          id: artistId,
          name: targetName,
          genre: genre || 'Artist',
          initials: targetName.slice(0, 2).toUpperCase(),
          followed: true,
          avatarUrl: avatar,
          channelId: channelId,
        };
        updatedArtists = [...prev.followedArtists, newArtist];
      }

      const followingCount = updatedArtists.filter(a => a.followed).length;
      return {
        ...prev,
        followedArtists: updatedArtists,
        stats: {
          ...prev.stats,
          followingCount
        }
      };
    });

    // If following and missing avatar/channel metadata, asynchronously resolve via ytmusic-rs
    if (wasFollowed && (shouldEnrich || !avatar)) {
      YTMusicService.resolveArtist(targetName)
        .then((resolved) => {
          if (resolved && (resolved.avatarUrl || resolved.artistId)) {
            setUser((current) => {
              const updated = current.followedArtists.map((art) => {
                // Identity-aware: only touch the entry that matches this artist.
                if (matchFollowEntry([art], artistId, targetName).kind === 'none') return art;
                return {
                  ...art,
                  // Bind a real id onto surviving legacy name-keyed entries.
                  id: !isRealArtistId(art.id) && resolved.artistId ? resolved.artistId : art.id,
                  avatarUrl: art.avatarUrl || resolved.avatarUrl,
                  channelId: art.channelId || resolved.artistId,
                  subscribers: art.subscribers || resolved.subscribers,
                };
              });
              return {
                ...current,
                followedArtists: updated,
              };
            });
          }
        })
        .catch((e) => {
          ulog.debug('Failed to enrich artist with ytmusic-rs:', e);
        });
    }
  };

  const addGenre = (genre: string) => {
    if (!genre.trim()) return;
    ulog.debug('Add genre', { genre });
    setUser(prev => {
      if (prev.genres.includes(genre)) return prev;
      return {
        ...prev,
        genres: [...prev.genres, genre]
      };
    });
  };

  const removeGenre = (genre: string) => {
    ulog.debug('Remove genre', { genre });
    setUser(prev => ({
      ...prev,
      genres: prev.genres.filter(g => g !== genre)
    }));
  };

  const completeOnboarding = () => {
    ulog.debug('Complete onboarding');
    setOnboardingStep(null);
    setUser(prev => ({
      ...prev,
      onboarded: true
    }));
  };

  const skipOnboarding = () => {
    ulog.debug('Skip onboarding');
    setOnboardingStep(null);
    setUser(prev => ({
      ...prev,
      onboarded: true
    }));
  };

  const resetOnboarding = () => {
    ulog.debug('Open profile setup');
    setOnboardingStep('welcome');
  };

  return (
    <UserContext.Provider
      value={{
        user,
        authStep,
        setAuthStep,
        onboardingStep,
        setOnboardingStep,
        signIn,
        register,
        connectLastFm,
        connectSpotify,
        connectSoundCloud,
        confirmLastFmDetails,
        forgotPassword,
        signOut,
        enterGuestMode,
        startSignIn,
        cloudAvailable: isCloudConfigured(),
        authError,
        authBusy,
        clearAuthError,
        updateProfile,
        toggleArtistFollow,
        addGenre,
        removeGenre,
        completeOnboarding,
        skipOnboarding,
        resetOnboarding
      }}
    >
      {children}
    </UserContext.Provider>
  );
};

export const useUser = () => {
  const context = useContext(UserContext);
  if (!context) {
    throw new Error('useUser must be used within a UserProvider');
  }
  return context;
};

export const useOptionalUser = () => {
  return useContext(UserContext) || null;
};
