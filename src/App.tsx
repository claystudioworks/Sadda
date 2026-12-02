import { localTrackId } from './utils/trackIds';
import React from 'react';
import { createLogger } from './utils/logger';
import type { Track } from './types';

const log = createLogger('App');
import { PlayerProvider, usePlayerStatic } from './context/PlayerContext';
import { getLivePosition, getPlaybackDuration } from './context/playback/positionClock';
import { UserProvider, useUser } from './context/UserContext';
import { SecurityProvider, useSecurity } from './context/SecurityContext';
import { JamProvider } from './context/JamContext';
import { NotificationProvider } from './context/NotificationContext';
import { OverlayProvider } from '@pikoloo/darwin-ui';
import { Sidebar } from './components/Sidebar';
import { Topbar } from './components/Topbar';
import { MainView } from './components/MainView';
import { QueuePanel } from './components/QueuePanel';
import { PlayerBar } from './components/PlayerBar';
// P1: fullscreen + overlays load on demand instead of inflating the boot chunk.
const FullscreenView = React.lazy(() =>
  import('./components/FullscreenView').then((m) => ({ default: m.FullscreenView })),
);
const JamModal = React.lazy(() =>
  import('./components/JamModal').then((m) => ({ default: m.JamModal })),
);
import { JamBridge } from './components/JamBridge';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MacOSNotificationContainer } from './components/MacOSNotificationContainer';
import { AppToast } from './components/AppToast';
import { AccessDeniedScreen } from './components/security/AccessDeniedScreen';
import { isTauriEnvironment } from './utils/tauriBackend';
import { motion } from 'framer-motion';
import { AppleAppIntro } from './components/ui/AppleAppIntro';
import { SelectionProvider } from './context/SelectionContext';
import { AppDndProvider } from './components/dnd/DndProvider';
const AddToPlaylistPalette = React.lazy(() =>
  import('./components/modals/AddToPlaylistPalette').then((m) => ({
    default: m.AddToPlaylistPalette,
  })),
);
import { AudioCacheService } from './services/audioCache';
import { DialogFocusTrap } from './hooks/useDialogFocusTrap';
import { YoutubeBrowserPrompt } from './components/YoutubeBrowserPrompt';

// Auth Components
import { SignIn } from './components/auth/SignIn';
import { Register } from './components/auth/Register';
import { LastFmAuth } from './components/auth/LastFmAuth';
import { SpotifyAuth } from './components/auth/SpotifyAuth';
import { SoundCloudAuth } from './components/auth/SoundCloudAuth';
import { ForgotPassword } from './components/auth/ForgotPassword';
import { SetUsername } from './components/auth/SetUsername';

// Onboarding Components
import { OnboardingWelcome } from './components/onboarding/OnboardingWelcome';
import { OnboardingAvatar } from './components/onboarding/OnboardingAvatar';
import { OnboardingBio } from './components/onboarding/OnboardingBio';
import { OnboardingArtists } from './components/onboarding/OnboardingArtists';
import { OnboardingDone } from './components/onboarding/OnboardingDone';
import { OnboardingContainer } from './components/onboarding/OnboardingContainer';


/**
 * B1: owns the 1 Hz clock subscription for global shortcuts. ApplicationContent
 * stays on usePlayerStatic() so the whole shell no longer re-renders every
 * second; this null-rendering leaf absorbs the tick instead.
 */
const GlobalShortcuts: React.FC = () => {
  const {
    togglePlayPause,
    nextTrack,
    prevTrack,
    seekTrack,
    setVolume,
    toggleLike,
    setCurrentView,
    closeContextMenu,
    goBack,
    goForward,
    setUiZoom,
    volume,
    currentTrack,
  } = usePlayerStatic();
  // Live mirrors so global shortcuts never rebind: the effect below keeps
  // stable deps and reads these through a ref. Position comes from the
  // timestamped clock at keypress time, so App never re-renders on ticks.
  const livePlayerRef = React.useRef({ volume, currentTrack });
  livePlayerRef.current = { volume, currentTrack };
  React.useEffect(() => {
    // One shared 300 ms gate for EVERY back/forward input (mouse 3/4,
    // Alt+arrows, BrowserBack/Forward keys): rapid repeats collapse into a
    // single step instead of skipping entries or fighting the WebView.
    let lastNavTime = 0;
    const throttledBack = () => {
      const now = Date.now();
      if (now - lastNavTime > 300) {
        lastNavTime = now;
        goBack();
      }
    };
    const throttledForward = () => {
      const now = Date.now();
      if (now - lastNavTime > 300) {
        lastNavTime = now;
        goForward();
      }
    };

    const handleMouseNav = (e: MouseEvent) => {
      // Button 3 = Mouse Back (XButton1 / Mouse 4)
      // Button 4 = Mouse Forward / Unback (XButton2 / Mouse 5)
      if (e.button === 3 || e.button === 4) {
        // Swallow at every phase: the single-page WebView has no URL
        // history of its own, so a native back/forward would either do
        // nothing or fight the custom stack.
        e.preventDefault();
        e.stopPropagation();

        if (e.type === 'mouseup') {
          if (e.button === 3) {
            throttledBack();
          } else if (e.button === 4) {
            throttledForward();
          }
        }
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // 1. ALWAYS intercept Ctrl+F / Cmd+F / F3 / Ctrl+G to prevent native WebView text search box
      if (
        e.key === 'F3' ||
        ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F' || e.key === 'g' || e.key === 'G' || e.code === 'KeyF'))
      ) {
        e.preventDefault();
        e.stopPropagation();

        // Switch to app search view and focus search input
        setCurrentView('search');
        setTimeout(() => {
          const searchInput = document.getElementById('topbar-search-input') as HTMLInputElement;
          if (searchInput) {
            searchInput.focus();
            searchInput.select();
          }
        }, 20);
        return;
      }

      // Alt + Left Arrow / BrowserBack / HistoryBack -> Go Back
      if ((e.altKey && e.key === 'ArrowLeft') || e.key === 'BrowserBack' || e.key === 'HistoryBack') {
        e.preventDefault();
        throttledBack();
        return;
      }

      // Alt + Right Arrow / BrowserForward / HistoryForward -> Go Forward (Unback)
      if ((e.altKey && e.key === 'ArrowRight') || e.key === 'BrowserForward' || e.key === 'HistoryForward') {
        e.preventDefault();
        throttledForward();
        return;
      }

      // Don't trigger other playback shortcuts if typing inside input or textarea
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        if (e.key === 'Escape') {
          target.blur();
        }
        return;
      }
      // Space activates focused buttons/links — never steal it (a11y), and
      // letter shortcuts don't apply inside selects or links either.
      const interactive = target && (
        target.tagName === 'BUTTON' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'A' ||
        target.getAttribute?.('role') === 'button' ||
        target.getAttribute?.('role') === 'option'
      );
      if (interactive && (e.code === 'Space' || e.key === 'Enter')) return;

      // Space / K -> Play/Pause
      if (e.code === 'Space' || e.key === 'k' || e.key === 'K') {
        e.preventDefault();
        togglePlayPause();
      }
      // Ctrl + Right Arrow / N -> Next Track
      else if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowRight') {
        e.preventDefault();
        nextTrack();
      }
      // Ctrl + Left Arrow / P -> Prev Track
      else if ((e.ctrlKey || e.metaKey) && e.key === 'ArrowLeft') {
        e.preventDefault();
        prevTrack();
      }
      // Ctrl + L -> Toggle Like Track (before plain-L: 'l' matches with ctrl held)
      else if ((e.ctrlKey || e.metaKey) && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        if (livePlayerRef.current.currentTrack) toggleLike(livePlayerRef.current.currentTrack);
      }
      // Right Arrow / L -> Seek +5s
      else if (e.key === 'ArrowRight' || e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        seekTrack(Math.min((getPlaybackDuration() || 180), Math.floor(getLivePosition()) + 5));
      }
      // Left Arrow / J -> Seek -5s
      else if (e.key === 'ArrowLeft' || e.key === 'j' || e.key === 'J') {
        e.preventDefault();
        seekTrack(Math.max(0, Math.floor(getLivePosition()) - 5));
      }
      // M -> Mute / Unmute
      else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        setVolume(livePlayerRef.current.volume === 0 ? 70 : 0);
      }
      // Ctrl + R / F5 -> Application Reload
      if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R'))) {
        // Allow standard browser / Tauri window reload
        return;
      }

      // Zoom in: Ctrl + / Cmd + / Ctrl = / Cmd =
      if ((e.ctrlKey || e.metaKey) && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        setUiZoom((prev) => Math.min(130, prev + 10));
        return;
      }

      // Zoom out: Ctrl - / Cmd -
      if ((e.ctrlKey || e.metaKey) && (e.key === '-' || e.key === '_')) {
        e.preventDefault();
        setUiZoom((prev) => Math.max(70, prev - 10));
        return;
      }

      // Reset zoom: Ctrl 0 / Cmd 0
      if ((e.ctrlKey || e.metaKey) && e.key === '0') {
        e.preventDefault();
        setUiZoom(100);
        return;
      }

      // Esc -> Close Context Menus
      else if (e.key === 'Escape') {
        closeContextMenu();
      }
    };

    // Suppress the WebView's browser menu. React's item-specific contextmenu
    // handlers still receive the event and open the app's own menus.
    const preventBrowserMenu = (e: MouseEvent) => e.preventDefault();
    const suppressPassiveTitle = (e: MouseEvent) => {
      const titled = (e.target as Element | null)?.closest?.('[title]');
      if (titled && !titled.matches('button, [role="button"], input, textarea')) {
        titled.removeAttribute('title');
      }
    };
    const preventBrowserDrag = (e: DragEvent) => {
      if (!(e.target as Element | null)?.closest?.('[draggable="true"]')) e.preventDefault();
    };
    window.addEventListener('contextmenu', preventBrowserMenu, { capture: true });
    window.addEventListener('mouseover', suppressPassiveTitle, { capture: true });
    window.addEventListener('dragstart', preventBrowserDrag, { capture: true });
    window.addEventListener('mousedown', handleMouseNav, { capture: true });
    window.addEventListener('mouseup', handleMouseNav, { capture: true });
    window.addEventListener('auxclick', handleMouseNav, { capture: true });
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => {
      window.removeEventListener('contextmenu', preventBrowserMenu, { capture: true });
      window.removeEventListener('mouseover', suppressPassiveTitle, { capture: true });
      window.removeEventListener('dragstart', preventBrowserDrag, { capture: true });
      window.removeEventListener('mousedown', handleMouseNav, { capture: true });
      window.removeEventListener('mouseup', handleMouseNav, { capture: true });
      window.removeEventListener('auxclick', handleMouseNav, { capture: true });
      window.removeEventListener('keydown', handleKeyDown, { capture: true });
    };
  }, [togglePlayPause, nextTrack, prevTrack, seekTrack, setVolume, toggleLike, setCurrentView, closeContextMenu, goBack, goForward, setUiZoom]);

  return null;
};

const ApplicationContent: React.FC = () => {
  const [showIntro, setShowIntro] = React.useState<boolean>(() => {
    try {
      return localStorage.getItem('sadda_boot_intro_seen') !== 'true';
    } catch {
      return true;
    }
  });

  const handleIntroComplete = React.useCallback(() => {
    setShowIntro(false);
    try {
      localStorage.setItem('sadda_boot_intro_seen', 'true');
    } catch { }
  }, []);

  const { isAccessBlocked } = useSecurity();
  const {
    language,
    togglePlayPause,
    isPlaying,
    nextTrack,
    prevTrack,
    seekTrack,
    volume,
    setVolume,
    currentTrack,
    toggleLike,
    setCurrentView,
    closeContextMenu,
    goBack,
    goForward,
    isAddToPlaylistPaletteOpen,
    paletteTargetTracks,
    closeAddToPlaylistPalette,
    uiZoom,
    setUiZoom,
    closeToMinimize,
    playTrack,
  } = usePlayerStatic();
  const { user, authStep, onboardingStep } = useUser();

  // Instantly pause playback and lock down audio if access is revoked or killswitch is activated
  React.useEffect(() => {
    if (isAccessBlocked && isPlaying) {
      togglePlayPause();
    }
  }, [isAccessBlocked, isPlaying, togglePlayPause]);

  // Apply persisted display prefs (font scale, lyric scale, motion /
  // transparency / lyric-blur classes) before first paint — Sonora parity.
  React.useEffect(() => {
    import('./utils/displayPrefs').then(({ applyDisplayPrefs }) => applyDisplayPrefs()).catch((err) => log.debug('Applying display prefs failed', err));
    // Perf F9: warm likely-first view chunks while idle (never blocks boot).
    import('./components/main-view/chunkPrefetch')
      .then(({ prefetchLikelyChunks }) => prefetchLikelyChunks())
      .catch((err) => log.debug('Prefetching likely view chunks failed', err));
  }, []);

  // Intercept window close requested event in Tauri when closeToMinimize is enabled
  React.useEffect(() => {
    let unlisten: (() => void) | undefined;
    if (isTauriEnvironment()) {
      import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
        getCurrentWindow().onCloseRequested(async (event) => {
          const closeToMin = localStorage.getItem('sadda_close_to_minimize') === 'true';
          if (closeToMin) {
            event.preventDefault();
            await getCurrentWindow().hide();
          }
        }).then((fn) => {
          unlisten = fn;
        }).catch((err) => {
          log.warn('onCloseRequested error', err);
        });
      });
    }
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  // Window geometry persistence (Sonora: window state survives restarts).
  // Saves size+position debounced; restores once at boot before first paint.
  React.useEffect(() => {
    if (!isTauriEnvironment()) return;
    const unlistens: Array<() => void> = [];
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      try {
        const saved = localStorage.getItem('sadda_win_geom');
        if (saved) {
          const g = JSON.parse(saved);
          if (g?.w > 400 && g?.h > 300) {
            const dpi = await import('@tauri-apps/api/dpi');
            await win.setSize(new dpi.LogicalSize(g.w, g.h)).catch((err) => log.debug('Restoring window size failed', err));
            if (typeof g.x === 'number' && typeof g.y === 'number') {
              await win.setPosition(new dpi.LogicalPosition(g.x, g.y)).catch((err) => log.debug('Restoring window position failed', err));
            }
          }
        }
      } catch { /* corrupted geom — ignore */ }
      const save = async () => {
        try {
          const [s, p] = await Promise.all([win.innerSize(), win.outerPosition()]);
          localStorage.setItem('sadda_win_geom', JSON.stringify({ w: s.width, h: s.height, x: p.x, y: p.y }));
        } catch { /* noop */ }
      };
      const debounced = () => { clearTimeout(saveTimer ?? undefined); saveTimer = setTimeout(save, 800); };
      try {
        unlistens.push(await win.onResized(debounced));
        unlistens.push(await win.onMoved(debounced));
      } catch { /* older webview */ }
    }).catch((err) => log.debug('Window geometry persistence setup failed', err));
    return () => { unlistens.forEach((u) => { try { u(); } catch { /* noop */ } }); clearTimeout(saveTimer ?? undefined); };
  }, []);

  // Native file opening: OS double-click / Open With → play local audio.
  // First-launch files come from get_startup_audio_files(); later opens arrive
  // as the `open-audio-file` event (single-instance). file:// refs become
  // asset-protocol URLs via localFileToPlayableUrl (same path as library).
  React.useEffect(() => {
    if (!isTauriEnvironment()) return;
    let unlisten: (() => void) | undefined;
    const playFiles = async (refs: string[]) => {
      const { localFileToPlayableUrl } = await import('./utils/localFile');
      const tracks: Track[] = [];
      for (const ref of refs) {
        const url = await localFileToPlayableUrl(ref);
        if (!url) continue;
        const base = ref.split(/[\\/]/).pop()?.split('?')[0] || 'Audio file';
        const title = base.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' ').trim() || base;
        tracks.push({
          id: localTrackId(ref),
          t: title, a: 'Local File', d: '', album: undefined,
          durationSec: undefined, audioUrl: url,
        });
      }
      if (tracks.length > 0) playTrack(tracks[0], tracks, 0);
    };
    (async () => {
      try {
        const { TauriBackendService } = await import('./utils/tauriBackend');
        const pending = await TauriBackendService.getStartupAudioFiles();
        if (pending.length > 0) setTimeout(() => playFiles(pending), 1200);
      } catch { /* noop */ }
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisten = await listen<string[]>('open-audio-file', (e) => playFiles(e.payload || []));
      } catch { /* noop */ }
    })();
    return () => { try { unlisten?.(); } catch { /* noop */ } };
  }, [playTrack]);

  // Prevent window default drop behavior
  React.useEffect(() => {
    const handleGlobalDragOver = (e: DragEvent) => {
      e.preventDefault();
    };
    const handleGlobalDrop = (e: DragEvent) => {
      e.preventDefault();
    };

    window.addEventListener('dragover', handleGlobalDragOver, false);
    window.addEventListener('drop', handleGlobalDrop, false);

    return () => {
      window.removeEventListener('dragover', handleGlobalDragOver, false);
      window.removeEventListener('drop', handleGlobalDrop, false);
    };
  }, []);


  // 0. FIRST BOOT / OPEN INTRO ANIMATION: Shown on opening the app before sign-in, onboarding, or player shell
  if (showIntro) {
    return (
      <AppleAppIntro
        language={language}
        onComplete={handleIntroComplete}
      />
    );
  }

  // Integration Auth Flow (Spotify, Last.fm, SoundCloud) - accessible anytime
  if (authStep === 'register-spotify') {
    return <SpotifyAuth />;
  }
  if (authStep === 'register-lastfm') {
    return <LastFmAuth />;
  }
  if (authStep === 'register-soundcloud') {
    return <SoundCloudAuth />;
  }

  // 1. AUTH FLOW: If user is not authenticated
  if (!user.isAuthenticated) {
    switch (authStep) {
      case 'signin':
        return <SignIn />;
      case 'register':
        return <Register />;
      case 'forgot-password':
        return <ForgotPassword />;
      case 'set-username':
        return <SetUsername />;
      default:
        return <SignIn />;
    }
  }

  // 2. ONBOARDING FLOW: If user is authenticated but hasn't completed onboarding
  if (!user.onboarded) {
    return (
      <OnboardingContainer step={onboardingStep}>
        {onboardingStep === 'welcome' && <OnboardingWelcome />}
        {onboardingStep === 'avatar' && <OnboardingAvatar />}
        {onboardingStep === 'bio' && <OnboardingBio />}
        {onboardingStep === 'artists' && <OnboardingArtists />}
        {onboardingStep === 'done' && <OnboardingDone />}
      </OnboardingContainer>
    );
  }

  // 3. MAIN PLAYER APP SHELL: When user is authenticated and onboarded
  const zoomFactor = (uiZoom || 100) / 100;

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.985, filter: 'blur(10px)' }}
      animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
      transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
      className="flex flex-col overflow-hidden select-none bg-canvas text-ink"
      dir={language === 'ar' ? 'rtl' : 'ltr'}
      style={{
        zoom: `${uiZoom}%`,
        width: `calc(100vw / ${zoomFactor})`,
        height: `calc(100vh / ${zoomFactor})`,
        maxWidth: `calc(100vw / ${zoomFactor})`,
        maxHeight: `calc(100vh / ${zoomFactor})`,
      }}
    >
      {/* Every shell piece has its own boundary: a crash in one (e.g. the
          sidebar) names that piece and leaves the rest of the app usable,
          instead of blanking everything under the outer "Notifications" one. */}
      {/* Invisible Jam <-> Player sync bridge */}
      <ErrorBoundary name="Jam sync" variant="silent">
        <JamBridge />
      </ErrorBoundary>

      {/* Jam Create/Join Modal (global overlay) */}
      <ErrorBoundary name="Jam" variant="silent">
        <React.Suspense fallback={null}>
          <JamModal />
        </React.Suspense>
      </ErrorBoundary>

      {/* Add to Playlist Command Palette (Cmd+B) */}
      <ErrorBoundary name="Add to playlist" variant="silent">
        <React.Suspense fallback={null}>
          <AddToPlaylistPalette
            isOpen={isAddToPlaylistPaletteOpen}
            targetTracks={paletteTargetTracks}
            onClose={closeAddToPlaylistPalette}
          />
        </React.Suspense>
      </ErrorBoundary>

      {/* Window Topbar */}
      <ErrorBoundary name="Top bar" variant="compact">
        <Topbar />
      </ErrorBoundary>

      {/* Main Layout Body (Sidebar + Main View + Queue Panel — flat, flush) */}
      <div className="flex-1 flex overflow-hidden min-h-0">
        <ErrorBoundary name="Sidebar" variant="compact">
          <Sidebar />
        </ErrorBoundary>
        <div
          className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden transition-all duration-300 bg-canvas"
        >
          <ErrorBoundary fallbackName="Main View">
            <MainView />
          </ErrorBoundary>
        </div>
        <ErrorBoundary name="Queue" variant="compact">
          <QueuePanel />
        </ErrorBoundary>
      </div>

      {/* Persistent Bottom Audio Player Bar */}
      <ErrorBoundary name="Player bar" variant="compact">
        <PlayerBar />
      </ErrorBoundary>

      {/* Fullscreen now-playing view (visualizer + ambient) */}
      <ErrorBoundary name="Fullscreen" variant="silent">
        <React.Suspense fallback={null}>
          <FullscreenView />
        </React.Suspense>
      </ErrorBoundary>
    </motion.div>
  );
};

// Console/dev hygiene: StrictMode mounts twice, so the HMR-poisoning clear
// runs once per page load — not once per mount (which also wiped the dev
// warm cache and printed a confusing 'Cleared all cache' line every boot).
let devCacheCleared = false;

export const App: React.FC = () => {
  React.useEffect(() => {
    // Only clear cache in development to prevent HMR poisoning.
    // In production, AudioCacheService's 1-hour TTL handles expiry naturally,
    // so recently-played tracks get instant cache hits on app restart.
    if (import.meta.env.DEV && !devCacheCleared) {
      devCacheCleared = true;
      AudioCacheService.clearCache();
    }
  }, []);

  // Per-provider error boundaries: a crash in one subsystem (e.g. the Jam
  // bridge or notifications) shows a scoped fallback instead of blanking the
  // whole app — playback and the rest of the UI keep running.
  return (
    <ErrorBoundary name="App Shell">
      <OverlayProvider>
        <ErrorBoundary name="Account">
          <UserProvider>
            <ErrorBoundary name="Security">
              <SecurityProvider>
                <ErrorBoundary name="Track Selection">
                  <SelectionProvider>
                    <ErrorBoundary name="Player">
                      <PlayerProvider>
                        <ErrorBoundary name="Drag &amp; Drop">
                          <AppDndProvider>
                            <ErrorBoundary name="Jam Sessions">
                              <JamProvider>
                                <ErrorBoundary name="Notifications">
                                  <NotificationProvider>
                                    <YoutubeBrowserPrompt />
                                    <GlobalShortcuts />
                                    <DialogFocusTrap />
                                    <ErrorBoundary name="App">
                                      <ApplicationContent />
                                    </ErrorBoundary>
                                    <AccessDeniedScreen />
                                    <ErrorBoundary name="Notification banners" variant="silent">
                                      <MacOSNotificationContainer />
                                    </ErrorBoundary>
                                    <ErrorBoundary name="Toasts" variant="silent">
                                      <AppToast />
                                    </ErrorBoundary>
                                  </NotificationProvider>
                                </ErrorBoundary>
                              </JamProvider>
                            </ErrorBoundary>
                          </AppDndProvider>
                        </ErrorBoundary>
                      </PlayerProvider>
                    </ErrorBoundary>
                  </SelectionProvider>
                </ErrorBoundary>
              </SecurityProvider>
            </ErrorBoundary>
          </UserProvider>
        </ErrorBoundary>
      </OverlayProvider>
    </ErrorBoundary>
  );
};

export default App;
