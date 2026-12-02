import * as React from 'react';
import { createLogger } from '../../../utils/logger';
import { ContextMenuItem } from './primitives';

import { cn } from '../../../lib/utils';

import { SFSymbol } from '../../icons/SFSymbol';

import { usePlayerStatic } from '../../../context/PlayerContext';
import { fetchFullArtistPageData } from '../../../services/catalogService';

import { useOptionalUser } from '../../../context/UserContext';
import type { ContextMenuState } from './types';
import { isRealArtistId } from '../../../utils/identity';
import type { ArtistTarget } from '../../../types';

const log = createLogger('ArtistMenu');

interface ArtistMenuProps {
  menu: ContextMenuState;
  onClose: () => void;
  setCopiedMessage: React.Dispatch<React.SetStateAction<boolean>>;
}

export const ArtistMenu: React.FC<ArtistMenuProps> = ({ menu, onClose, setCopiedMessage }) => {
  const { openArtistPage, playTrack, addTracksToQueue, language } = usePlayerStatic();
  const userContext = useOptionalUser();
  const user = userContext?.user;
  const toggleArtistFollow = userContext?.toggleArtistFollow;
  const artist = menu.artist;
  if (!artist) return null;
  // Real platform id when the menu was opened from an id-carrying source;
  // name-only menus fall back to name resolution as before.
  const realId = isRealArtistId(artist.id) ? artist.id : undefined;
  const target: ArtistTarget = {
    id: realId,
    name: artist.name,
    avatar: artist.imageUrl,
    source: artist.isSoundCloud ? 'soundcloud' : undefined,
  };

  return (
    <>
      {(() => {
                const isFollowed = user?.followedArtists?.some(
                  (a) =>
                    a.followed !== false &&
                    ((realId && (a.id === realId || a.channelId === realId)) ||
                      a.name.toLowerCase() === artist!.name.toLowerCase())
                );

                return (
                  <div className="space-y-0.5">
                    {/* Header Info */}
                    <div className="px-2.5 py-1.5 border-b border-line mb-1 truncate">
                      <div className="flex items-center gap-1.5">
                        <p className="font-semibold truncate text-ink flex-1 min-w-0">{artist.name}</p>
                        <span className="text-4xs font-semibold px-1.5 py-0.5 rounded-full shrink-0 capitalize bg-surface-hover text-ink-muted">
                          {language === 'ar' ? 'فنان' : 'Artist'}
                        </span>
                      </div>
                    </div>

                    {/* Play artist (Sonora artist_menu parity: play_origin) */}
                    <ContextMenuItem
                      icon={<SFSymbol name="play.fill" className="w-4 h-4 text-ink" />}
                      onSelect={() => {
                        const name = artist!.name;
                        onClose();
                        fetchFullArtistPageData({ ...target, name }).then((data) => {
                          const list = data?.popularTracks;
                          if (list && list.length > 0) playTrack(list[0], list);
                        }).catch((err) => {
                          log.warn('Play artist failed', err);
                        });
                      }}
                    >
                      {language === 'ar' ? 'تشغيل الفنان' : 'Play Artist'}
                    </ContextMenuItem>

                    {/* Add to queue (Sonora: enqueue_artist) */}
                    <ContextMenuItem
                      icon={<SFSymbol name="text.badge.plus" className="w-4 h-4 text-ink-muted" />}
                      onSelect={() => {
                        const name = artist!.name;
                        onClose();
                        fetchFullArtistPageData({ ...target, name }).then((data) => {
                          const list = data?.popularTracks;
                          if (list && list.length > 0) addTracksToQueue(list);
                        }).catch((err) => {
                          log.warn('Enqueue artist failed', err);
                        });
                      }}
                    >
                      {language === 'ar' ? 'إضافة إلى قائمة الانتظار' : 'Add to Queue'}
                    </ContextMenuItem>

                    {/* Go to Artist */}
                    <ContextMenuItem
                      icon={<SFSymbol name="person.crop.circle" className="w-4 h-4 text-ink" />}
                      onSelect={() => {
                        if (artist) {
                          openArtistPage(target);
                        }
                        onClose();
                      }}
                    >
                      {language === 'ar' ? 'عرض الفنان' : 'Go to Artist'}
                    </ContextMenuItem>

                    {/* Follow / Unfollow */}
                    <ContextMenuItem
                      icon={
                        <SFSymbol
                          name={isFollowed ? 'checkmark.circle.fill' : 'plus.circle'}
                          className={cn('w-4 h-4', isFollowed ? 'text-link' : 'text-ink-muted')}
                        />
                      }
                      onSelect={() => {
                        if (artist && toggleArtistFollow) {
                          toggleArtistFollow(
                            realId || artist.name,
                            artist.name,
                            undefined,
                            artist.imageUrl,
                            realId
                          );
                        }
                        onClose();
                      }}
                    >
                      {isFollowed
                        ? (language === 'ar' ? 'إلغاء متابعة الفنان' : 'Unfollow Artist')
                        : (language === 'ar' ? 'متابعة الفنان' : 'Follow Artist')}
                    </ContextMenuItem>

                  </div>
                );
              })()}
    </>
  );
};
