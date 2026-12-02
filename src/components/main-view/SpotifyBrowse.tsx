import { useEffect, useRef, useState } from 'react';
import { Button } from '@pikoloo/darwin-ui';
import { usePlayerStatic } from '../../context/PlayerContext';
import type { DailyMixData, SpotifyContributor } from '../../types';
import {
  spotifySonoraUserProfile,
  type SpotifyPublicPlaylist,
  type SpotifyUserProfile,
} from '../../utils/backend/spotify';
import { hasBackendCode } from '../../utils/backend/errors';
import { loadSpotifyPlaylist } from '../../utils/spotifyBrowse';
import { openExternalUrl } from '../../utils/tauriBackend';
import { Art } from '../common/Art';
import { SFSymbol } from '../icons/SFSymbol';

export function SpotifyProfilePanel({ userId, contributor, onOpenPlaylist }: {
  userId: string;
  contributor?: SpotifyContributor;
  onOpenPlaylist?: () => void;
}) {
  const { language, openMix } = usePlayerStatic();
  const isAr = language === 'ar';
  const [profile, setProfile] = useState<SpotifyUserProfile | null>(null);
  const [profileError, setProfileError] = useState<'auth' | 'unavailable' | null>(null);
  const [retry, setRetry] = useState(0);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [playlistFailed, setPlaylistFailed] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    let current = true;
    mounted.current = true;
    const timer = window.setTimeout(() => {
      void spotifySonoraUserProfile(userId).then((result) => {
        if (!result) throw new Error('Empty Spotify profile');
        if (current) setProfile(result);
      }).catch((error) => {
        if (current) setProfileError(hasBackendCode(error, 'auth') ? 'auth' : 'unavailable');
      });
    }, contributor ? 0 : 200);
    return () => { current = false; mounted.current = false; window.clearTimeout(timer); };
  }, [userId, contributor, retry]);

  const openPlaylist = async (playlist: SpotifyPublicPlaylist) => {
    setOpeningId(playlist.id);
    setPlaylistFailed(false);
    try {
      const mix = await loadSpotifyPlaylist(playlist, profile?.name);
      if (!mounted.current) return;
      onOpenPlaylist?.();
      openMix(mix);
    } catch {
      if (mounted.current) setPlaylistFailed(true);
    } finally {
      if (mounted.current) setOpeningId(null);
    }
  };
  const account = profile ?? contributor;
  const counts = [
    profile?.followers == null ? null : `${profile.followers.toLocaleString(language)} ${isAr ? 'متابع' : 'followers'}`,
    profile?.following == null ? null : `${profile.following.toLocaleString(language)} ${isAr ? 'يتابع' : 'following'}`,
  ].filter(Boolean);

  return (
    <section className="flex flex-col gap-4" aria-busy={!profile && !profileError}>
      <div className="flex items-center gap-3">
        <div className="size-14 shrink-0 rounded-full overflow-hidden bg-surface-hover flex items-center justify-center">
          {account?.avatarUrl
            ? <Art src={account.avatarUrl} alt="" className="size-full object-cover" />
            : <SFSymbol name="person.fill" className="size-5 text-ink-muted" />}
        </div>
        <div className="min-w-0">
          <h2 className="truncate font-semibold text-lg">{account?.name ?? userId}</h2>
          <p className="text-xs text-ink-muted">{counts.join(' · ') || 'Spotify'}</p>
          <button type="button" className="text-xs text-link hover:underline"
            onClick={() => { void openExternalUrl(`https://open.spotify.com/user/${encodeURIComponent(userId)}`); }}>
            {isAr ? 'فتح في Spotify' : 'Open in Spotify'}
          </button>
        </div>
      </div>
      {!profile && <p role="status" className="text-sm text-ink-muted">
        {profileError === 'auth'
          ? (isAr ? 'اربط حساب Spotify Premium في المصادر لعرض الملفات.' : 'Connect Spotify Premium in Sources to browse profiles.')
          : profileError
            ? (isAr ? 'تعذر تحميل الملف.' : 'Could not load the Spotify profile.')
            : (isAr ? 'جارٍ تحميل الملف…' : 'Loading profile…')}
      </p>}
      {profileError && (
        <div><Button variant="secondary" size="sm" onClick={() => { setProfileError(null); setRetry(n => n + 1); }}>
          {isAr ? 'إعادة المحاولة' : 'Retry'}
        </Button></div>
      )}
      {profile && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{isAr ? 'قوائم التشغيل العامة' : 'Public playlists'}</h3>
          {profile.playlists.length === 0 ? (
            <p className="text-sm text-ink-muted">{isAr ? 'لا توجد قوائم عامة.' : 'No public playlists.'}</p>
          ) : profile.playlists.map((playlist) => (
            <button key={playlist.id} type="button" disabled={openingId !== null}
              className="flex items-center gap-3 rounded-control px-2 py-1.5 text-start hover:bg-surface-hover disabled:opacity-60"
              onClick={() => { void openPlaylist(playlist); }}>
              <span className="size-9 overflow-hidden rounded-control bg-surface-hover flex items-center justify-center shrink-0">
                {playlist.coverUrl
                  ? <Art src={playlist.coverUrl} alt="" className="size-full object-cover" />
                  : <SFSymbol name="music.note.list" className="size-4 text-ink-muted" />}
              </span>
              <span className="truncate text-sm">{playlist.title}</span>
              {openingId === playlist.id && <span role="status" className="ms-auto text-xs text-ink-muted">
                {isAr ? 'جارٍ الفتح…' : 'Opening…'}
              </span>}
            </button>
          ))}
          {playlistFailed && <p role="alert" className="text-xs text-ink-muted">
            {isAr ? 'تعذر فتح قائمة التشغيل.' : 'Could not open the playlist.'}
          </p>}
        </div>
      )}
    </section>
  );
}

export function SpotifyPlaylistLink({ playlistId }: { playlistId: string }) {
  const { language, openMix } = usePlayerStatic();
  const isAr = language === 'ar';
  const [playlist, setPlaylist] = useState<DailyMixData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void loadSpotifyPlaylist({ id: playlistId }).then((mix) => {
      if (current) setPlaylist(mix);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [playlistId]);

  if (!playlist) {
    return <p role="status" className="text-sm text-ink-muted">
      {failed
        ? (isAr ? 'تعذر فتح قائمة Spotify.' : 'Could not open the Spotify playlist.')
        : (isAr ? 'جارٍ تحميل قائمة Spotify…' : 'Loading Spotify playlist…')}
    </p>;
  }
  return (
    <section className="flex items-center gap-4 card-surface rounded-2xl p-6">
      {playlist.coverUrl && <Art src={playlist.coverUrl} alt="" className="size-16 shrink-0 rounded-control object-cover" />}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-lg font-semibold">{playlist.title}</h2>
        <p className="text-sm text-ink-muted">Spotify</p>
      </div>
      <Button variant="primary" size="sm" onClick={() => openMix(playlist)}>
        {isAr ? 'فتح القائمة' : 'Open playlist'}
      </Button>
    </section>
  );
}
