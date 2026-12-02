import React from 'react';
import { OnboardingStep } from '../../types';

interface OnboardingContainerProps {
  step: OnboardingStep;
  children: React.ReactNode;
}

export const OnboardingContainer: React.FC<OnboardingContainerProps> = ({ step, children }) => {
  const steps: OnboardingStep[] = ['welcome', 'avatar', 'bio', 'artists'];
  const currentIndex = steps.indexOf(step);

  return (
    <div className="min-h-screen w-screen flex flex-col items-center justify-center p-6 text-center select-none bg-canvas text-ink">
      {step !== 'done' && (
        <div className="dots flex justify-center items-center gap-2 mb-8">
          {steps.map((s, idx) => (
            <span key={s} className={`step-dot ${idx <= currentIndex ? 'active' : ''}`} />
          ))}
        </div>
      )}
      {children}
    </div>
  );
};
