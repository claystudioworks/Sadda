import React, { useEffect, useState } from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { TauriBackendService } from '../../utils/tauriBackend';
import { Art } from '../common/Art';
import { SFSymbol } from '../icons/SFSymbol';
import { SearchArtist, SearchAlbum, Track } from '../../types';
import { createLogger } from '../../utils/logger';

const log = createLogger('SubsonicPage');

/** Self-hosted library browser (Subsonic / OpenSubsonic: Navidrome, Gonic,
 * Airsonic…). Artists → albums → tracks; `sub_<id>` tracks resolve through
 * the tiered engine's signed-URL branch. Server configured in
 * Settings → Connected Accounts. */
export const SubsonicPage: React.FC = () => {
  const { language, playTrack } = usePlayerStatic();
  const isRtl = language === 'ar';
  const [artists, setArtists] = useState<SearchArtist[]>([]);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [artist, setArtist] = useState<SearchArtist | null>(null);
  const [albums, setAlbums] = useState<SearchAlbum[]>([]);
  const [album, setAlbum] = useState<SearchAlbum | null>(null);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await TauriBackendService.subsonicArtists();
        if (!cancelled) { setArtists(list); setConnected(list.length > 0 ? true : null); }
      } catch (e) { if (!cancelled) { log.warn('subsonic artists failed', e); setConnected(false); } }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  const openArtist = async (a: SearchArtist) => {
    if (!a.id) return;
    setArtist(a); setAlbum(null); setTracks([]); setBusy(true);
    try {
      setAlbums(await TauriBackendService.subsonicArtistAlbums(a.id));
    } catch (e) { log.warn('subsonic albums failed', e); }
    setBusy(false);
  };

  const openAlbum = async (al: SearchAlbum) => {
    if (!al.id) return;
    setAlbum(al); setBusy(true);
    try {
      setTracks(await TauriBackendService.subsonicAlbumTracks(al.id));
    } catch (e) { log.warn('subsonic tracks failed', e); }
    setBusy(false);
  };

  const playAll = (list: Track[], idx: number) => {
    if (list[idx]) playTrack(list[idx], list, idx);
  };

  const crumb = (label: string, onClick?: () => void, last?: boolean) => (
    <button
      key={label}
      onClick={onClick}
      disabled={last}
      className={`text-sm ${last ? 'font-semibold' : 'text-ink-muted hover:underline cursor-pointer'}`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-6 pb-20 animate-fade-in">
      <div className="border-b border-tint pb-4">
        <h1 className="page-title font-special">Subsonic</h1>
        <div className="flex items-center gap-2 mt-2 text-xs text-ink-muted">
          {crumb(isRtl ? 'الفنانون' : 'Artists', () => { setArtist(null); setAlbum(null); }, !artist)}
          {artist && [<span key="s1"> / </span>, crumb(artist.name, () => setAlbum(null), !album)]}
          {album && [<span key="s2"> / </span>, crumb(album.name, undefined, true)]}
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[...Array(8)].map((_, i) => (
            <div key={i} className="aspect-square rounded-xl skeleton" />
          ))}
        </div>
      ) : connected === false || (artists.length === 0 && !artist) ? (
        <div className="ak-frame ak-frame-2xl/6 ak-frame-border border-tint-strong text-sm text-ink-muted">
          {isRtl
            ? 'أدخل بيانات الخادم من الإعدادات ← الحسابات المتصلة ← Subsonic'
            : 'Enter your server details in Settings → Connected Accounts → Subsonic.'}
        </div>
      ) : !artist ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {artists.map((a) => (
            <button
              key={a.id || a.name}
              onClick={() => openArtist(a)}
              className="text-start rounded-xl overflow-hidden bg-black/[0.04] dark:bg-white/[0.06] border border-tint-strong hover:bg-black/[0.08] dark:hover:bg-white/[0.1] transition-colors cursor-pointer"
            >
              <Art src={a.image} alt={a.name} className="w-full aspect-square object-cover" />
              <p className="p-2 text-xs font-semibold truncate">{a.name}</p>
            </button>
          ))}
        </div>
      ) : !album ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {busy && <p className="text-xs text-ink-muted">{isRtl ? 'تحميل…' : 'Loading…'}</p>}
          {albums.map((al) => (
            <button
              key={al.id}
              onClick={() => openAlbum(al)}
              className="text-start rounded-xl overflow-hidden bg-black/[0.04] dark:bg-white/[0.06] border border-tint-strong hover:bg-black/[0.08] dark:hover:bg-white/[0.1] transition-colors cursor-pointer"
            >
              <Art src={al.cover_url} alt={al.name} className="w-full aspect-square object-cover" />
              <div className="p-2">
                <p className="text-xs font-semibold truncate">{al.name}</p>
                <p className="text-2xs text-ink-faint truncate">{al.release_year || ''}</p>
              </div>
            </button>
          ))}
          {albums.length === 0 && !busy && <p className="text-sm text-ink-faint">{isRtl ? 'لا ألبومات' : 'No albums.'}</p>}
        </div>
      ) : (
        <div className="space-y-1">
          {busy && <p className="text-xs text-ink-muted">{isRtl ? 'تحميل…' : 'Loading…'}</p>}
          {tracks.map((t, i) => (
            <div
              key={t.id || `${t.t}_${i}`}
              onClick={() => playAll(tracks, i)}
              className="flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-tint cursor-pointer transition-colors"
            >
              <span className="text-2xs text-ink-faint w-6 text-end font-numeral">{i + 1}</span>
              <Art src={t.coverUrl} alt={t.t} className="w-10 h-10 rounded object-cover" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold truncate">{t.t}</p>
                <p className="text-2xs text-ink-faint truncate">{t.a}</p>
              </div>
              <span className="text-2xs text-ink-faint font-numeral">{t.d || '--:--'}</span>
            </div>
          ))}
          {tracks.length === 0 && !busy && <p className="text-sm text-ink-faint">{isRtl ? 'لا مقاطع' : 'No tracks.'}</p>}
        </div>
      )}
    </div>
  );
};
