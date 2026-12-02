import React from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { UserAvatar } from '../common/UserAvatar';
import { Button } from '@pikoloo/darwin-ui';

const log = createLogger('OnboardingDone');

export const OnboardingDone: React.FC = () => {
  const { user, completeOnboarding } = useUser();

  const getInitials = () => {
    const name = user.displayName || user.username || 'PC';
    return name.slice(0, 2).toUpperCase();
  };

  const followedCount = user.followedArtists.filter(a => a.followed).length;

  return (
    <div className="w-full max-w-md flex flex-col gap-8 text-center animate-step-blur">
      <div className="space-y-2">
        <h1 className="text-4xl font-special">
          You're all set, <span className="font-special italic">{user.displayName || user.username || 'Friend'}</span>
        </h1>
        <p className="text-sm text-ink-muted">Your profile is ready. Time to press play.</p>
      </div>

      <div className="card-surface ak-frame ak-frame-2xl/6 flex items-center gap-4 text-start border border-tint">
        <div className="avatar placeholder shrink-0">
          <div className="w-14 h-14 rounded-full flex items-center justify-center font-semibold text-sm overflow-hidden border border-black/5 dark:border-white/10 bg-surface-hover text-ink">
            <UserAvatar className="w-full h-full object-cover" />
          </div>
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-medium truncate text-ink">@{user.username || 'user'}</p>
          <p className="text-xs truncate text-ink-faint">
            {user.genres.slice(0, 2).join(' · ') || 'Music listener'} · following {followedCount} artists
          </p>
        </div>
      </div>

      <Button 
        variant="primary"
        size="lg"
        onClick={() => { log.debug('Go to dashboard'); completeOnboarding(); }} 
        className="w-full font-semibold text-base py-3"
      >
        Go to my dashboard
      </Button>
    </div>
  );
};
