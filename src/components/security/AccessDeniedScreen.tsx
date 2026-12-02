import React from 'react';
import { useSecurity } from '../../context/SecurityContext';
import { usePlayerStatic } from '../../context/PlayerContext';
import { useUser } from '../../context/UserContext';
import { SFSymbol, type SFSymbolName } from '../icons/SFSymbol';
import { getDeviceId } from '../../services/securityService';
import { openExternalUrl } from '../../utils/tauriBackend';
import { SADDA_WEB_URL } from '../../services/saddaCloud';
import { Button } from '@pikoloo/darwin-ui';

export const AccessDeniedScreen: React.FC = () => {
  const { accessResult, isChecking, checkAccess } = useSecurity();
  const { language } = usePlayerStatic();
  const { signOut, user } = useUser();

  if (!accessResult || accessResult.allowed) {
    return null;
  }

  const isAr = language === 'ar';
  const deviceId = getDeviceId();

  const title = isAr
    ? accessResult.titleAr || accessResult.title || 'تم تعليق الوصول'
    : accessResult.title || 'Access Suspended';

  const message = isAr
    ? accessResult.messageAr || accessResult.message || 'تم تعليق إمكانية الوصول إلى التطبيق من قبل الإدارة.'
    : accessResult.message || 'Your access to Sadda has been suspended by administration.';

  const isOutdated = accessResult.blockType === 'outdated_version';
  const isKillswitch = accessResult.blockType === 'killswitch';

  const iconName: SFSymbolName = isOutdated
    ? 'arrow.clockwise'
    : isKillswitch
      ? 'exclamationmark.triangle.fill'
      : 'lock.fill';

  const downloadUrl = accessResult.downloadUrl || (SADDA_WEB_URL ? `${SADDA_WEB_URL}/download` : '');
  const handleDownload = () => {
    if (downloadUrl) void openExternalUrl(downloadUrl);
  };

  return (
    <div
      className="fixed inset-0 z-system flex items-center justify-center p-4 select-none"
      style={{
        background: 'rgba(10, 10, 12, 0.94)',
        backdropFilter: 'blur(30px) saturate(180%)',
        WebkitBackdropFilter: 'blur(30px) saturate(180%)',
      }}
      dir={isAr ? 'rtl' : 'ltr'}
    >
      <div
        className="w-full max-w-md ak-frame ak-frame-2xl/8 ak-frame-border border-white/10 shadow-overlay text-center flex flex-col gap-6 animate-center-expand"
        style={{
          background: 'linear-gradient(180deg, rgba(30,30,35,0.85) 0%, rgba(18,18,22,0.92) 100%)',
        }}
      >
        {/* Icon Badge */}
        <div className="mx-auto w-16 h-16 rounded-2xl flex items-center justify-center shadow-lg border border-white/10"
          style={{
            background: isOutdated
              ? 'rgba(10, 132, 255, 0.15)'
              : isKillswitch
                ? 'rgba(255, 159, 10, 0.15)'
                : 'rgba(255, 69, 58, 0.15)',
            color: isOutdated
              ? '#0A84FF'
              : isKillswitch
                ? '#FF9F0A'
                : '#FF453A',
          }}
        >
          <SFSymbol name={iconName} className="w-8 h-8" />
        </div>

        {/* Title & Message */}
        <div className="space-y-2">
          <h1 className="text-xl font-semibold text-white tracking-tight">
            {title}
          </h1>
          <p className="text-sm text-neutral-300 leading-relaxed max-w-sm mx-auto">
            {message}
          </p>
        </div>

        {/* System Identifier & Reference */}
        <div className="ak-frame ak-frame-xl/3 bg-white/[0.04] ak-frame-border border-white/5 text-xs text-neutral-400 space-y-1 font-mono">
          <div className="flex justify-between items-center">
            <span className="text-2xs text-neutral-500">{isAr ? 'معرّف الجهاز' : 'Device Ref'}:</span>
            <span className="text-2xs text-neutral-300 truncate max-w-[180px]">{deviceId}</span>
          </div>
          {user?.email && (
            <div className="flex justify-between items-center">
              <span className="text-2xs text-neutral-500">{isAr ? 'الحساب' : 'Account'}:</span>
              <span className="text-2xs text-neutral-300 truncate max-w-[180px]">{user.email}</span>
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="space-y-2 pt-2">
          {isOutdated && downloadUrl ? (
            <Button
              type="button"
              variant="primary"
              size="default"
              onClick={handleDownload}
              className="w-full h-10 font-semibold"
            >
              {isAr ? 'تنزيل التحديث الآن' : 'Download Update Now'}
            </Button>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="default"
              loading={isChecking}
              onClick={() => checkAccess()}
              className="w-full h-10 font-semibold"
            >
              {isAr ? 'إعادة المحاولة' : 'Check Again'}
            </Button>
          )}

          {user?.id && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                signOut();
                checkAccess();
              }}
              className="w-full text-xs text-neutral-400 hover:text-white"
            >
              {isAr ? 'تسجيل الخروج من هذا الحساب' : 'Sign out of this account'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
};
