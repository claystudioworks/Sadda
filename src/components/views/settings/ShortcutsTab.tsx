import React from 'react';

import { usePlayerStatic } from '../../../context/PlayerContext';

import { createLogger } from '../../../utils/logger';


const log = createLogger('SettingsShortcutsTab');

export const ShortcutsTab: React.FC = () => {
  const { language } = usePlayerStatic();

  return (
    <>
          <div className="px-6 pb-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {[
                { keys: ['Space', 'K'], desc: language === 'ar' ? 'تشغيل / إيقاف مؤقت' : 'Play / Pause Track' },
                { keys: ['Ctrl', '→'], desc: language === 'ar' ? 'المقطع التالي' : 'Next Track' },
                { keys: ['Ctrl', '←'], desc: language === 'ar' ? 'المقطع السابق' : 'Previous Track' },
                { keys: ['→', 'L'], desc: language === 'ar' ? 'تقديم 5 ثواني' : 'Seek Forward 5s' },
                { keys: ['←', 'J'], desc: language === 'ar' ? 'تأخير 5 ثواني' : 'Seek Backward 5s' },
                { keys: ['M'], desc: language === 'ar' ? 'كتم / إلغاء كتم الصوت' : 'Mute / Unmute Volume' },
                { keys: ['Ctrl', 'F'], desc: language === 'ar' ? 'التركيز على شريط البحث' : 'Focus Search Bar' },
                { keys: ['Ctrl', 'L'], desc: language === 'ar' ? 'إضافة للمفضلة' : 'Like / Save Track' },
                { keys: ['Esc'], desc: language === 'ar' ? 'إغلاق النوافذ والقوائم' : 'Close Modals & Context Menus' },
              ].map((shortcut, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between ak-frame ak-frame-xl/3 p-3 ak-frame-border border-tint bg-surface-hover"
                >
                  <span className="font-medium">{shortcut.desc}</span>
                  <div className="flex gap-1">
                    {shortcut.keys.map((k, kIdx) => (
                      <kbd
                        key={kIdx}
                        className="inline-flex min-w-6 h-6 items-center justify-center px-1.5 text-[10px] leading-none font-mono font-semibold rounded-control border border-tint-strong bg-tint text-ink"
                      >
                        {k}
                      </kbd>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
    </>
  );
};
