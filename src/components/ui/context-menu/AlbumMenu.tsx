import * as React from 'react';
import { createLogger } from '../../../utils/logger';
import { ContextMenuItem } from './primitives';

import { SFSymbol } from '../../icons/SFSymbol';

import { usePlayerStatic } from '../../../context/PlayerContext';

import type { ContextMenuState } from './types';
import { getAlbumShareUrl } from '../../../utils/shareLinks';

const log = createLogger('AlbumMenu');

interface AlbumMenuProps {
  menu: ContextMenuState;
  onClose: () => void;
  setCopiedMessage: React.Dispatch<React.SetStateAction<boolean>>;
}

export const AlbumMenu: React.FC<AlbumMenuProps> = ({ menu, onClose, setCopiedMessage }) => {
  const { inspectArtist, openAlbumPage, language } = usePlayerStatic();
  const album = menu.album;
  if (!album) return null;

  return (
    <>
              <div className="space-y-0.5">
                {/* Header Info */}
                <div className="px-2.5 py-1.5 border-b border-line mb-1 truncate">
                  <div className="flex items-center gap-1.5">
                    <p className="font-semibold truncate text-ink flex-1 min-w-0">{album.name}</p>
                    <span className="text-4xs font-semibold px-1.5 py-0.5 rounded-full shrink-0 capitalize bg-surface-hover text-ink-muted">
                      {album.type || (language === 'ar' ? 'ألبوم' : 'Album')}
                    </span>
                  </div>
                  <p className="text-2xs truncate text-ink-muted">{album.artist}</p>
                </div>

                {/* Go to / View Album */}
                <ContextMenuItem
                  icon={<SFSymbol name="opticaldisc" className="w-4 h-4 text-ink" />}
                  onSelect={() => {
                    if (album) {
                      if (album.id) {
                        openAlbumPage({ id: album.id, artist: album.artist, album: album.name, coverUrl: album.coverUrl, type: album.type });
                      } else {
                        openAlbumPage(album.artist, album.name, album.type);
                      }
                    }
                    onClose();
                  }}
                >
                  {language === 'ar' ? 'عرض الألبوم' : 'Go to Album'}
                </ContextMenuItem>

                {/* Go to Artist */}
                <ContextMenuItem
                  icon={<SFSymbol name="person.crop.circle" className="w-4 h-4 text-ink-muted" />}
                  onSelect={() => {
                    if (album) {
                      inspectArtist(album.artist);
                    }
                    onClose();
                  }}
                >
                  {language === 'ar' ? 'عرض الفنان' : 'Go to Artist'}
                </ContextMenuItem>

                {/* Copy Album Link */}
                <ContextMenuItem
                  icon={<SFSymbol name="link" className="w-4 h-4 text-ink-muted" />}
                  onSelect={() => {
                    if (album) {
                      const url = getAlbumShareUrl(album);
                      navigator.clipboard.writeText(url).catch(err => {
                        log.warn('Clipboard write failed', err);
                      });
                      setCopiedMessage(true);
                      setTimeout(() => {
                        setCopiedMessage(false);
                        onClose();
                      }, 800);
                    }
                  }}
                >
                  {language === 'ar' ? 'نسخ رابط الألبوم' : 'Copy Album Link'}
                </ContextMenuItem>

              </div>
    </>
  );
};
