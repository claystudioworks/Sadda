import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { accountQueryKey } from '../../../services/queryClient';
import { Button, Switch } from '@pikoloo/darwin-ui';
import { usePlayerStatic } from '../../../context/PlayerContext';
import { useUser } from '../../../context/UserContext';
import { clearStoredLfmSession } from '../../../services/lastfmService';
import { createLogger } from '../../../utils/logger';
import { TauriBackendService } from '../../../utils/tauriBackend';
import { SettingsTextField } from './SettingsControls';

const log = createLogger('SourceAccountSettings');

type AccountSourceId = 'lastfm' | 'spotify' | 'soundcloud';

export function SourceAccountSettings({ id, isAr, onConnect }: {
  id: AccountSourceId;
  isAr: boolean;
  onConnect: () => void;
}) {
  const { user, updateProfile, setAuthStep } = useUser();
  const client = useQueryClient();
  const { syncSoundCloudLikes, isSyncingSoundCloud, syncSpotifyLibrary, isSyncingSpotify } = usePlayerStatic();
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState(false);
  const account = {
    lastfm: { connected: user.lastfmConnected, username: user.lastfmUsername, sync: null, syncing: false },
    spotify: { connected: user.spotifyConnected, username: user.spotifyUsername, sync: syncSpotifyLibrary, syncing: isSyncingSpotify },
    soundcloud: { connected: user.soundcloudConnected, username: user.soundcloudUsername, sync: syncSoundCloudLikes, syncing: isSyncingSoundCloud },
  }[id];
  const sync = account.sync;

  const disconnect = async () => {
    setDisconnecting(true);
    setError(false);
    try {
      switch (id) {
        case 'lastfm':
          clearStoredLfmSession();
          updateProfile({ lastfmConnected: false, lastfmUsername: null, lastfmSessionKey: null });
          break;
        case 'spotify':
          await TauriBackendService.spotifySonoraLogout();
          client.removeQueries({ queryKey: accountQueryKey(user.id, 'spotify') });
          updateProfile({ spotifyConnected: false, spotifyUsername: null });
          break;
        case 'soundcloud':
          updateProfile({ soundcloudConnected: false, soundcloudUsername: null });
          break;
      }
    } catch (err) {
      log.warn('Disconnect failed', id, err);
      setError(true);
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-muted">
          {account.connected
            ? (account.username
              ? (isAr ? `متصل باسم ${account.username}` : `Connected as ${account.username}`)
              : (isAr ? 'متصل' : 'Connected'))
            : (isAr ? 'غير متصل' : 'Not connected')}
        </p>
        <div className="flex flex-wrap gap-2">
          {account.connected ? (
            <>
              {sync && (
                <Button variant="secondary" size="sm" disabled={account.syncing || disconnecting} onClick={() => void sync()}>
                  {account.syncing ? (isAr ? 'جارٍ المزامنة…' : 'Syncing…') : (isAr ? 'مزامنة المكتبة' : 'Sync library')}
                </Button>
              )}
              <Button variant="ghost" size="sm" disabled={disconnecting || account.syncing} onClick={() => void disconnect()}>
                {isAr ? 'قطع الاتصال' : 'Disconnect'}
              </Button>
            </>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => {
              onConnect();
              setAuthStep(`register-${id}`);
            }}>
              {isAr ? 'ربط الحساب' : 'Connect account'}
            </Button>
          )}
        </div>
      </div>
      {error && <p role="status" className="text-xs text-red-500">{isAr ? 'تعذر قطع الاتصال' : 'Could not disconnect account'}</p>}
    </div>
  );
}

export function SubsonicSettings({ language, onChange }: { language: string; onChange: () => void }) {
  const labelId = useId();
  const { user } = useUser();
  const client = useQueryClient();
  const queryKey = accountQueryKey(user.id, 'settings', 'subsonic');
  const { data: settings, isSuccess: loaded } = useQuery({
    queryKey,
    queryFn: () => TauriBackendService.getAppSettings(['subsonic_server', 'subsonic_user', 'subsonic_enabled']),
    staleTime: 0,
    gcTime: 0,
  });
  const [serverDraft, setSubServer] = useState<string>();
  const [userDraft, setSubUser] = useState<string>();
  const [subPass, setSubPass] = useState('');
  const [subMsg, setSubMsg] = useState('');
  const [subBusy, setSubBusy] = useState(false);
  const subServer = serverDraft ?? settings?.subsonic_server ?? '';
  const subUser = userDraft ?? settings?.subsonic_user ?? '';
  const refreshSettings = async () => {
    client.removeQueries({ queryKey: accountQueryKey(user.id, 'search-results') });
    await Promise.all([
      client.invalidateQueries({ queryKey }),
      client.invalidateQueries({ queryKey: accountQueryKey(user.id, 'subsonic') }),
    ]);
    onChange();
  };

  return (
    <div className="pb-3 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs text-ink-muted" id={labelId}>
          {language === 'ar' ? 'تفعيل Subsonic' : 'Enable Subsonic'}
        </span>
        <Switch
          aria-labelledby={labelId}
          disabled={!loaded || subBusy}
          checked={settings?.subsonic_enabled === 'true'}
          onChange={async (c) => {
            setSubBusy(true);
            setSubMsg('');
            try {
              await TauriBackendService.saveAppSetting('subsonic_enabled', c ? 'true' : 'false');
              await refreshSettings();
            } catch (error) {
              log.warn('Saving Subsonic toggle failed', error);
              setSubMsg(language === 'ar' ? 'تعذر الحفظ' : 'Could not save settings');
            } finally {
              setSubBusy(false);
            }
          }}
          glass
        />
      </div>
      <div className="space-y-2">
        <SettingsTextField disabled={!loaded || subBusy} aria-label="Subsonic server" value={subServer} onChange={(e) => setSubServer(e.target.value)} placeholder="https://music.example.com" spellCheck={false} className="w-full" />
        <SettingsTextField disabled={!loaded || subBusy} aria-label="Subsonic username" value={subUser} onChange={(e) => setSubUser(e.target.value)} placeholder={language === 'ar' ? 'المستخدم' : 'Username'} spellCheck={false} className="w-full" />
        <SettingsTextField disabled={!loaded || subBusy} aria-label="Subsonic password" value={subPass} onChange={(e) => setSubPass(e.target.value)} placeholder="••••••" type="password" spellCheck={false} className="w-full" />
        <Button
          variant="secondary" size="sm" disabled={!loaded || subBusy || !subServer.trim() || !subUser.trim() || !subPass}
          onClick={async () => {
            setSubBusy(true);
            setSubMsg('');
            try {
              const { invoke } = await import('@tauri-apps/api/core');
              const ok = await invoke<boolean>('subsonic_test', { server: subServer.trim(), user: subUser.trim(), pass: subPass });
              if (ok) {
                await TauriBackendService.saveAppSetting('subsonic_server', subServer.trim());
                await TauriBackendService.saveAppSetting('subsonic_user', subUser.trim());
                await TauriBackendService.saveAppSetting('subsonic_pass', subPass);
                await TauriBackendService.saveAppSetting('subsonic_enabled', 'true');
                setSubPass('');
                await refreshSettings();
                setSubServer(undefined);
                setSubUser(undefined);
                setSubMsg(language === 'ar' ? 'متصل' : 'Connected');
              } else {
                setSubMsg(language === 'ar' ? 'تعذر الوصول للخادم' : 'Server unreachable or bad credentials');
              }
            } catch (error) {
              log.warn('Subsonic test failed', error);
              setSubMsg(language === 'ar' ? 'فشل الاتصال' : 'Connection failed');
            } finally {
              setSubBusy(false);
            }
          }}
        >{language === 'ar' ? 'اختبار وحفظ' : 'Test & Save'}</Button>
      </div>
      {subMsg && <p role="status" className="text-xs text-ink-muted">{subMsg}</p>}
    </div>
  );
}
