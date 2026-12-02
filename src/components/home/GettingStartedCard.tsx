import React, { useState } from 'react';
import { Button } from '@pikoloo/darwin-ui';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useLocalLibrary } from '../../hooks/useLocalLibrary';
import { requestSettingsTab } from '../../navigation/settingsTab';
import { isTauriEnvironment } from '../../utils/tauriBackend';
import { SFSymbol } from '../icons/SFSymbol';

const DISMISSED_KEY = 'sadda_getting_started_dismissed';

/**
 * First-run guide on Home: what plays out of the box and the next steps
 * (search, add a music folder, connect more sources). Shown only until
 * something has been played, and dismissible before that.
 */
export const GettingStartedCard: React.FC = () => {
  const { language, setCurrentView, recentlyPlayed } = usePlayerStatic();
  const { folders, addFolder, scanning } = useLocalLibrary();
  const isAr = language === 'ar';
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISSED_KEY) === '1'; } catch { return false; }
  });
  if (dismissed || recentlyPlayed.length > 0) return null;

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(DISMISSED_KEY, '1'); } catch { /* noop */ }
  };

  const openSearch = () => {
    setCurrentView('search');
    setTimeout(() => document.getElementById('topbar-search-input')?.focus(), 20);
  };

  const openSources = () => {
    requestSettingsTab('sources');
    setCurrentView('settings');
  };

  return (
    <div className="card-surface relative ak-frame ak-frame-2xl/6 border border-tint space-y-4">
      <button
        type="button"
        onClick={dismiss}
        aria-label={isAr ? 'إخفاء' : 'Dismiss'}
        className="absolute top-4 end-4 -m-1 p-1 rounded-full cursor-pointer text-ink-faint hover:text-ink"
      >
        <SFSymbol name="xmark" className="w-4 h-4" />
      </button>
      <div>
        <h2 className="text-lg font-special text-ink">
          {isAr ? 'مرحبًا بك في صدى' : 'Welcome to Sadda'}
        </h2>
        <p className="text-sm text-ink-muted mt-1">
          {isAr ? 'شغّل أي أغنية من YouTube Music وSoundCloud، بدون حساب.' : 'Play anything from YouTube Music and SoundCloud. No account needed.'}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" onClick={openSearch} leftIcon={<SFSymbol name="magnifyingglass" className="w-3.5 h-3.5" />}>
          {isAr ? 'ابحث عن موسيقى' : 'Search music'}
        </Button>
        {isTauriEnvironment() && (
          <Button
            variant="secondary"
            size="sm"
            disabled={scanning}
            onClick={async () => {
              const found = await addFolder();
              if (found !== null) setCurrentView('library');
            }}
            leftIcon={<SFSymbol name="folder" className="w-3.5 h-3.5" />}
          >
            {folders.length > 0
              ? (isAr ? 'إضافة مجلد آخر' : 'Add folder')
              : (isAr ? 'إضافة مجلد موسيقى' : 'Add music folder')}
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={openSources} leftIcon={<SFSymbol name="music.note.list" className="w-3.5 h-3.5" />}>
          {isAr ? 'مصادر أخرى' : 'More sources'}
        </Button>
      </div>
    </div>
  );
};
