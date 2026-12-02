import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { AppleHelloEnglishEffect } from './apple-hello-effect';

interface AppleAppIntroProps {
  onComplete: () => void;
  language?: 'en' | 'ar';
}

export const AppleAppIntro: React.FC<AppleAppIntroProps> = ({ onComplete, language = 'en' }) => {
  const [isExiting, setIsExiting] = useState(false);
  const [isAnimationComplete, setIsAnimationComplete] = useState(false);

  const handleFinish = useCallback(() => {
    if (isExiting) return;
    setIsExiting(true);
    setTimeout(() => {
      onComplete();
    }, 750);
  }, [isExiting, onComplete]);

  // Keyboard and click to proceed at any time or after drawing completes
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
        handleFinish();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleFinish]);

  return (
    <AnimatePresence>
      {!isExiting && (
        <motion.div
          key="apple-boot-intro"
          initial={{ opacity: 1 }}
          exit={{
            opacity: 0,
            scale: 1.06,
            filter: 'blur(30px)',
            transition: { duration: 0.75, ease: [0.16, 1, 0.3, 1] },
          }}
          onClick={handleFinish}
          className="fixed inset-0 z-system flex flex-col items-center justify-center cursor-pointer select-none bg-[#000000] text-white overflow-hidden"
        >
          {/* Ambient Apple Radial Atmosphere */}
          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.85 }}
            animate={{ opacity: isAnimationComplete ? 0.38 : 0.22, scale: 1 }}
            transition={{ duration: 1.6, ease: [0.16, 1, 0.3, 1] }}
            className="absolute w-[750px] h-[420px] rounded-full pointer-events-none blur-[140px]"
            style={{
              background: 'radial-gradient(ellipse at center, rgba(255,255,255,0.4) 0%, rgba(120,150,255,0.18) 45%, transparent 75%)',
            }}
          />

          {/* Central Handwriting Container */}
          <div className="relative z-10 flex flex-col items-center justify-center px-6">
            <motion.div
              initial={{ opacity: 0, scale: 0.97 }}
              animate={
                isAnimationComplete
                  ? {
                      opacity: [0.96, 1, 0.96],
                      scale: [1, 1.01, 1],
                      transition: {
                        repeat: Infinity,
                        duration: 4.5,
                        ease: 'easeInOut',
                      },
                    }
                  : { opacity: 1, scale: 1, transition: { duration: 0.8, ease: [0.16, 1, 0.3, 1] } }
              }
              className="w-full max-w-sm sm:max-w-md md:max-w-lg flex items-center justify-center text-white drop-shadow-[0_4px_35px_rgba(255,255,255,0.35)]"
            >
              <AppleHelloEnglishEffect
                speed={1.0}
                className="h-20 sm:h-24 md:h-28 w-auto max-w-full text-white"
                onAnimationComplete={() => {
                  setIsAnimationComplete(true);
                }}
              />
            </motion.div>

            {/* Apple Minimalism Prompt (fades in once drawing completes) */}
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{
                opacity: isAnimationComplete ? 0.7 : 0,
                y: isAnimationComplete ? 0 : 12,
              }}
              transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
              className="mt-12 flex flex-col items-center gap-2.5"
            >
              <span className="text-xs sm:text-sm tracking-widest text-neutral-300 font-light uppercase">
                {language === 'ar' ? 'انقر في أي مكان للمتابعة' : 'Click anywhere to continue'}
              </span>
              <motion.div
                animate={{ opacity: [0.3, 0.9, 0.3], y: [0, 3, 0] }}
                transition={{ repeat: Infinity, duration: 2.2, ease: 'easeInOut' }}
                className="w-1.5 h-1.5 rounded-full bg-white/70"
              />
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
