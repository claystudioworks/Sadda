/**
 * UserAvatar.tsx — ONE avatar source of truth (perf F1/D3).
 *
 * Every consumer of the signed-in user's avatar renders through here. The
 * avatar value is memoized per user-avatar string (resolved once, never
 * re-signed per render): remote URLs go through the single image pipeline
 * at thumbnail size; data:/blob: URLs render directly; anything missing
 * renders a locally generated DiceBear Glass avatar — never a network fallback.
 */
import React, { useMemo } from 'react';
import { useUser } from '../../context/UserContext';
import { Art } from './Art';
import { glassAvatar } from '../../utils/guestIdentity';

interface UserAvatarProps {
  className?: string;
  style?: React.CSSProperties;
  onClick?: (e: React.MouseEvent<HTMLDivElement | HTMLImageElement>) => void;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({ className = 'w-full h-full object-cover', style, onClick }) => {
  const { user } = useUser();
  // Resolved once per avatar value — re-renders reuse the memoized element.
  const body = useMemo(() => {
    const name = user.displayName || user.username || 'S';
    if (user.avatar) {
      return (
        <Art
          src={user.avatar}
          alt={name}
          className={className}
          style={style}
          size={128}
          onClick={onClick}
        />
      );
    }
    // No photo: a DiceBear Glass avatar seeded by the account, so it is
    // stable for this user and different from everyone else's.
    return (
      <img
        src={glassAvatar(`${user.id || ''}:${user.username || name}`)}
        alt={name}
        draggable={false}
        className={className}
        style={{ aspectRatio: '1 / 1', ...style }}
        onClick={onClick}
      />
    );
  }, [user.avatar, user.id, user.displayName, user.username, className, style, onClick]);
  return <>{body}</>;
};
