import React from 'react';
import { usePlayerStatic } from '../../context/PlayerContext';
import { RecoveryButton } from '../common/RecoveryButton';

/**
 * Catch-all for unknown routes: if a view name ever slips past validation
 * (bad restore, bad notification payload), the user gets an explicit page
 * with a way out instead of an empty animated container.
 */
export const NotFoundView: React.FC<{ viewName: string }> = ({ viewName }) => {
  const { setCurrentView, goBack, canGoBack, language } = usePlayerStatic();
  const isRtl = language === 'ar';
  return (
    <div className="w-full flex-1 flex flex-col items-center justify-center gap-4 p-12 text-center">
      <div
        className="w-16 h-16 rounded-full mx-auto flex items-center justify-center text-2xl font-semibold bg-surface-hover text-ink-muted"
        aria-hidden="true"
      >
        ?
      </div>
      <h1 className="text-xl font-semibold text-ink">
        {isRtl ? 'هذه الصفحة غير موجودة' : 'This page doesn’t exist'}
      </h1>
      <p className="text-sm max-w-md text-ink-muted">
        {isRtl ? `المسار "${viewName}" غير معروف.` : `Unknown route "${viewName}".`}
      </p>
      <div className="flex items-center gap-3">
        {canGoBack && (
          <RecoveryButton
            type="button"
            onClick={goBack}
            variant="secondary"
          >
            {isRtl ? 'رجوع' : 'Go back'}
          </RecoveryButton>
        )}
        <RecoveryButton
          type="button"
          onClick={() => setCurrentView('home')}
        >
          {isRtl ? 'الرئيسية' : 'Go Home'}
        </RecoveryButton>
      </div>
    </div>
  );
};

/**
 * Explicit playlist-missing state: replaces the old `|| playlists[0]`
 * fallback that rendered the WRONG playlist (or nothing) when the id was
 * null, deleted, or the library hadn't loaded yet.
 */
export const PlaylistMissingView: React.FC = () => {
  const { setCurrentView, goBack, canGoBack, language } = usePlayerStatic();
  const isRtl = language === 'ar';
  return (
    <div className="w-full flex-1 flex flex-col items-center justify-center gap-4 p-12 text-center">
      <div
        className="w-16 h-16 rounded-full mx-auto flex items-center justify-center text-2xl bg-surface-hover"
        aria-hidden="true"
      >
        🎵
      </div>
      <h2 className="text-xl font-semibold text-ink">
        {isRtl ? 'القائمة غير موجودة' : 'Playlist not found'}
      </h2>
      <p className="text-sm max-w-md text-ink-muted">
        {isRtl
          ? 'ربما حُذفت القائمة أو لم تكتمل مزامنة المكتبة بعد.'
          : 'It may have been deleted, or your library is still loading.'}
      </p>
      <div className="flex items-center gap-3">
        {canGoBack && (
          <RecoveryButton
            type="button"
            onClick={goBack}
            variant="secondary"
          >
            {isRtl ? 'رجوع' : 'Go back'}
          </RecoveryButton>
        )}
        <RecoveryButton
          type="button"
          onClick={() => setCurrentView('library')}
        >
          {isRtl ? 'المكتبة' : 'Open Library'}
        </RecoveryButton>
      </div>
    </div>
  );
};
