import React, { useState, useEffect } from 'react';
import { TauriBackendService, UpdateInfo, openExternalUrl } from '../utils/tauriBackend';
import { usePlayerStatic } from '../context/PlayerContext';
import { Progress, Button } from '@pikoloo/darwin-ui';
import { FrameModal as Modal } from './ui/FrameModal';
import { SFSymbol } from './icons/SFSymbol';
import { createLogger } from '../utils/logger';

const log = createLogger('UpdaterModal');

interface UpdaterModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** @deprecated Single-tab updater — retained for call-site compat, ignored. */
  initialTab?: string;
}

export const UpdaterModal: React.FC<UpdaterModalProps> = ({
  isOpen,
  onClose,
}) => {
  const { language } = usePlayerStatic();

  // Auto updater state
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [updateProgress, setUpdateProgress] = useState(0);
  const [statusMessage, setStatusMessage] = useState('');

  useEffect(() => {
    if (isOpen) {
      handleCheckForUpdates();
    }
  }, [isOpen]);

  const handleCheckForUpdates = async () => {
    setIsChecking(true);
    setStatusMessage('');
    try {
      log.info('Checking for software updates...');
      const info = await TauriBackendService.checkAppUpdate();
      setUpdateInfo(info);
      log.info('Update check finished', info);
    } catch (err) {
      log.warn('Failed update check', err);
    } finally {
      setIsChecking(false);
    }
  };

  const handleApplyUpdate = async () => {
    if (isUpdating) return;
    setIsUpdating(true);
    setUpdateProgress(15);
    setStatusMessage(language === 'ar' ? 'جاري تحميل التحديث...' : 'Downloading software package...');

    let interval: ReturnType<typeof setInterval> | undefined;
    try {
      // Pure updater (no clearInterval inside — updaters must be side-effect
      // free); the 95 cap stops growth and `finally` below always clears.
      interval = setInterval(() => {
        setUpdateProgress((prev) => (prev >= 90 ? 95 : prev + 15));
      }, 300);

      const res = await TauriBackendService.downloadAndApplyUpdate();
      setUpdateProgress(100);
      setStatusMessage(res);
    } catch (err) {
      log.warn('Native update check failed, opening browser download link:', err);
      const downloadUrl = updateInfo?.download_url;
      if (!downloadUrl) {
        setStatusMessage('Updates are not configured for this build.');
        return;
      }
      await openExternalUrl(downloadUrl);
      setUpdateProgress(100);
      setStatusMessage(
        language === 'ar'
          ? 'تم فتح صفحة التحديث في المتصفح.'
          : 'Opened release download page in browser.'
      );
    } finally {
      if (interval) clearInterval(interval);
      setIsUpdating(false);
    }
  };

  const handleQuitApp = async () => {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      try {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        await getCurrentWindow().close();
      } catch (err) {
        log.warn('Tauri close window error:', err);
      }
    } else {
      window.close();
    }
  };

  const currentVer = updateInfo?.current_version || '1.0.0';
  const latestVer = updateInfo?.latest_version || '1.0.1';
  const releaseNotes = updateInfo?.release_notes?.trim() || '';

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={language === 'ar' ? 'تحديث التطبيق' : 'Software Update'}
      size="sm"
      glass
    >
      <div className="flex flex-col gap-4 pt-1 text-center">
        <div className="w-12 h-12 rounded-full flex items-center justify-center mx-auto bg-emerald-500/10 text-emerald-500">
          <SFSymbol name="arrow.down.circle" className="w-6 h-6" />
        </div>

        <div className="space-y-1">
          <h3 className="text-lg font-semibold text-ink">
            {language === 'ar' ? 'إصدار جديد متوفر' : 'New Update Available'}
          </h3>
          <p className="text-xs text-ink-muted leading-relaxed">
            {language === 'ar'
              ? `يتوفر إصدار جديد من Sadda (v${latestVer}). الإصدار الحالي (v${currentVer}).`
              : `A new version of Sadda (v${latestVer}) is available. You are on v${currentVer}.`}
          </p>
        </div>

        {/* Release Notes Card — only real notes from the update feed */}
        {releaseNotes && <div className="w-full text-start ak-frame ak-frame-xl/3.5 bg-tint ak-frame-border border-black/5 dark:border-white/10 space-y-1 max-h-32 overflow-y-auto">
          <p className="text-xs font-semibold text-ink">
            {language === 'ar' ? `ملاحظات الإصدار v${latestVer}` : `Release Notes v${latestVer}`}
          </p>
          <p className="text-xs text-ink-muted leading-relaxed whitespace-pre-wrap">
            {releaseNotes}
          </p>
        </div>}

        {/* Download Progress Bar */}
        {isUpdating && (
          <div className="w-full space-y-2 text-start">
            <div className="flex justify-between text-xs text-ink-muted font-medium">
              <span>{statusMessage}</span>
              <span>{updateProgress}%</span>
            </div>
            <Progress value={updateProgress} variant="success" size="sm" glass />
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex items-center gap-2 w-full pt-2">
          <Button
            type="button"
            variant="primary"
            size="lg"
            onClick={handleApplyUpdate}
            disabled={isUpdating || isChecking}
            loading={isUpdating || isChecking}
            loadingText={
              isUpdating
                ? (language === 'ar' ? 'جاري التحميل...' : 'Downloading...')
                : (language === 'ar' ? 'جاري الفحص...' : 'Checking...')
            }
            className="flex-1 font-semibold"
          >
            {language === 'ar' ? 'تحديث الآن' : 'Install Update'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="lg"
            onClick={handleQuitApp}
            disabled={isUpdating}
            className="font-semibold text-xs"
          >
            {language === 'ar' ? 'إغلاق التطبيق' : 'Quit App'}
          </Button>
        </div>
      </div>
    </Modal>
  );
};
