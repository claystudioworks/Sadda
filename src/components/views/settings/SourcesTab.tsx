import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TimeoutError, withTimeout } from '../../../utils/asyncTimeout';
import { Badge, Button } from '@pikoloo/darwin-ui';
import { FrameModal as Modal } from '../../ui/FrameModal';
import { useUser } from '../../../context/UserContext';
import { usePlayerStatic } from '../../../context/PlayerContext';
import { SFSymbol, type SFSymbolName } from '../../icons/SFSymbol';
import { createLogger } from '../../../utils/logger';
import { isTauriEnvironment, openExternalUrl, TauriBackendService } from '../../../utils/tauriBackend';
import { setLastfmApiKey } from '../../../services/lastfmClient';
import { backendErrorMessage, hasBackendCode } from '../../../utils/backend/errors';
import { getAppSetting, deleteAppSetting } from '../../../utils/backend/library';
import { AppleMusicCatalog } from '../../../services/appleMusicCatalog';
import { reopenMusicSetup } from '../../../storage/musicSetup';
import { HifiSettings } from './HifiSettings';
import { SourceAccountSettings, SubsonicSettings } from './SourceAccountSettings';

const log = createLogger('SourcesTab');
const configuredProvidersKey = ['settings', 'configured-providers'] as const;
const ytdlpStatusKey = ['settings', 'ytdlp-status'] as const;
const youtubeBrowserKey = ['settings', 'youtube-cookie-browser'] as const;

const inputClass =
  'flex-1 min-w-0 rounded-xl bg-black/20 border border-black/5 dark:border-white/10 px-3 py-1.5 text-xs outline-none focus:border-link';

interface FieldSpec {
  key: string;
  label: string;
  /** Secret values are never shown back; the field only says "Saved". */
  secret?: boolean;
  placeholder?: string;
  /** Runs after a successful save or clear (e.g. push the value into a service). */
  onChange?: (value: string) => void;
}

interface ProviderSpec {
  id: string;
  name: string;
  icon: SFSymbolName;
  description: { en: string; ar: string };
  helpUrl?: string;
  helpLabel?: { en: string; ar: string };
  fields: FieldSpec[];
}

const PROVIDERS: ProviderSpec[] = [
  {
    id: 'apple',
    name: 'Apple Music',
    icon: 'music.note',
    description: {
      en: 'Catalog search, artists, albums, songs, videos and 30-second previews. Enable it in Preferences. Sadda reads a public catalog token automatically; account and bearer tokens are optional advanced settings.',
      ar: 'بحث كتالوج Apple Music والفنانين والألبومات والأغاني والفيديوهات والمعاينات. فعّله من التفضيلات؛ رمز الكتالوج العام يُقرأ تلقائياً.',
    },
    helpUrl: 'https://am-docs.syncfm.dev/',
    helpLabel: { en: 'Catalog API reference', ar: 'مرجع واجهة الكتالوج' },
    fields: [
      { key: 'apple_storefront', label: 'Storefront (two-letter code)', placeholder: 'us' },
      { key: 'apple_bearer_token', label: 'Bearer token (optional)', secret: true },
      { key: 'apple_user_token', label: 'Media user token (optional)', secret: true },
    ],
  },
  {
    id: 'lastfm',
    name: 'Last.fm',
    icon: 'music.note.list',
    description: {
      en: 'Artist info, similar artists and scrobbling. Official builds include a key; add your own to use your Last.fm API account.',
      ar: 'معلومات الفنانين والفنانين المشابهين وتسجيل الاستماع. أضف مفتاحك الخاص لاستخدام حساب Last.fm API.',
    },
    helpUrl: 'https://www.last.fm/api/account/create',
    helpLabel: { en: 'Create a Last.fm API account', ar: 'إنشاء حساب Last.fm API' },
    fields: [
      { key: 'lastfm_api_key', label: 'API key', placeholder: 'API key', onChange: (v) => setLastfmApiKey(v) },
      { key: 'lastfm_api_secret', label: 'Shared secret', secret: true, placeholder: 'Shared secret' },
    ],
  },
  {
    id: 'genius',
    name: 'Genius',
    icon: 'quote.bubble',
    description: {
      en: 'Optional. A token improves Genius lyrics search; lyrics still work without it.',
      ar: 'اختياري. الرمز يحسن البحث عن كلمات الأغاني في Genius، والكلمات تعمل بدونه.',
    },
    helpUrl: 'https://genius.com/api-clients',
    helpLabel: { en: 'Create a Genius API client', ar: 'إنشاء عميل Genius API' },
    fields: [{ key: 'genius_access_token', label: 'Client access token', secret: true, placeholder: 'Access token' }],
  },
  {
    id: 'spotify',
    name: 'Spotify',
    icon: 'spotify',
    description: {
      en: 'Free accounts import their library; Premium accounts also connect the Sonora catalog session. A custom client ID is optional.',
      ar: 'الحساب المجاني يستورد المكتبة، وPremium يربط جلسة كتالوج Sonora. معرّف التطبيق المخصص اختياري.',
    },
    helpUrl: 'https://developer.spotify.com/dashboard',
    helpLabel: { en: 'Open the Spotify developer dashboard', ar: 'فتح لوحة مطوري Spotify' },
    fields: [
      { key: 'spotify_client_id', label: 'Custom client ID (optional)', placeholder: 'Client ID' },
    ],
  },
  {
    id: 'soundcloud',
    name: 'SoundCloud',
    icon: 'music.note',
    description: {
      en: 'Connect your account to sync your likes.',
      ar: 'اربط حسابك لمزامنة إعجاباتك.',
    },
    fields: [],
  },
  {
    id: 'subsonic',
    name: 'Subsonic',
    icon: 'waveform',
    description: {
      en: 'Connect to your own Subsonic-compatible music server.',
      ar: 'اتصل بخادم الموسيقى الخاص بك المتوافق مع Subsonic.',
    },
    fields: [],
  },
  {
    id: 'hifi',
    name: 'HiFi (Tidal)',
    icon: 'waveform',
    description: {
      en: 'These credentials are only needed for Tidal device sign-in on the built-in Hi-Fi server.',
      ar: 'بيانات الاعتماد هذه مطلوبة فقط لتسجيل دخول جهاز Tidal على خادم Hi-Fi المدمج.',
    },
    fields: [
      { key: 'tidal_auth_client_id', label: 'Auth client ID', secret: true },
      { key: 'tidal_auth_client_secret', label: 'Auth client secret', secret: true },
      { key: 'tidal_request_client_id', label: 'Request client ID', secret: true },
      { key: 'tidal_request_client_secret', label: 'Request client secret', secret: true },
    ],
  },
  {
    id: 'deezer',
    name: 'Deezer',
    icon: 'music.note',
    description: {
      en: 'Optional fallback key, used only if it cannot be read from Deezer automatically. It must be the 16-character key; wrong values are rejected.',
      ar: 'مفتاح احتياطي اختياري يُستخدم فقط إذا تعذرت قراءته تلقائيًا من Deezer.',
    },
    fields: [{ key: 'deezer_master_key', label: 'Stream key', secret: true }],
  },
];

const OUT_OF_THE_BOX: Array<{ name: string; icon: SFSymbolName; en: string; ar: string }> = [
  { name: 'YouTube Music', icon: 'youtube', en: 'Search and playback. Sadda downloads and updates yt-dlp automatically.', ar: 'البحث والتشغيل. يقوم صدى بتنزيل yt-dlp وتحديثه تلقائيًا.' },
  { name: 'SoundCloud', icon: 'soundcloud', en: 'Public tracks. Connect your account in Preferences for likes.', ar: 'المقاطع العامة. اربط حسابك من التفضيلات للإعجابات.' },
  { name: 'Local files', icon: 'folder', en: 'Add a music folder from your Library.', ar: 'أضف مجلد موسيقى من مكتبتك.' },
];

const CredentialField: React.FC<{ field: FieldSpec; isAr: boolean }> = ({ field, isAr }) => {
  const client = useQueryClient();
  const queryKey = ['settings', 'provider-field', field.key];
  const { data: stored } = useQuery({
    queryKey,
    queryFn: async () => {
      const value = (await TauriBackendService.getAppSetting(field.key))?.trim() || '';
      // Project secrets to presence before Query sees the result.
      return { hasValue: !!value, label: field.secret ? '' : value };
    },
    staleTime: 0,
    gcTime: 0,
  });
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const updateStored = (value: string) => {
    client.setQueryData(queryKey, { hasValue: !!value, label: field.secret ? '' : value });
    void client.invalidateQueries({ queryKey: configuredProvidersKey });
  };

  const save = async () => {
    const value = draft.trim();
    if (!value) return;
    setBusy(true);
    setMsg('');
    try {
      await TauriBackendService.saveAppSetting(field.key, value);
      updateStored(value);
      setDraft('');
      field.onChange?.(value);
      setMsg(isAr ? 'تم الحفظ' : 'Saved');
    } catch (e) {
      log.warn('Saving credential failed', { key: field.key, e });
      setMsg(isAr ? 'تعذر الحفظ' : 'Could not save');
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    setMsg('');
    try {
      await TauriBackendService.deleteAppSetting(field.key);
      updateStored('');
      field.onChange?.('');
    } catch (e) {
      log.warn('Clearing credential failed', { key: field.key, e });
      setMsg(isAr ? 'تعذر الحذف' : 'Could not clear');
    } finally {
      setBusy(false);
    }
  };

  const hasValue = !!stored?.hasValue;
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-ink-muted">{field.label}</span>
        {hasValue && <Badge variant="secondary">{isAr ? 'محفوظ' : 'Saved'}</Badge>}
      </div>
      <div className="flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void save(); }}
          placeholder={hasValue ? (field.secret ? '•••••••• (saved)' : stored.label) : (field.placeholder || field.label)}
          type={field.secret ? 'password' : 'text'}
          spellCheck={false}
          autoComplete="off"
          aria-label={field.label}
          className={inputClass}
        />
        <Button variant="secondary" size="sm" disabled={busy || !draft.trim()} onClick={() => void save()}>
          {isAr ? 'حفظ' : 'Save'}
        </Button>
        {hasValue && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void clear()}>
            {isAr ? 'مسح' : 'Clear'}
          </Button>
        )}
      </div>
      {msg && <p className="text-xs text-ink-muted">{msg}</p>}
    </div>
  );
};

/** yt-dlp version + "Update now": the fix when YouTube playback breaks. */
type YtdlpStatus = {
  available: boolean;
  version: string | null;
  /** Why the download failed: GitHub refused this region, or could not be reached. */
  error?: 'region_blocked' | 'unreachable' | 'failed' | null;
  httpStatus?: number | null;
};

/** Longest the row may say "Checking…" before it gives up and says why. */
const YTDLP_STATUS_BUDGET_MS = 30_000;

function ytdlpUnavailableText(s: YtdlpStatus, isAr: boolean): string {
  if (s.error === 'region_blocked') {
    const code = s.httpStatus ?? 403;
    return isAr
      ? `${code} — GitHub يحظر التنزيل في بلدك. ثبّت yt-dlp يدويًا وأضِفه إلى PATH، أو استخدم VPN.`
      : `${code} — GitHub blocks downloads in your country. Install yt-dlp manually and add it to PATH, or use a VPN.`;
  }
  if (s.error === 'unreachable') {
    return isAr
      ? 'تعذّر الوصول إلى GitHub لتنزيل yt-dlp (قد يكون محظورًا في بلدك). ثبّته يدويًا أو استخدم VPN.'
      : "Couldn't reach GitHub to download yt-dlp (it may be blocked in your country). Install it manually or use a VPN.";
  }
  return isAr ? 'yt-dlp غير متاح (يتطلب اتصالاً بالإنترنت للتنزيل)' : 'yt-dlp unavailable (needs a connection to download)';
}

const YtdlpStatusRow: React.FC<{ isAr: boolean }> = ({ isAr }) => {
  const client = useQueryClient();
  const [msg, setMsg] = useState('');
  const { data, error, refetch } = useQuery({
    queryKey: ytdlpStatusKey,
    queryFn: async () => {
      const { invoke } = await import('@tauri-apps/api/core');
      return withTimeout(invoke<YtdlpStatus>('ytdlp_status'), YTDLP_STATUS_BUDGET_MS, 'yt-dlp status');
    },
    staleTime: 0,
  });
  const status: YtdlpStatus | null = data ?? (error ? {
    available: false, version: null, error: error instanceof TimeoutError ? 'unreachable' : null,
  } : null);
  const { mutate: update, isPending: busy } = useMutation({
    mutationFn: async () => {
      await client.cancelQueries({ queryKey: ytdlpStatusKey });
      const { invoke } = await import('@tauri-apps/api/core');
      return invoke<string | null>('ytdlp_update');
    },
    onMutate: () => { setMsg(''); },
    onSuccess: version => {
      client.setQueryData<YtdlpStatus>(ytdlpStatusKey, { available: true, version });
      setMsg(isAr ? 'تم التحديث' : 'Up to date');
    },
    onError: async e => {
      log.warn('ytdlp_update failed', e);
      if (hasBackendCode(e, 'unsupported', 'network')) {
        await refetch();
      } else {
        setMsg(backendErrorMessage(e, isAr ? 'ar' : 'en'));
      }
    },
  });

  const failed = status !== null && !status.available;
  return (
    <div className="flex items-center justify-between gap-3 ps-7">
      <span className={`text-xs ${failed && status?.error ? 'text-amber-400' : 'text-ink-muted'}`}>
        {status === null
          ? (isAr ? 'جارٍ التحقق من yt-dlp…' : 'Checking yt-dlp…')
          : status.available
            ? `yt-dlp ${status.version || ''}`.trim()
            : ytdlpUnavailableText(status, isAr)}
        {msg && <span className="ms-2 text-ink-faint">· {msg}</span>}
      </span>
      <Button variant="secondary" size="sm" disabled={busy} onClick={() => void update()}>
        {busy ? (isAr ? 'جارٍ التحديث…' : 'Updating…') : (isAr ? 'تحديث الآن' : 'Update now')}
      </Button>
    </div>
  );
};

const RememberedYoutubeBrowser: React.FC<{ isAr: boolean }> = ({ isAr }) => {
  const client = useQueryClient();
  const { data: browser } = useQuery({
    queryKey: youtubeBrowserKey, queryFn: () => getAppSetting('youtube_cookie_browser'), staleTime: 0,
  });
  const forget = useMutation({
    mutationFn: () => deleteAppSetting('youtube_cookie_browser'),
    onSuccess: () => client.invalidateQueries({ queryKey: youtubeBrowserKey }),
  });
  if (!browser) return null;
  return (
    <div className="flex items-center justify-between gap-3 ps-7">
      <span className="text-xs text-ink-muted">{isAr ? `المتصفح المحفوظ: ${browser}` : `YouTube cookie browser: ${browser}`}</span>
      <Button variant="ghost" size="sm" disabled={forget.isPending} onClick={() => forget.mutate()}>
        {isAr ? 'نسيان' : 'Forget'}
      </Button>
    </div>
  );
};

/**
 * Settings → Sources: which sources work out of the box, and the credentials
 * the optional ones need. Every value is stored by the Rust backend (secrets
 * in the OS keychain); nothing here is compiled into the app.
 */
export const SourcesTab: React.FC = () => {
  const { language, setCurrentView } = usePlayerStatic();
  const { user } = useUser();
  const isAr = language === 'ar';
  const desktop = isTauriEnvironment();

  return (
    <div className="flex flex-col gap-6">
      <div className="card-surface ak-frame ak-frame-2xl/6 p-6 space-y-4 border border-tint">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SFSymbol name="checkmark.circle.fill" className="w-4 h-4 text-green-500 shrink-0" />
            <h2 className="eyebrow font-semibold">
              {isAr ? 'يعمل مباشرة' : 'Works out of the box'}
            </h2>
          </div>
          <Button type="button" variant="secondary" size="sm" onClick={() => {
            reopenMusicSetup(user.id, !!user.guest);
            setCurrentView('home');
          }}>
            {isAr ? 'إعداد مصادر الموسيقى' : 'Set up music sources'}
          </Button>
        </div>
        {OUT_OF_THE_BOX.map((s) => (
          <div key={s.name} className="space-y-2">
            <div className="flex items-start gap-3">
              <SFSymbol name={s.icon} className="w-4 h-4 mt-0.5 text-ink-muted shrink-0" />
              <div>
                <div className="text-sm font-medium">{s.name}</div>
                <p className="text-xs text-ink-muted">{isAr ? s.ar : s.en}</p>
              </div>
            </div>
            {s.name === 'YouTube Music' && desktop && <>
              <YtdlpStatusRow isAr={isAr} />
              <RememberedYoutubeBrowser isAr={isAr} />
            </>}
          </div>
        ))}

      </div>

      {!desktop && (
        <p className="text-xs text-amber-400">
          {isAr ? 'إعدادات الخوادم ومفاتيح API متاحة في تطبيق سطح المكتب فقط.' : 'Server and API key settings are available in the desktop app.'}
        </p>
      )}

      <ConnectionsCard isAr={isAr} desktop={desktop} />
    </div>
  );
};

/** Which providers have at least one saved key (drives the tile's "Connected" dot). */
function useConfiguredProviders(desktop: boolean): Record<string, boolean> {
  const { data } = useQuery({
    queryKey: configuredProvidersKey,
    enabled: desktop,
    staleTime: 0,
    queryFn: async () => Object.fromEntries(await Promise.all(PROVIDERS.map(async p => {
      if (p.id === 'apple' || p.id === 'subsonic' || p.id === 'hifi') {
        return [p.id, await TauriBackendService.getAppSetting(`${p.id}_enabled`) === 'true'] as const;
      }
      const values = await Promise.all(p.fields.map(f => TauriBackendService.getAppSetting(f.key)));
      return [p.id, values.some(value => !!value?.trim())] as const;
    }))),
  });
  return data ?? {};
}

/**
 * Connections, Discord-style: one tile per service, the keys live behind a
 * per-provider dialog instead of a wall of inputs on the page.
 */
const ConnectionsCard: React.FC<{ isAr: boolean; desktop: boolean }> = ({ isAr, desktop }) => {
  const { user } = useUser();
  const [openId, setOpenId] = useState<string | null>(null);
  const client = useQueryClient();
  const appleCheck = useMutation({ mutationFn: () => AppleMusicCatalog.verifyTokenValidity() });
  const appleMessage = appleCheck.isPending ? (isAr ? 'جارٍ التحقق...' : 'Checking...')
    : appleCheck.isError ? (isAr ? 'تعذر الاتصال بالكتالوج' : 'Could not connect to the catalog')
    : appleCheck.isSuccess ? (appleCheck.data
      ? (isAr ? 'اتصال الكتالوج يعمل' : 'Catalog connection works')
      : (isAr ? 'رفضت Apple Music رمز الكتالوج' : 'Apple Music rejected the catalog token')) : '';
  const configured = useConfiguredProviders(desktop);
  const open = PROVIDERS.find((p) => p.id === openId) || null;

  const accounts: Record<string, boolean | undefined> = {
    lastfm: Boolean(user.lastfmConnected),
    spotify: Boolean(user.spotifyConnected),
    soundcloud: Boolean(user.soundcloudConnected),
  };
  const providers = desktop ? PROVIDERS : PROVIDERS.filter((p) => accounts[p.id] !== undefined);
  const refresh = () => { void client.invalidateQueries({ queryKey: configuredProvidersKey }); };

  const close = () => {
    setOpenId(null);
    appleCheck.reset();
    refresh();
  };

  return (
    <div className="card-surface ak-frame ak-frame-2xl/6 p-6 space-y-4 border border-tint">
      <div className="space-y-1">
        <h2 className="eyebrow font-semibold">{isAr ? 'الاتصالات' : 'Connections'}</h2>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {providers.map((p) => {
          const on = accounts[p.id] ?? Boolean(configured[p.id]);
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setOpenId(p.id)}
              aria-haspopup="dialog"
              className="group flex flex-col items-center gap-2 ak-frame ak-frame-xl/4 py-4 ak-frame-border border-tint bg-black/10 px-3 text-center transition-colors hover:bg-surface-hover hover:border-ink-faint cursor-pointer"
            >
              <span className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-white/5">
                <SFSymbol name={p.icon} className="w-5 h-5 text-ink" />
                {on && (
                  <span
                    className="absolute -bottom-0.5 -end-0.5 h-3 w-3 rounded-full bg-green-500 ring-2 ring-surface"
                    aria-hidden
                  />
                )}
              </span>
              <span className="text-sm font-medium leading-tight">{p.name}</span>
              <span className={`text-2xs ${on ? 'text-green-500' : 'text-ink-faint'}`}>
                {on ? (isAr ? 'متصل' : 'Connected') : (isAr ? 'إعداد' : 'Set up')}
              </span>
            </button>
          );
        })}
      </div>

      <Modal isOpen={Boolean(open)} onClose={close} title={open?.name || ''} size="md" glass>
        {open && (
          <div className="space-y-4 pt-1">
            {open.id === 'hifi' && <HifiSettings language={isAr ? 'ar' : 'en'} />}
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/5">
                <SFSymbol name={open.icon} className="w-5 h-5 text-ink" />
              </span>
              <p className="text-xs leading-relaxed text-ink-muted">
                {isAr ? open.description.ar : open.description.en}
              </p>
            </div>
            {(open.id === 'lastfm' || open.id === 'spotify' || open.id === 'soundcloud') && (
              <SourceAccountSettings key={open.id} id={open.id} isAr={isAr} onConnect={close} />
            )}
            {open.id === 'subsonic' && <SubsonicSettings language={isAr ? 'ar' : 'en'} onChange={refresh} />}
            {desktop && open.fields.map((f) => (
              <CredentialField key={f.key} field={f} isAr={isAr} />
            ))}
            {open.id === 'apple' && (
              <div className="space-y-1">
                <Button variant="secondary" size="sm" disabled={appleCheck.isPending} onClick={() => appleCheck.mutate()}>
                  {isAr ? 'اختبار الاتصال' : 'Test catalog connection'}
                </Button>
                {appleMessage && <p className="text-xs text-ink-muted" role="status">{appleMessage}</p>}
              </div>
            )}
            {desktop && open.helpUrl && (
              <button
                type="button"
                onClick={() => { void openExternalUrl(open.helpUrl!); }}
                className="text-xs text-link hover:underline cursor-pointer"
              >
                {isAr ? open.helpLabel?.ar : open.helpLabel?.en}
              </button>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};
