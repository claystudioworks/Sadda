import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button } from '@pikoloo/darwin-ui';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useUser } from '../../context/UserContext';
import { useLocalLibrary } from '../../hooks/useLocalLibrary';
import { requestSettingsTab } from '../../navigation/settingsTab';
import {
  MUSIC_SOURCES, readMusicSetup, saveMusicSetup, subscribeToMusicSetupReopen, type MusicSetup, type MusicSource,
} from '../../storage/musicSetup';
import { isTauriEnvironment } from '../../utils/tauriBackend';
import { SFSymbol } from '../icons/SFSymbol';

const SOURCE_NAMES = { spotify: 'Spotify', youtube: 'YouTube Music', soundcloud: 'SoundCloud', local: 'Local files' };
const SOURCE_ICONS = { spotify: 'spotify', youtube: 'youtube', soundcloud: 'soundcloud', local: 'folder' } as const;

export function GettingStartedCard() {
  const { user } = useUser();
  return <MusicSetupCard key={user.id} accountId={user.id} guest={!!user.guest} />;
}

function MusicSetupCard({ accountId, guest }: { accountId: string; guest: boolean }) {
  const { language, setCurrentView } = usePlayerStatic();
  const [setup, setSetup] = useState(() => readMusicSetup(accountId, guest));
  const titleId = useId();
  useEffect(() => subscribeToMusicSetupReopen(id => {
    if (id === accountId) setSetup(previous => ({ ...previous, dismissed: false }));
  }), [accountId]);
  const isAr = language === 'ar';
  const desktop = isTauriEnvironment();
  if (setup.dismissed) return null;

  const update = (next: MusicSetup) => {
    setSetup(next);
    saveMusicSetup(accountId, next);
  };
  const search = () => {
    setCurrentView('search');
    document.getElementById('topbar-search-input')?.focus();
  };
  const openSources = () => {
    requestSettingsTab('sources');
    setCurrentView('settings');
  };

  return (
    <section aria-labelledby={titleId} className="card-surface ak-frame ak-frame-2xl/6 space-y-4 border border-tint">
      <div>
        <h2 id={titleId} className="text-lg font-special text-ink">
          {isAr ? 'أين تستمع إلى الموسيقى؟' : 'Where do you listen to music?'}
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          {isAr ? 'اختر مصادرك لاستيراد قوائم التشغيل أو إضافة ملفاتك أو البحث عن أغنية.' : 'Choose your sources to import playlists, add your files, or find a song to play.'}
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {MUSIC_SOURCES.filter(source => desktop || source !== 'local').map(source => {
          const selected = setup.sources.includes(source);
          return (
            <Button
              key={source}
              type="button"
              size="sm"
              variant={selected ? 'primary' : 'secondary'}
              aria-pressed={selected}
              leftIcon={<SFSymbol name={SOURCE_ICONS[source]} className="w-4 h-4" />}
              onClick={() => update({
                ...setup,
                sources: selected ? setup.sources.filter(item => item !== source) : [...setup.sources, source],
              })}
            >
              {isAr && source === 'local' ? 'ملفات محلية' : SOURCE_NAMES[source]}
            </Button>
          );
        })}
      </div>

      {MUSIC_SOURCES.filter(source => setup.sources.includes(source)).map(source => source === 'local'
        ? desktop && <LocalMusicSetup key={source} />
        : <StreamingSetup key={source} source={source} onSearch={search} />)}

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant={setup.sources.length ? 'ghost' : 'primary'} size="sm" onClick={search}>
          {isAr ? 'ابحث عن أغنية' : 'Search for a song'}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={openSources}>
          {isAr ? 'مصادر أخرى' : 'More sources'}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="ms-auto" onClick={() => update({ ...setup, dismissed: true })}>
          {isAr ? 'تخطي الإعداد' : 'Skip setup'}
        </Button>
      </div>
    </section>
  );
}

function StreamingSetup({ source, onSearch }: { source: Exclude<MusicSource, 'local'>; onSearch: () => void }) {
  const { user, setAuthStep } = useUser();
  const {
    language, setCurrentView, importSpotifyPlaylist, importYouTubePlaylist, importSoundCloudPlaylist,
    syncSpotifyLibrary, syncSoundCloudLikes, isSyncingSpotify, isSyncingSoundCloud,
  } = usePlayerStatic();
  const [link, setLink] = useState('');
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState('');
  const inputId = useId();
  const isAr = language === 'ar';
  const name = SOURCE_NAMES[source];
  const importer = { spotify: importSpotifyPlaylist, youtube: importYouTubePlaylist, soundcloud: importSoundCloudPlaylist }[source];
  const accountProvider = source === 'youtube' ? null : source;
  const connected = source === 'spotify' ? user.spotifyConnected : user.soundcloudConnected;
  const syncing = source === 'spotify' ? isSyncingSpotify : isSyncingSoundCloud;

  const importPlaylist = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const url = link.trim();
    if (!url || importing) return;
    setImporting(true);
    setNotice('');
    try {
      if (await importer(url, true)) {
        setLink('');
      } else {
        setNotice(isAr ? 'تعذّر الاستيراد. تحقّق من الرابط أو ابحث عن أغنية.' : 'Could not import this playlist. Check the link or search for a song.');
      }
    } finally {
      setImporting(false);
    }
  };

  const connectOrSync = async () => {
    if (!accountProvider || syncing) return;
    if (!connected) {
      setAuthStep(`register-${accountProvider}`);
      return;
    }
    setNotice('');
    const count = accountProvider === 'spotify'
      ? await syncSpotifyLibrary().then(result => result.likesCount + result.playlistsCount)
      : await syncSoundCloudLikes();
    if (count > 0) setCurrentView('library');
    else setNotice(isAr ? 'لم تتم إضافة أي عناصر. جرّب استيراد قائمة تشغيل.' : 'No music was added. Try importing a playlist.');
  };

  return (
    <div className="space-y-2 rounded-control border border-tint p-3">
      <h3 className="text-sm font-semibold text-ink">{name}</h3>
      <form onSubmit={importPlaylist} className="flex flex-wrap items-center gap-2">
        <label htmlFor={inputId} className="sr-only">
          {isAr ? `رابط قائمة تشغيل ${name}` : `${name} playlist link`}
        </label>
        <input
          id={inputId}
          dir="ltr"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={link}
          onChange={event => { setLink(event.target.value); setNotice(''); }}
          disabled={importing}
          placeholder={isAr ? 'ألصق رابط قائمة تشغيل' : 'Paste a playlist link'}
          className="min-w-32 flex-1 rounded-control border border-tint bg-surface-hover px-3 py-1.5 text-sm text-ink focus-visible:outline-2 focus-visible:outline-link"
        />
        <Button type="submit" variant="secondary" size="sm" disabled={importing || !link.trim()}>
          {importing ? (isAr ? 'جارٍ الاستيراد…' : 'Importing…') : (isAr ? 'استيراد' : 'Import playlist')}
        </Button>
      </form>
      {accountProvider && (
        <Button type="button" variant="ghost" size="sm" disabled={syncing} onClick={() => void connectOrSync()}>
          {syncing ? (isAr ? 'جارٍ المزامنة…' : 'Syncing…') : connected
            ? (source === 'soundcloud' ? (isAr ? 'مزامنة الإعجابات' : 'Sync likes') : (isAr ? 'مزامنة المكتبة' : 'Sync library'))
            : (isAr ? `ربط ${name}` : `Connect ${name}`)}
        </Button>
      )}
      {notice && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          <p role="status">{notice}</p>
          <Button type="button" variant="ghost" size="sm" onClick={onSearch}>
            {isAr ? 'البحث عن أغنية' : 'Search music instead'}
          </Button>
        </div>
      )}
    </div>
  );
}

function LocalMusicSetup() {
  const { language, setCurrentView } = usePlayerStatic();
  const { addFolder, folders, scanning, error } = useLocalLibrary();
  const [empty, setEmpty] = useState(false);
  const isAr = language === 'ar';

  const pickFolder = async () => {
    setEmpty(false);
    const count = await addFolder();
    if (count === 0) setEmpty(true);
    if (count !== null && count > 0) setCurrentView('library');
  };

  return (
    <div className="space-y-2 rounded-control border border-tint p-3">
      <h3 className="text-sm font-semibold text-ink">{isAr ? 'ملفات محلية' : 'Local files'}</h3>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" disabled={scanning} onClick={() => void pickFolder()}>
          {scanning ? (isAr ? 'جارٍ فحص المجلد…' : 'Scanning…') : (isAr ? 'إضافة مجلد موسيقى' : 'Add music folder')}
        </Button>
        {folders.length > 0 && (
          <Button type="button" variant="ghost" size="sm" onClick={() => setCurrentView('library')}>
            {isAr ? 'فتح المكتبة' : 'Open Library'}
          </Button>
        )}
      </div>
      {(error || empty) && (
        <p role="status" className="text-xs text-ink-muted">
          {error
            ? (isAr ? 'تعذّر فحص المجلد. اختر مجلدًا آخر.' : 'Could not scan that folder. Try another one.')
            : (isAr ? 'لم يتم العثور على ملفات موسيقى في المجلد.' : 'No music files were found in that folder.')}
        </p>
      )}
    </div>
  );
}
