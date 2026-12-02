import React from 'react';
import {
  Button, Dialog, DialogBody, DialogContent, DialogDescription,
  DialogFooter, DialogHeader, DialogTitle,
} from '@pikoloo/darwin-ui';
import { SFSymbol } from '../../icons/SFSymbol';
import { type IconStyle, setAppearancePrefs, useAppearancePrefs } from '../../../utils/appearancePrefs';

const ACCENTS = [
  { name: 'Blue', value: '#0066CC' },
  { name: 'Sadda red', value: '#FF0436' },
  { name: 'Violet', value: '#7541C8' },
  { name: 'Teal', value: '#007D80' },
];

export function AppearanceDialog({ open, onClose, language }: {
  open: boolean; onClose: () => void; language: string;
}) {
  const prefs = useAppearancePrefs();
  const isAr = language === 'ar';
  const chooseStyle = (iconStyle: IconStyle) => setAppearancePrefs({ ...prefs, iconStyle });
  const chooseAccent = (accent: string) => setAppearancePrefs({ ...prefs, accent });

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
      <DialogContent size="md" glass>
        <DialogHeader>
          <DialogTitle>{isAr ? 'تخصيص المظهر' : 'Customize appearance'}</DialogTitle>
          <DialogDescription>
            {isAr ? 'اختر لون الواجهة وطريقة تلوين الرموز.' : 'Choose the interface accent and how symbols are colored.'}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-5">
          <div className="ak-frame ak-frame-xl/4 p-4 ak-frame-border border-tint bg-surface-hover flex items-center justify-center gap-5" aria-label={isAr ? 'معاينة الرموز' : 'Symbol preview'}>
            <SFSymbol name="music.note" className="w-7 h-7" />
            <SFSymbol name="heart.fill" className="w-7 h-7" />
            <SFSymbol name="play.fill" className="w-7 h-7" />
            <SFSymbol name="speaker.wave.2.fill" className="w-7 h-7" />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-ink">{isAr ? 'لون الواجهة' : 'Accent color'}</legend>
            <div className="flex flex-wrap items-center gap-2">
              {ACCENTS.map(({ name, value }) => (
                <button key={value} type="button" onClick={() => chooseAccent(value)}
                  aria-label={name} aria-pressed={prefs.accent.toLowerCase() === value.toLowerCase()}
                  className="w-9 h-9 rounded-full border-2 border-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus flex items-center justify-center"
                  style={{ backgroundColor: value }}>
                  {prefs.accent.toLowerCase() === value.toLowerCase() && <SFSymbol name="checkmark" color="#FFFFFF" className="w-4 h-4" />}
                </button>
              ))}
              <label className="flex items-center gap-2 text-xs text-ink-muted ms-2">
                {isAr ? 'لون مخصص' : 'Custom'}
                <input type="color" value={prefs.accent} onChange={(event) => chooseAccent(event.target.value)}
                  aria-label={isAr ? 'لون مخصص' : 'Custom accent color'} className="w-9 h-9 cursor-pointer rounded border border-tint bg-transparent" />
              </label>
            </div>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-ink">{isAr ? 'ألوان الرموز' : 'Symbol colors'}</legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {([
                ['original', isAr ? 'الأصلية' : 'Original', isAr ? 'ألوان الواجهة الحالية' : 'Current interface colors'],
                ['accent', isAr ? 'لون واحد' : 'Accent', isAr ? 'لون الواجهة المختار' : 'Selected accent color'],
                ['colorful', isAr ? 'متعددة' : 'Colorful', isAr ? 'ألوان حسب نوع الرمز' : 'Colors by symbol type'],
              ] as const).map(([value, label, description]) => (
                <button key={value} type="button" aria-pressed={prefs.iconStyle === value}
                  onClick={() => chooseStyle(value)}
                  className={`text-start rounded-lg border px-3 py-2 focus-visible:outline-2 focus-visible:outline-focus ${prefs.iconStyle === value ? 'border-primary bg-primary/10' : 'border-tint bg-surface-hover'}`}>
                  <span className="block text-sm font-medium text-ink">{label}</span>
                  <span className="block text-xs text-ink-muted">{description}</span>
                </button>
              ))}
            </div>
          </fieldset>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={() => setAppearancePrefs({ accent: '#0066CC', iconStyle: 'original' })}>
            {isAr ? 'إعادة الضبط' : 'Reset'}
          </Button>
          <Button type="button" variant="primary" size="sm" onClick={onClose}>
            {isAr ? 'تم' : 'Done'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
