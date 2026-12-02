import React, { useState, useRef, useEffect } from 'react';
import { useUser } from '../../context/UserContext';
import { usePlayerStatic } from '../../context/PlayerContext';
import { SFSymbol } from '../icons/SFSymbol';
import { createLogger } from '../../utils/logger';
import { clearStoredLfmSession } from '../../services/lastfmService';
import { TauriBackendService, openExternalUrl } from '../../utils/tauriBackend';
import {
  Button,
  Checkbox,
  Switch,
  Input,
  Badge,
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@pikoloo/darwin-ui';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../ui/Tabs';
import { Textarea } from '../ui/Textarea';
import { ProfileTab } from './settings/ProfileTab';
import { AccountTab } from './settings/AccountTab';
import { EqualizerTab } from './settings/EqualizerTab';
import { ShortcutsTab } from './settings/ShortcutsTab';
import { SourcesTab } from './settings/SourcesTab';
import { onSettingsTabRequest, takeRequestedSettingsTab } from '../../navigation/settingsTab';
import { EqualizerPanel } from '../EqualizerPanel';
import { BugReportModal } from '../BugReportModal';

const log = createLogger('SettingsPage');

export const SettingsPage: React.FC = () => {
  const { user, updateProfile, addGenre, removeGenre, signOut, resetOnboarding, setAuthStep } = useUser();
  const {
    setCurrentView,
    language,
    toggleLanguage,
    theme,
    toggleTheme,
    discordRpcEnabled,
    setDiscordRpcEnabled,
    discordShowPaused,
    setDiscordShowPaused,
    windowControlsStyle,
    setWindowControlsStyle,
    syncSoundCloudLikes,
    isSyncingSoundCloud,
    syncSpotifyLibrary,
    isSyncingSpotify,
    scrobbleSettings,
    setScrobbleSettings,
    shuffleStyle,
    setShuffleStyle,
    privateSession,
    setPrivateSession,
    launchOnLogin,
    setLaunchOnLogin,
    closeToMinimize,
    setCloseToMinimize,
    openUpdaterModal,
  } = usePlayerStatic();

  const [activeTab, setActiveTab] = useState<string>(() => takeRequestedSettingsTab() || 'profile');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  useEffect(() => onSettingsTabRequest(setActiveTab), []);
  useEffect(() => {
    const openShortcuts = () => setShortcutsOpen(true);
    window.addEventListener('sadda:open-shortcuts', openShortcuts);
    return () => window.removeEventListener('sadda:open-shortcuts', openShortcuts);
  }, []);
  // Display & comfort prefs (Sonora appearance/motion parity; see displayPrefs.ts).
  // Fullscreen (Sonora shells/fullscreen.rs parity: ambient, visualizer, autohide).
  const [settingsQuery, setSettingsQuery] = useState('');
  // Extra scrobblers (Sonora parity: Libre.fm / ListenBrainz / Maloja).
  // Subsonic library entry is opt-in (default hidden from the Sidebar).
  const settingsPanelsRef = useRef<HTMLDivElement | null>(null);
  // Settings search: hide non-matching rows inside every tab panel (Sonora settings search).
  useEffect(() => {
    const root = settingsPanelsRef.current;
    if (!root) return;
    const q = settingsQuery.trim().toLowerCase();
    root.querySelectorAll('div.card-surface').forEach((card) => {
      const el = card as HTMLElement;
      if (!q) { el.style.display = ''; return; }
      el.style.display = (el.textContent || '').toLowerCase().includes(q) ? '' : 'none';
    });
  }, [settingsQuery, activeTab]);

  const [saveMessage, setSaveMessage] = useState(false);
  const flashSavedMessage = () => { setSaveMessage(true); setTimeout(() => setSaveMessage(false), 2500); };

  // Hi-Fi Lossless Proxy Settings

  // Search & Catalog Service Toggles
  // Subsonic / OpenSubsonic self-hosted server (Sonora subsonic parity).








  return (
    <div className="max-w-2xl mx-auto space-y-6 text-ink pb-12">
      {/* Title Header */}
      <div className="flex items-center justify-between border-b border-tint pb-4">
        <h1 className="page-title font-special">
          {language === 'ar' ? 'الإعدادات' : 'Settings'}
        </h1>
        {saveMessage && (
          <Badge variant="success" className="animate-slide-fade">
            {language === 'ar' ? 'تم حفظ الإعدادات' : 'Settings saved'}
          </Badge>
        )}
      </div>

      {/* Darwin UI Segmented Control Tabs */}
      <div className="flex gap-2 mb-4">
        <div className="relative flex-1">
          <Input
            value={settingsQuery}
            onChange={(e) => setSettingsQuery(e.target.value)}
            placeholder={language === 'ar' ? 'بحث في الإعدادات' : 'Search settings'}
            size="md"
          />
        </div>
      </div>
      <div ref={settingsPanelsRef}>
      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="w-full flex mb-6">
          <TabsTrigger value="profile" icon={<SFSymbol name="person.circle" className="w-4 h-4" />}>
            {language === 'ar' ? 'الملف الشخصي' : 'Profile'}
          </TabsTrigger>
          <TabsTrigger value="account" icon={<SFSymbol name="gear" className="w-4 h-4" />}>
            {language === 'ar' ? 'التفضيلات' : 'Preferences'}
          </TabsTrigger>
          <TabsTrigger value="sources" icon={<SFSymbol name="music.note.list" className="w-4 h-4" />}>
            {language === 'ar' ? 'المصادر' : 'Sources'}
          </TabsTrigger>
          <TabsTrigger value="equalizer" icon={<SFSymbol name="slider.vertical.3" className="w-4 h-4" />}>
            {language === 'ar' ? 'المعادل' : 'Equalizer'}
          </TabsTrigger>
        </TabsList>

        {/* Profile Tab */}
        <TabsContent value="profile">
          <ProfileTab notifySaved={flashSavedMessage} />
        </TabsContent>

        {/* Preferences / Account Tab */}
        <TabsContent value="account" className="flex flex-col gap-6">
          <AccountTab />
        </TabsContent>

        {/* Sources Tab: what works out of the box + provider credentials */}
        <TabsContent value="sources" className="space-y-6">
          <SourcesTab />
        </TabsContent>

        {/* Equalizer Tab */}
        <TabsContent value="equalizer" className="space-y-6">
          <EqualizerTab />
        </TabsContent>

      </Tabs>
      </div>
      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent size="lg" glass className="max-h-[calc(100vh-2rem)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{language === 'ar' ? 'اختصارات لوحة المفاتيح' : 'Keyboard Shortcuts'}</DialogTitle>
          </DialogHeader>
          <ShortcutsTab />
        </DialogContent>
      </Dialog>
    </div>
  );
};
