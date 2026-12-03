import React, { useState, useEffect } from 'react';

import { useUser } from '../../../context/UserContext';

import { usePlayerStatic } from '../../../context/PlayerContext';

import { SFSymbol } from '../../icons/SFSymbol';

import { createLogger } from '../../../utils/logger';

import { TauriBackendService, openExternalUrl } from '../../../utils/tauriBackend';

import { Button, Switch } from '@pikoloo/darwin-ui';

import { BugReportModal } from '../../BugReportModal';
import { AppearanceDialog } from './AppearanceDialog';
import { PlaybackOutputSettings } from './PlaybackOutputSettings';
import { SettingsRange, SettingsSelect } from './SettingsControls';
import { readFullscreenLyricsLayout } from '../../../utils/displayPrefs';
import { StorageKeys } from '../../../storage/storageKeys';
import { releasesUrl, sourceUrl } from '../../../config/releaseLinks';
import { NormalizationLevel, loadNormalizationLevel, saveNormalizationLevel } from '../../../lib/loudness';


const log = createLogger('SettingsAccountTab');

/** Perf F1: image disk-cache size + Clear button (300 MB budget). */
const ImageCacheRow: React.FC<{ language: string }> = ({ language }) => {
  const [size, setSize] = useState<{ bytes: number; files: number } | null>(null);
  const [clearing, setClearing] = useState(false);
  useEffect(() => {
    let live = true;
    TauriBackendService.getImageCacheSize()
      .then((s) => {
        if (live) setSize(s);
      })
      .catch((err) => log.debug('Reading image cache size failed', err));
    return () => {
      live = false;
    };
  }, []);
  const mb = size ? size.bytes / 1048576 : 0;
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="text-sm">
        <p className="font-medium text-ink">
          {language === 'ar' ? 'صور الأغلفة المخزنة' : 'Cached artwork'}
        </p>
        <p className="text-xs text-ink-faint">
          {size
            ? `${mb.toFixed(1)} MB · ${size.files} files · cap 300 MB`
            : language === 'ar' ? '…' : 'measuring…'}
        </p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        disabled={clearing || !size || size.files === 0}
        onClick={async () => {
          setClearing(true);
          try {
            await TauriBackendService.clearImageCache();
            setSize(await TauriBackendService.getImageCacheSize());
          } catch {
            /* error already logged; size display keeps old value */
          } finally {
            setClearing(false);
          }
        }}
      >
        {clearing ? (language === 'ar' ? '…' : 'Clearing…') : language === 'ar' ? 'مسح الصور' : 'Clear cache'}
      </Button>
    </div>
  );
};

export const AccountTab: React.FC = () => {
  const { language, toggleLanguage, theme, toggleTheme, discordRpcEnabled, setDiscordRpcEnabled, windowControlsStyle, setWindowControlsStyle, scrobbleSettings, setScrobbleSettings, shuffleStyle, setShuffleStyle, privateSession, setPrivateSession, launchOnLogin, setLaunchOnLogin, closeToMinimize, setCloseToMinimize, openUpdaterModal } = usePlayerStatic();
  const { user, signOut, resetOnboarding, startSignIn, cloudAvailable } = useUser();
  const [bugModalOpen, setBugModalOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [stayAwake, setStayAwake] = useState(() => { try { return localStorage.getItem('sadda_stay_awake') !== 'false'; } catch { return true; } });
  const [hideExplicit, setHideExplicit] = useState(() => { try { return localStorage.getItem('sadda_hide_explicit') === 'true'; } catch { return false; } });
  const [lyricsBlur, setLyricsBlur] = useState(() => { try { return localStorage.getItem('sadda_lyrics_blur') === 'true'; } catch { return false; } });
  const [lyricsScale, setLyricsScale] = useState(() => { try { return parseFloat(localStorage.getItem('sadda_lyrics_scale') || '1') || 1; } catch { return 1; } });
  const [fontScale, setFontScale] = useState(() => { try { return parseFloat(localStorage.getItem('sadda_font_scale') || '1') || 1; } catch { return 1; } });
  const [romanizeOn, setRomanizeOn] = useState(() => { try { return localStorage.getItem('sadda_romanize_lyrics') === 'true'; } catch { return false; } });
  const [crossfadeUI, setCrossfadeUI] = useState(() => { try { return localStorage.getItem('sadda_crossfade_secs') || '0'; } catch { return '0'; } });
  const [normLevel, setNormLevel] = useState<NormalizationLevel>(() => loadNormalizationLevel());
  const [reduceMotion, setReduceMotion] = useState(() => { try { return localStorage.getItem('sadda_reduce_motion') === 'true'; } catch { return false; } });
  const [reduceTransparency, setReduceTransparency] = useState(() => { try { return localStorage.getItem('sadda_reduce_transparency') === 'true'; } catch { return false; } });
  const [ambient, setAmbient] = useState(() => { try { return localStorage.getItem('sadda_ambient') !== 'false'; } catch { return true; } });
  const [ambientMotion, setAmbientMotion] = useState(() => { try { return localStorage.getItem('sadda_ambient_motion') !== 'false'; } catch { return true; } });
  const [visualizerStyle, setVisualizerStyle] = useState(() => { try { return localStorage.getItem('sadda_visualizer_style') || 'both'; } catch { return 'both'; } });
  const [visualizerAbsolute, setVisualizerAbsolute] = useState(() => { try { return localStorage.getItem('sadda_visualizer_absolute') === 'true'; } catch { return false; } });
  const [fsAutohide, setFsAutohide] = useState(() => { try { return localStorage.getItem('sadda_fullscreen_autohide') || 'automatic'; } catch { return 'automatic'; } });
  const [fsLyricsScale, setFsLyricsScale] = useState(() => { try { return parseFloat(localStorage.getItem('sadda_fullscreen_lyrics_scale') || '1') || 1; } catch { return 1; } });
  const [fsLyricsLayout, setFsLyricsLayout] = useState(readFullscreenLyricsLayout);
  const [karaokeOn, setKaraokeOn] = useState(() => { try { return localStorage.getItem('sadda_karaoke_lyrics') !== 'false'; } catch { return true; } });
  const [appVersion, setAppVersion] = useState('');
  useEffect(() => {
    import('@tauri-apps/api/app').then(({ getVersion }) => {
      getVersion().then((v) => setAppVersion(v)).catch((err) => log.debug('Reading app version failed', err));
    }).catch((err) => log.debug('Loading app API failed', err));
  }, []);
  const persistPref = (key: string, val: string) => { try { localStorage.setItem(key, val); } catch { /* noop */ } };
  const applyPrefs = async () => { try { const { applyDisplayPrefs } = await import('../../../utils/displayPrefs'); applyDisplayPrefs(); } catch { /* noop */ } };
  const [sourceSpotify, setSourceSpotify] = useState(true);
  const [sourceYoutube, setSourceYoutube] = useState(true);
  const [sourceSoundCloud, setSourceSoundCloud] = useState(true);
  const [sourceItunes, setSourceItunes] = useState(true);
  const [sourceApple, setSourceApple] = useState(false);
  const [sourceSubsonic, setSourceSubsonic] = useState(true);
  useEffect(() => {
    let mounted = true;
    (async () => {
      // Perf F4: one batched read (was 7 sequential invokes + 4 fire-and-forget).
      const vals = await TauriBackendService.getAppSettings([
        'search_source_spotify', 'search_source_youtube', 'search_source_soundcloud',
        'search_source_itunes', 'search_source_subsonic', 'apple_enabled',
      ]);
      const spVal = vals['search_source_spotify'] ?? null;
      const ytVal = vals['search_source_youtube'] ?? null;
      const scVal = vals['search_source_soundcloud'] ?? null;
      const itVal = vals['search_source_itunes'] ?? null;

      if (mounted) {
        if (spVal !== null) setSourceSpotify(spVal !== 'false');
        if (ytVal !== null) setSourceYoutube(ytVal !== 'false');
        if (scVal !== null) setSourceSoundCloud(scVal !== 'false');
        if (itVal !== null) setSourceItunes(itVal !== 'false');
        setSourceApple(vals['apple_enabled'] === 'true');
        const subsonicSourceVal = vals['search_source_subsonic'] ?? null;
        if (subsonicSourceVal !== null) setSourceSubsonic(subsonicSourceVal !== 'false');
      }
    })();
    return () => { mounted = false; };
  }, []);
  return (
    <>
          {/* General: appearance, language, window controls, Discord */}
          <div className="card-surface panel">
            <h2 className="eyebrow font-semibold">
              {language === 'ar' ? 'عام' : 'General'}
            </h2>
            {/* Theme Appearance (Dark / Light) */}
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'المظهر' : 'Appearance'}</h3>
              </div>
              <div className="flex gap-2 bg-surface-hover ak-frame ak-frame-xl/1 p-1 ak-frame-border border-tint">
                <Button
                  type="button"
                  size="sm"
                  variant={theme === 'dark' ? 'primary' : 'ghost'}
                  onClick={() => {
                    if (theme !== 'dark') {
                      log.debug('Setting theme to dark');
                      toggleTheme();
                    }
                  }}
                  leftIcon={<SFSymbol name="moon.fill" className="w-3.5 h-3.5" />}
                >
                  {language === 'ar' ? 'داكن' : 'Dark'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={theme === 'light' ? 'primary' : 'ghost'}
                  onClick={() => {
                    if (theme !== 'light') {
                      log.debug('Setting theme to light');
                      toggleTheme();
                    }
                  }}
                  leftIcon={<SFSymbol name="sun.max.fill" className="w-3.5 h-3.5" />}
                >
                  {language === 'ar' ? 'فاتح' : 'Light'}
                </Button>
              </div>
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'تخصيص الألوان' : 'Customize colors'}</h3>
                <p className="text-xs text-ink-muted">{language === 'ar' ? 'لون الواجهة وطريقة تلوين الرموز' : 'Accent color and symbol style'}</p>
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={() => setAppearanceOpen(true)}
                leftIcon={<SFSymbol name="slider.vertical.3" className="w-3.5 h-3.5" />}>
                {language === 'ar' ? 'تخصيص' : 'Customize'}
              </Button>
            </div>

            {/* Language Preference */}
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'لغة الواجهة' : 'Language'}</h3>
              </div>
              <div className="flex gap-2 bg-surface-hover ak-frame ak-frame-xl/1 p-1 ak-frame-border border-tint">
                <Button
                  type="button"
                  size="sm"
                  variant={language === 'en' ? 'primary' : 'ghost'}
                  onClick={() => {
                    if (language !== 'en') {
                      log.debug('Language switch to en');
                      toggleLanguage();
                    }
                  }}
                >
                  English
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={language === 'ar' ? 'primary' : 'ghost'}
                  onClick={() => {
                    if (language !== 'ar') {
                      log.debug('Language switch to ar');
                      toggleLanguage();
                    }
                  }}
                >
                  العربية
                </Button>
              </div>
            </div>

            {/* Window Controls Style (macOS Traffic Lights vs Standard) */}
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">
                  {language === 'ar' ? 'نمط أزرار التحكم بالنافذة' : 'Window controls'}
                </h3>
              </div>
              <div className="flex gap-2 bg-surface-hover ak-frame ak-frame-xl/1 p-1 ak-frame-border border-tint">
                <Button
                  type="button"
                  size="sm"
                  variant={windowControlsStyle === 'traffic-lights' ? 'primary' : 'ghost'}
                  onClick={() => {
                    if (windowControlsStyle !== 'traffic-lights') {
                      log.debug('Setting window controls style to traffic-lights');
                      setWindowControlsStyle('traffic-lights');
                    }
                  }}
                >
                  {language === 'ar' ? 'نمط ماك' : 'macOS'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={windowControlsStyle === 'standard' ? 'primary' : 'ghost'}
                  onClick={() => {
                    if (windowControlsStyle !== 'standard') {
                      log.debug('Setting window controls style to standard');
                      setWindowControlsStyle('standard');
                    }
                  }}
                >
                  {language === 'ar' ? 'قياسي' : 'Standard'}
                </Button>
              </div>
            </div>

            {/* Discord Rich Presence Darwin UI Switch */}
            <div className="flex items-center justify-between pt-1">
              <div>
                <h3 className="font-medium text-sm">
                  {language === 'ar' ? 'حالة ديسكورد (Discord Rich Presence)' : 'Discord Rich Presence'}
                </h3>
                <p className="text-xs text-ink-muted">{language === 'ar' ? 'عرض ما تستمع إليه على ديسكورد' : 'Show what you’re playing on Discord'}</p>
              </div>
              <Switch
                checked={discordRpcEnabled}
                onChange={(checked) => {
                  log.info('Discord RPC toggled:', checked);
                  setDiscordRpcEnabled(checked);
                }}
                glass
              />
            </div>
          </div>

          {/* Start-up & Window Behavior */}
          {/* Playback comfort & display (Sonora parity: stay-awake, explicit filter,
              lyric prefs, font size, motion/transparency, log folder) */}
          <div className="card-surface panel">
            <div>
              <h2 className="eyebrow font-semibold">
                {language === 'ar' ? 'الراحة والعرض' : 'Comfort & Display'}
              </h2>
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'إبقاء الجهاز مستيقظاً' : 'Keep device awake while playing'}</h3>
              </div>
              <Switch checked={stayAwake} onChange={(c) => { setStayAwake(c); persistPref('sadda_stay_awake', String(c)); }} glass />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'إخفاء المحتوى الصريح' : 'Hide explicit content'}</h3>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'تخطي المقاطع الصريحة في التشغيل التلقائي' : 'Skip explicit tracks in autoplay'}</p>
              </div>
              <Switch checked={hideExplicit} onChange={(c) => { setHideExplicit(c); persistPref('sadda_hide_explicit', String(c)); }} glass />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'تعتيم الكلمات غير النشطة' : 'Blur inactive lyrics'}</h3>
              </div>
              <Switch checked={lyricsBlur} onChange={(c) => { setLyricsBlur(c); persistPref('sadda_lyrics_blur', String(c)); applyPrefs(); }} glass />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'حجم الكلمات' : 'Lyrics size'}</h3>
              </div>
              <SettingsRange aria-label={language === 'ar' ? 'حجم كلمات الأغاني' : 'Lyrics size'} min={0.8} max={1.35} step={0.05} value={lyricsScale} onChange={(e) => { const v = parseFloat(e.target.value); setLyricsScale(v); persistPref('sadda_lyrics_scale', String(v)); applyPrefs(); }} />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'كتابة الكلمات باللاتينية' : 'Romanize lyrics'}</h3>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'تحويل اليابانية والصينية والكورية والسيريلية' : 'Transliterate CJK, Korean & Cyrillic scripts'}</p>
              </div>
              <Switch checked={romanizeOn} onChange={(c) => { setRomanizeOn(c); persistPref('sadda_romanize_lyrics', String(c)); }} glass />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'تداخل المقاطع (كروسفيد)' : 'Crossfade between tracks'}</h3>
              </div>
              <SettingsSelect
                aria-label={language === 'ar' ? 'تداخل المقاطع' : 'Crossfade between tracks'}
                value={crossfadeUI}
                onChange={(e) => { try { localStorage.setItem('sadda_crossfade_secs', e.target.value); } catch {} setCrossfadeUI(e.target.value); }}
              >
                {['0', '2', '4', '6', '8', '12'].map((v) => (
                  <option key={v} value={v}>{v === '0' ? (language === 'ar' ? 'إيقاف' : 'Off') : `${v}s`}</option>
                ))}
              </SettingsSelect>
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'مستوى الصوت الموحد' : 'Volume level'}</h3>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'توحيد ارتفاع الصوت بين المقاطع' : 'Normalize loudness across tracks (Loud adds a limiter)'}</p>
              </div>
              <SettingsSelect
                aria-label={language === 'ar' ? 'مستوى الصوت الموحد' : 'Volume level'}
                value={normLevel}
                onChange={(e) => { const v = e.target.value as NormalizationLevel; saveNormalizationLevel(v); setNormLevel(v); }}
              >
                {([
                  ['quiet', 'هادئ', 'Quiet'],
                  ['normal', 'عادي', 'Normal'],
                  ['loud', 'مرتفع', 'Loud'],
                  ['off', 'إيقاف', 'Off'],
                ] as const).map(([v, ar, en]) => (
                  <option key={v} value={v}>{language === 'ar' ? ar : en}</option>
                ))}
              </SettingsSelect>
            </div>
            <PlaybackOutputSettings language={language} />
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'حجم الخط' : 'Interface font size'}</h3>
              </div>
              <SettingsRange aria-label={language === 'ar' ? 'حجم خط الواجهة' : 'Interface font size'} min={0.85} max={1.2} step={0.05} value={fontScale} onChange={(e) => { const v = parseFloat(e.target.value); setFontScale(v); persistPref('sadda_font_scale', String(v)); applyPrefs(); }} />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'تقليل الحركة' : 'Reduce motion'}</h3>
              </div>
              <Switch checked={reduceMotion} onChange={(c) => { setReduceMotion(c); persistPref('sadda_reduce_motion', String(c)); applyPrefs(); }} glass />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'تقليل الشفافية' : 'Reduce transparency'}</h3>
              </div>
              <Switch checked={reduceTransparency} onChange={(c) => { setReduceTransparency(c); persistPref('sadda_reduce_transparency', String(c)); applyPrefs(); }} glass />
            </div>

          </div>

          {/* Fullscreen (Sonora parity: ambient, visualizer, controls autohide) */}
          <div className="card-surface panel">
            <div>
              <h2 className="eyebrow font-semibold">
                {language === 'ar' ? 'ملء الشاشة' : 'Fullscreen'}
              </h2>
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'خلفية الغلاف المحيطة' : 'Ambient cover backdrop'}</h3>
              </div>
              <Switch checked={ambient} onChange={(c) => { setAmbient(c); persistPref('sadda_ambient', String(c)); applyPrefs(); }} glass />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'حركة الخلفية' : 'Backdrop motion'}</h3>
              </div>
              <Switch checked={ambientMotion} onChange={(c) => { setAmbientMotion(c); persistPref('sadda_ambient_motion', String(c)); applyPrefs(); }} glass />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'نمط المعاين الصوتي' : 'Visualizer style'}</h3>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'في تبويب الغلاف فقط' : 'Artwork tab only'}</p>
              </div>
              <div className="flex gap-1.5 bg-surface-hover ak-frame ak-frame-xl/1 p-1 ak-frame-border border-tint">
                {(['none', 'bars', 'wave', 'both'] as const).map((s) => (
                  <Button key={s} type="button" size="sm" variant={visualizerStyle === s ? 'primary' : 'ghost'} onClick={() => { setVisualizerStyle(s); persistPref('sadda_visualizer_style', s); applyPrefs(); }} className="!text-xs capitalize">{s}</Button>
                ))}
              </div>
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'المعاين بمستوى المقطع' : 'Visualizer ignores volume'}</h3>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'رسم المقطع بمستواه الخاص لا بمستوى الصوت' : 'Draw the track at its own level, not the volume'}</p>
              </div>
              <Switch checked={visualizerAbsolute} onChange={(c) => { setVisualizerAbsolute(c); persistPref('sadda_visualizer_absolute', String(c)); applyPrefs(); }} glass />
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'إخفاء عناصر التحكم تلقائياً' : 'Controls autohide'}</h3>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'تلقائي يخفي بعد 1.5 ثانية من الخمول' : 'Automatic hides after 1.5s idle'}</p>
              </div>
              <div className="flex gap-1.5 bg-surface-hover ak-frame ak-frame-xl/1 p-1 ak-frame-border border-tint">
                {(['automatic', 'always-shown', 'always-hidden'] as const).map((m) => (
                  <Button key={m} type="button" size="sm" variant={fsAutohide === m ? 'primary' : 'ghost'} onClick={() => { setFsAutohide(m); persistPref('sadda_fullscreen_autohide', m); applyPrefs(); }} className="!text-xs">{m === 'automatic' ? (language === 'ar' ? 'تلقائي' : 'Auto') : m === 'always-shown' ? (language === 'ar' ? 'ظاهر' : 'Shown') : (language === 'ar' ? 'مخفي' : 'Hidden')}</Button>
                ))}
              </div>
            </div>
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'حجم كلمات ملء الشاشة' : 'Fullscreen lyrics size'}</h3>
              </div>
              <SettingsRange aria-label={language === 'ar' ? 'حجم كلمات الأغاني في وضع ملء الشاشة' : 'Fullscreen lyrics size'} min={0.8} max={1.35} step={0.05} value={fsLyricsScale} onChange={(e) => { const v = parseFloat(e.target.value); setFsLyricsScale(v); persistPref('sadda_fullscreen_lyrics_scale', String(v)); applyPrefs(); }} />
            </div>
            <div className="panel-header">
              <h3 className="font-medium text-sm">{language === 'ar' ? 'تخطيط الكلمات في ملء الشاشة' : 'Fullscreen lyrics layout'}</h3>
              <SettingsSelect
                aria-label={language === 'ar' ? 'تخطيط الكلمات في ملء الشاشة' : 'Fullscreen lyrics layout'}
                value={fsLyricsLayout}
                onChange={(event) => {
                  const layout = event.target.value === 'focused' ? 'focused' : 'classic';
                  setFsLyricsLayout(layout);
                  persistPref(StorageKeys.FULLSCREEN_LYRICS_LAYOUT, layout);
                }}
              >
                <option value="classic">{language === 'ar' ? 'كلاسيكي' : 'Classic'}</option>
                <option value="focused">{language === 'ar' ? 'التركيز على الكلمات' : 'Focused'}</option>
              </SettingsSelect>
            </div>
            <div className="flex items-center justify-between pt-1">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'كلمات كاريوكي' : 'Karaoke lyrics'}</h3>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'تمييز الكلمات كلمة بكلمة' : 'Word-by-word highlighting'}</p>
              </div>
              <Switch checked={karaokeOn} onChange={(c) => { setKaraokeOn(c); persistPref('sadda_karaoke_lyrics', String(c)); applyPrefs(); }} glass />
            </div>
          </div>

          {/* Start-up & Window Behavior */}
          <div className="card-surface panel">
            <div>
              <h2 className="eyebrow font-semibold">
                {language === 'ar' ? 'سلوك بدء التشغيل والنافذة' : 'Start-up & Window Behavior'}
              </h2>
            </div>

            {/* Launch on Login */}
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">
                  {language === 'ar' ? 'التشغيل عند بدء النظام' : 'Launch on login'}
                </h3>
              </div>
              <div className="flex gap-1.5 bg-surface-hover ak-frame ak-frame-xl/1 p-1 ak-frame-border border-tint">
                {(['off', 'minimized', 'normal'] as const).map((mode) => (
                  <Button
                    key={mode}
                    type="button"
                    size="sm"
                    variant={launchOnLogin === mode ? 'primary' : 'ghost'}
                    onClick={() => setLaunchOnLogin(mode)}
                    className="!text-xs"
                  >
                    {mode === 'off'
                      ? (language === 'ar' ? 'إيقاف' : 'Off')
                      : mode === 'minimized'
                        ? (language === 'ar' ? 'مصغر' : 'Minimized')
                        : (language === 'ar' ? 'طبيعي' : 'Normal')}
                  </Button>
                ))}
              </div>
            </div>

            {/* Close Button Minimizes */}
            <div className="flex items-center justify-between pt-1">
              <div>
                <h3 className="font-medium text-sm">
                  {language === 'ar' ? 'زر الإغلاق يصغر النافذة بدلاً من الإنهاء' : 'Close button minimizes instead of quitting'}
                </h3>
              </div>
              <Switch
                checked={closeToMinimize}
                onChange={(checked) => setCloseToMinimize(checked)}
                glass
              />
            </div>

          </div>


          {/* Playback Preferences (Shuffle Style) */}
          <div className="card-surface panel">
            <div>
              <h2 className="eyebrow font-semibold">
                {language === 'ar' ? 'تفضيلات التشغيل' : 'Playback Preferences'}
              </h2>
            </div>

            {/* Shuffle Style Selection */}
            <div className="flex items-start justify-between">
              <div className="max-w-sm space-y-1">
                <h3 className="font-medium text-sm">
                  {language === 'ar' ? 'نمط الترتيب العشوائي (الخلط)' : 'Shuffle style'}
                </h3>
                <p className="text-xs text-ink-muted">
                  {shuffleStyle === 'fewer-repeats'
                    ? (language === 'ar' ? 'يتجنب الأغاني التي استمعت إليها مؤخرًا' : 'Avoids recently played tracks')
                    : (language === 'ar' ? 'عشوائي بالكامل' : 'Fully random')}
                </p>
              </div>
              <div className="flex gap-1.5 bg-surface-hover ak-frame ak-frame-xl/1 p-1 ak-frame-border border-tint shrink-0">
                <Button
                  type="button"
                  size="sm"
                  variant={shuffleStyle === 'fewer-repeats' ? 'primary' : 'ghost'}
                  onClick={() => setShuffleStyle('fewer-repeats')}
                  className="!text-xs"
                >
                  {language === 'ar' ? 'تكرار أقل' : 'Fewer repeats'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={shuffleStyle === 'standard' ? 'primary' : 'ghost'}
                  onClick={() => setShuffleStyle('standard')}
                  className="!text-xs"
                >
                  {language === 'ar' ? 'قياسي' : 'Standard'}
                </Button>
              </div>
            </div>
          </div>


          {/* Search & Streaming Catalogs Toggles */}
          <div className="card-surface panel">
            <div>
              <div className="flex items-center gap-2">
                <SFSymbol name="magnifyingglass" className="w-4 h-4 text-sky-500 shrink-0" />
                <h2 className="eyebrow font-semibold">
                  {language === 'ar' ? 'مصادر البحث والكتالوجات الموسيقية' : 'Search & Streaming Catalogs'}
                </h2>
              </div>
            </div>

            <div className="space-y-3 pt-1">
              {/* Spotify Source */}
              <div className="flex items-center justify-between py-1">
                <div className="flex items-center gap-3">
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                  <div>
                    <span className="text-sm font-medium text-ink">Spotify</span>
                  </div>
                </div>
                <Switch
                  checked={sourceSpotify}
                  onChange={(checked) => {
                    setSourceSpotify(checked);
                    TauriBackendService.saveAppSetting('search_source_spotify', checked ? 'true' : 'false');
                  }}
                  glass
                />
              </div>

              {/* YouTube Music Source */}
              <div className="flex items-center justify-between py-1 border-t border-tint">
                <div className="flex items-center gap-3">
                  <div className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
                  <div>
                    <span className="text-sm font-medium text-ink">YouTube Music</span>
                  </div>
                </div>
                <Switch
                  checked={sourceYoutube}
                  onChange={(checked) => {
                    setSourceYoutube(checked);
                    TauriBackendService.saveAppSetting('search_source_youtube', checked ? 'true' : 'false');
                  }}
                  glass
                />
              </div>

              {/* SoundCloud Source */}
              <div className="flex items-center justify-between py-1 border-t border-tint">
                <div className="flex items-center gap-3">
                  <div className="w-2.5 h-2.5 rounded-full bg-orange-500 shrink-0" />
                  <div>
                    <span className="text-sm font-medium text-ink">SoundCloud</span>
                  </div>
                </div>
                <Switch
                  checked={sourceSoundCloud}
                  onChange={(checked) => {
                    setSourceSoundCloud(checked);
                    TauriBackendService.saveAppSetting('search_source_soundcloud', checked ? 'true' : 'false');
                  }}
                  glass
                />
              </div>

              {/* Apple Music catalog source */}
              <div className="flex items-center justify-between py-1 border-t border-tint">
                <div className="flex items-center gap-3">
                  <div className="w-2.5 h-2.5 rounded-full bg-pink-500 shrink-0" />
                  <div>
                    <span className="text-sm font-medium text-ink">Apple Music</span>
                    <p className="text-2xs text-ink-muted">Catalog and 30-second previews</p>
                  </div>
                </div>
                <Switch
                  checked={sourceApple}
                  onChange={(checked) => {
                    setSourceApple(checked);
                    void TauriBackendService.saveAppSetting('apple_enabled', checked ? 'true' : 'false');
                  }}
                  glass
                />
              </div>

              {/* iTunes Source */}
              <div className="flex items-center justify-between py-1 border-t border-tint">
                <div className="flex items-center gap-3">
                  <div className="w-2.5 h-2.5 rounded-full bg-pink-500 shrink-0" />
                  <div>
                    <span className="text-sm font-medium text-ink">iTunes</span>
                  </div>
                </div>
                <Switch
                  checked={sourceItunes}
                  onChange={(checked) => {
                    setSourceItunes(checked);
                    TauriBackendService.saveAppSetting('search_source_itunes', checked ? 'true' : 'false');
                  }}
                  glass
                />
              </div>

              {/* Subsonic / OpenSubsonic Source (self-hosted) */}
              <div className="flex items-center justify-between py-1 border-t border-tint">
                <div className="flex items-center gap-3">
                  <div className="w-2.5 h-2.5 rounded-full bg-cyan-500 shrink-0" />
                  <div>
                    <span className="text-sm font-medium text-ink">Subsonic</span>
                    <p className="text-2xs text-ink-muted">
                      {language === 'ar' ? 'مكتبتك الخاصة (Navidrome/Gonic/Airsonic)' : 'Your self-hosted library (Navidrome, Gonic, Airsonic)'}
                    </p>
                  </div>
                </div>
                <Switch
                  checked={sourceSubsonic}
                  onChange={(checked) => {
                    setSourceSubsonic(checked);
                    TauriBackendService.saveAppSetting('search_source_subsonic', checked ? 'true' : 'false');
                  }}
                  glass
                />
              </div>



            </div>
          </div>

          {/* Automatic Scrobbling, Sync & Privacy */}
          <div className="card-surface panel">
            <div>
              <h2 className="eyebrow font-semibold">
                {language === 'ar' ? 'المزامنة، التسجيل التلقائي والخصوصية' : 'Automatic Scrobbling, Sync & Privacy'}
              </h2>
            </div>

            {/* Last.fm Real-time Sync Toggle */}
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">
                  {language === 'ar' ? 'التسجيل في Last.fm' : 'Scrobble to Last.fm'}
                </h3>
              </div>
              <Switch
                checked={scrobbleSettings.autoSyncLastfm}
                onChange={(checked) => {
                  log.info('Last.fm auto-sync toggled:', checked);
                  setScrobbleSettings({ autoSyncLastfm: checked });
                }}
                glass
              />
            </div>

            {/* SoundCloud Tracks Scrobbling Toggle */}
            <div className="panel-header">
              <div>
                <h3 className="font-medium text-sm">
                  {language === 'ar' ? 'تسجيل مقاطع ساوندكلاود' : 'Scrobble SoundCloud tracks'}
                </h3>
              </div>
              <Switch
                checked={scrobbleSettings.scrobbleSoundCloud}
                onChange={(checked) => {
                  log.info('SoundCloud scrobble toggled:', checked);
                  setScrobbleSettings({ scrobbleSoundCloud: checked });
                }}
                glass
              />
            </div>

            {/* Privacy & Private Session */}
            <div className="flex items-center justify-between pt-1">
              <div>
                <div className="flex items-center gap-2">
                  <SFSymbol name="eye.slash" className="w-4 h-4 text-ink-muted shrink-0" />
                  <h3 className="font-medium text-sm">
                    {language === 'ar' ? 'الجلسة الخاصة (Private Session)' : 'Private session'}
                  </h3>
                </div>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'إخفاء استماعك عن ديسكورد وLast.fm' : 'Hides your listening from Discord and Last.fm'}</p>
              </div>
              <Switch
                checked={privateSession}
                onChange={(checked) => setPrivateSession(checked)}
                glass
              />
            </div>
          </div>

          {/* Storage (perf F1: 300 MB image cache budget) */}
          <div className="card-surface ak-frame ak-frame-2xl/6 p-6 space-y-4 border border-tint">
            <h4 className="eyebrow font-semibold">
              {language === 'ar' ? 'التخزين' : 'Storage'}
            </h4>
            <ImageCacheRow language={language} />
          </div>

          {/* Account & support */}
          <div className="card-surface ak-frame ak-frame-2xl/6 p-6 space-y-4 border border-tint">
            <h4 className="eyebrow font-semibold">
              {language === 'ar' ? 'الحساب والدعم' : 'Account & support'}
            </h4>
            <div className="flex flex-wrap gap-3">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  log.debug('Re-run onboarding from Settings');
                  resetOnboarding();
                }}
              >
                {language === 'ar' ? 'إعداد الملف الشخصي' : 'Set up your profile'}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  log.debug('Opening bug report dialog');
                  setBugModalOpen(true);
                }}
              >
                {language === 'ar' ? 'الإبلاغ عن خطأ' : 'Report a Bug'}
              </Button>
              {user.guest ? (
                cloudAvailable && (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      log.debug('Sign in from guest mode');
                      startSignIn();
                    }}
                  >
                    {language === 'ar' ? 'تسجيل الدخول' : 'Sign in or create account'}
                  </Button>
                )
              ) : (
              <Button
                variant="destructive"
                size="sm"
                onClick={() => {
                  log.debug('Sign out from Settings');
                  signOut();
                }}
              >
                {language === 'ar' ? 'تسجيل الخروج' : 'Sign Out'}
              </Button>
              )}
            </div>
            <div className="flex items-center justify-between pt-1">
              <div>
                <h3 className="font-medium text-sm">{language === 'ar' ? 'فتح مجلد السجلات' : 'Open log folder'}</h3>
                <p className="text-xs text-ink-muted mt-0.5">{language === 'ar' ? 'لتقارير الأخطاء' : 'For bug reports'}</p>
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={async () => {
                const dir = await TauriBackendService.getLogDir();
                if (dir) { try { const { invoke } = await import('@tauri-apps/api/core'); await invoke('plugin:opener|open_path', { path: dir }); } catch { /* noop */ } }
              }}>{language === 'ar' ? 'فتح' : 'Open'}</Button>
            </div>
          </div>

          {/* About (Sonora about-page parity: version + source) */}
          <div className="card-surface ak-frame ak-frame-2xl/6 p-6 border border-tint">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div>
                <h3 className="font-medium text-sm">Sadda {appVersion || ''}</h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  {language === 'ar' ? 'مشغل موسيقى مفتوح المصدر' : 'Open-source music player · GPL-3.0'}
                </p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {releasesUrl && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      log.debug('Check for updates from Settings');
                      openUpdaterModal();
                    }}
                  >
                    {language === 'ar' ? 'التحقق من التحديثات' : 'Check for Updates'}
                  </Button>
                )}
                {sourceUrl && (
                  <Button variant="ghost" size="sm" onClick={() => { void openExternalUrl(sourceUrl); }}>
                    {language === 'ar' ? 'الكود المصدري' : 'Source code'}
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<SFSymbol name="keyboard" className="w-3.5 h-3.5" />}
                  onClick={() => window.dispatchEvent(new Event('sadda:open-shortcuts'))}
                >
                  {language === 'ar' ? 'اختصارات المفاتيح' : 'Keyboard shortcuts'}
                </Button>
              </div>
            </div>
          </div>
        {/* Bug Report Modal */}
        <BugReportModal isOpen={bugModalOpen} onClose={() => setBugModalOpen(false)} />
        <AppearanceDialog open={appearanceOpen} onClose={() => setAppearanceOpen(false)} language={language} />

    </>
  );
};
