import React from 'react';
import { useUser } from '../../context/UserContext';
import { createLogger } from '../../utils/logger';
import { SFSymbol } from '../icons/SFSymbol';
import { Button } from '@pikoloo/darwin-ui';

const log = createLogger('OnboardingWelcome');

export const OnboardingWelcome: React.FC = () => {
  const { setOnboardingStep, skipOnboarding } = useUser();

  return (
    <div className="w-full max-w-lg space-y-10">
      <div className="space-y-4">
        <h1 className="text-4xl font-special">
          Welcome to <span className="font-special italic">Sadda</span>
        </h1>
        <p className="text-base max-w-sm mx-auto text-ink-muted">
          A listening client built around your history — every play logged, every artist remembered. Let's set up your profile.
        </p>
      </div>

      <div className="grid grid-cols-3 gap-4 text-start">
        <div className="card-surface ak-frame ak-frame-xl/4 space-y-3">
          <div className="w-8 h-8 rounded-control flex items-center justify-center border border-line bg-surface-hover text-ink">
            <SFSymbol name="camera" className="w-4 h-4" strokeWidth={2} />
          </div>
          <div>
            <p className="text-sm font-medium text-ink">Add a photo</p>
            <p className="text-xs text-ink-faint">Show us your face</p>
          </div>
        </div>
        <div className="card-surface ak-frame ak-frame-xl/4 space-y-3">
          <div className="w-8 h-8 rounded-control flex items-center justify-center border border-line bg-surface-hover text-ink">
            <SFSymbol name="pencil" className="w-4 h-4" strokeWidth={2} />
          </div>
          <div>
            <p className="text-sm font-medium text-ink">Write a bio</p>
            <p className="text-xs text-ink-faint">A line about your taste</p>
          </div>
        </div>
        <div className="card-surface ak-frame ak-frame-xl/4 space-y-3">
          <div className="w-8 h-8 rounded-control flex items-center justify-center border border-line bg-surface-hover text-ink">
            <SFSymbol name="music.note.list" className="w-4 h-4" strokeWidth={2} />
          </div>
          <div>
            <p className="text-sm font-medium text-ink">Follow artists</p>
            <p className="text-xs text-ink-faint">Tune your feed</p>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        <Button
          variant="primary"
          size="lg"
          onClick={() => { log.debug('Get started'); setOnboardingStep('avatar'); }}
          className="w-full font-semibold"
        >
          Get started
        </Button>
        <Button
          variant="ghost"
          size="lg"
          onClick={() => { log.debug('Skip onboarding'); skipOnboarding(); }}
          className="w-full font-normal"
          title="You can re-run setup anytime in Settings"
        >
          Skip for now
        </Button>
        <p className="text-xs text-center text-ink-faint">
          You can re-run setup anytime in Settings.
        </p>
      </div>
    </div>
  );
};
